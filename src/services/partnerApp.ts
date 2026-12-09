import type { PartnerAppConfig, PartnerAppDocument, PartnerAppDocumentFile, PartnerAppRecord, PartnerAppTicket, PartnerDocumentReview, PartnerPresence, PartnerTraining } from '../domain/model.ts'
import { resolvePartnerAppToken } from './firebaseAuth.ts'

const TOKEN_KEY = 'picdrop-partner-app-token'

export function readPartnerAppToken() {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function clearPartnerAppToken() {
  try {
    window.sessionStorage.removeItem(TOKEN_KEY)
  } catch {
    // Nothing to clear when session storage is unavailable.
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export interface ParsedFirebaseConfig {
  projectId: string
  apiKey: string
  databaseId: string | null
}

function readConfigString(source: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const match = Object.keys(source).find((candidate) => candidate.toLowerCase() === key.toLowerCase())
    if (!match) continue
    const value = source[match]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

/** Accepts both strict JSON and the JavaScript object copied from the Firebase console. */
export function parseFirebaseConfigJson(text: string): ParsedFirebaseConfig {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('Paste the Firebase config object first.')
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('No config object found. Paste the full firebaseConfig object from the delivery_app web app.')
  const objectText = trimmed.slice(start, end + 1)
  let source: Record<string, unknown> | null = null
  try {
    const parsed: unknown = JSON.parse(objectText)
    if (isRecord(parsed)) {
      source = isRecord(parsed.firebaseConfig) ? parsed.firebaseConfig : isRecord(parsed.config) ? parsed.config : parsed
    }
  } catch {
    // The Firebase console also copies a JavaScript object with unquoted keys; fall back to pair extraction below.
  }
  if (!source) {
    const pairs: Record<string, string> = {}
    const pattern = /["']?([A-Za-z_][A-Za-z0-9_]*)['"]?\s*:\s*(?:"([^"]*)"|'([^']*)')/g
    let match: RegExpExecArray | null
    while ((match = pattern.exec(objectText)) !== null) pairs[match[1]] = match[2] ?? match[3] ?? ''
    source = pairs
  }
  const projectId = readConfigString(source, ['projectId', 'project_id', 'projectID'])
  if (!projectId) throw new Error('The config does not include a projectId. Copy the full firebaseConfig object from Firebase.')
  return {
    projectId,
    apiKey: readConfigString(source, ['apiKey', 'api_key']) ?? '',
    databaseId: readConfigString(source, ['firestoreDatabaseId', 'databaseId', 'firestore_database_id']),
  }
}

export class PartnerAppRequestError extends Error {
  readonly requestUrl: string
  constructor(message: string, requestUrl: string) {
    super(message)
    this.name = 'PartnerAppRequestError'
    this.requestUrl = requestUrl
  }
}

function firestoreCollection(config: PartnerAppConfig, collectionOverride?: string) {
  const projectId = config.projectId.trim()
  if (!projectId) throw new Error('Enter the Firebase project ID for the partner app.')
  const databaseId = config.databaseId.trim() || '(default)'
  const collection = (collectionOverride ?? config.partnersCollection).trim().replace(/^\/+|\/+$/g, '')
  if (!collection) throw new Error('Enter the Firestore collection that stores partners.')
  return { projectId, databaseId, collection }
}

function firestoreDocumentsUrl(config: PartnerAppConfig) {
  const projectId = config.projectId.trim()
  if (!projectId) throw new Error('Enter the Firebase project ID for the partner app.')
  const databaseId = config.databaseId.trim() || '(default)'
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`
}

function firestoreCollectionUrl(config: PartnerAppConfig, collectionOverride?: string) {
  const { collection } = firestoreCollection(config, collectionOverride)
  const path = collection.split('/').map((segment) => encodeURIComponent(segment)).join('/')
  return `${firestoreDocumentsUrl(config)}/${path}`
}

export function partnerAppEndpoint(config: PartnerAppConfig, pageSize?: number, pageToken?: string) {
  if (config.mode === 'endpoint') {
    const url = config.endpointUrl.trim()
    if (!url) throw new Error('Enter the REST endpoint URL for the partner app.')
    return url
  }
  const url = firestoreCollectionUrl(config)
  const params = new URLSearchParams()
  if (pageSize) params.set('pageSize', String(pageSize))
  if (pageToken) params.set('pageToken', pageToken)
  if (config.apiKey.trim()) params.set('key', config.apiKey.trim())
  const query = params.toString() ? `?${params.toString()}` : ''
  return `${url}${query}`
}

/** Firestore document URL used by the write-through actions. */
export function partnerAppDocumentEndpoint(config: PartnerAppConfig, documentId: string) {
  if (config.mode !== 'firestore') throw new Error('Live account actions require a Firestore connection.')
  const id = documentId.trim()
  if (!id) throw new Error('The delivery_app partner document ID is missing.')
  const params = new URLSearchParams()
  if (config.apiKey.trim()) params.set('key', config.apiKey.trim())
  const query = params.toString() ? `?${params.toString()}` : ''
  return `${firestoreCollectionUrl(config)}/${encodeURIComponent(id)}${query}`
}

export function partnerAppCollectionDocumentEndpoint(config: PartnerAppConfig, collection: string, documentId: string) {
  if (config.mode !== 'firestore') throw new Error('Live data actions require a Firestore connection.')
  const collectionName = collection.trim().replace(/^\/+|\/+$/g, '')
  const id = documentId.trim()
  if (!collectionName) throw new Error('The delivery_app collection name is missing.')
  if (!id) throw new Error('The delivery_app document ID is missing.')
  const params = new URLSearchParams()
  if (config.apiKey.trim()) params.set('key', config.apiKey.trim())
  const query = params.toString() ? `?${params.toString()}` : ''
  return `${firestoreCollectionUrl(config, collectionName)}/${encodeURIComponent(id)}${query}`
}

const REQUEST_TIMEOUT_MS = 20_000

/**
 * Firebase REST requests must fail visibly instead of leaving the assignment
 * screen on "Refreshing…" forever when the network or token refresh stalls.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMessage: string,
): Promise<Response> {
  const controller = new AbortController()
  const timer = globalThis.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch (error) {
    const name = typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name: unknown }).name)
      : ''
    if (name === 'AbortError') {
      throw new PartnerAppRequestError(timeoutMessage, url)
    }
    throw error
  } finally {
    globalThis.clearTimeout(timer)
  }
}

async function requestPartnerAppPage(config: PartnerAppConfig, token: string, pageSize?: number, pageToken?: string): Promise<unknown> {
  const url = partnerAppEndpoint(config, pageSize, pageToken)
  const headers: Record<string, string> = { Accept: 'application/json' }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  let response: Response
  try {
    response = await fetchWithTimeout(
      url,
      { method: 'GET', headers, cache: 'no-store' },
      'Partner data request timed out after 20 seconds. Check the Firebase connection and try again.',
    )
  } catch (error) {
    if (error instanceof PartnerAppRequestError) throw error
    throw new PartnerAppRequestError(`Could not reach the partner app. Check the URL, CORS, and network access.${error instanceof Error ? ` (${error.message})` : ''}`, url)
  }
  if (!response.ok) {
    let detail = ''
    try {
      const body: unknown = await response.json()
      if (isRecord(body)) {
        if (isRecord(body.error) && typeof body.error.message === 'string') detail = body.error.message
        else if (typeof body.message === 'string') detail = body.message
      }
    } catch {
      // The error response had no JSON body.
    }
    const authHint = response.status === 401 || response.status === 403
      ? ' Sign in with a Firebase administrator account, and verify that firestore.rules allows that account UID.'
      : ''
    throw new PartnerAppRequestError(`Partner app request failed (HTTP ${response.status})${detail ? `: ${detail}` : '.'}${authHint}`, url)
  }
  try {
    return await response.json()
  } catch {
    throw new PartnerAppRequestError('The partner app returned a response that was not valid JSON.', url)
  }
}

const MAX_COLLECTION_PAGES = 50

function readNextPageToken(payload: unknown) {
  return isRecord(payload) && typeof payload.nextPageToken === 'string' && payload.nextPageToken
    ? payload.nextPageToken
    : ''
}

async function requestPartnerApp(config: PartnerAppConfig, token: string, pageSize?: number): Promise<unknown> {
  // Custom REST endpoints return their own shape and are not paginated here.
  if (config.mode !== 'firestore') return requestPartnerAppPage(config, token, pageSize)
  const documents: unknown[] = []
  let pageToken = ''
  for (let page = 0; page < MAX_COLLECTION_PAGES; page += 1) {
    const payload = await requestPartnerAppPage(config, token, pageSize, pageToken || undefined)
    if (!isRecord(payload) || !Array.isArray(payload.documents)) {
      throw new PartnerAppRequestError('The partner app response did not contain a documents list.', partnerAppEndpoint(config, pageSize, pageToken || undefined))
    }
    documents.push(...payload.documents)
    pageToken = readNextPageToken(payload)
    if (!pageToken) return { documents }
  }
  throw new PartnerAppRequestError(
    `Partner collection exceeds ${MAX_COLLECTION_PAGES * (pageSize ?? 300)} records. Narrow the collection or add a server-side export.`,
    partnerAppEndpoint(config, pageSize),
  )
}

async function requestFirestoreCollection(
  config: PartnerAppConfig,
  token: string,
  collection: string,
  pageSize = 300,
  fieldPaths: string[] = [],
): Promise<unknown> {
  if (config.mode !== 'firestore') return []
  const base = firestoreCollectionUrl(config, collection)
  const headers: Record<string, string> = { Accept: 'application/json' }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  const documents: unknown[] = []
  let pageToken = ''
  for (let page = 0; page < MAX_COLLECTION_PAGES; page += 1) {
    const params = new URLSearchParams({ pageSize: String(pageSize) })
    // Firestore returns only the requested fields when a document mask is set.
    for (const path of fieldPaths) params.append('mask.fieldPaths', path)
    if (pageToken) params.set('pageToken', pageToken)
    if (config.apiKey.trim()) params.set('key', config.apiKey.trim())
    const url = `${base}?${params.toString()}`
    const response = await fetchWithTimeout(
      url,
      { method: 'GET', headers, cache: 'no-store' },
      'Partner collection request timed out after 20 seconds. Check the Firebase connection and try again.',
    )
    if (!response.ok) throw new PartnerAppRequestError(`Partner collection request failed (HTTP ${response.status}).`, url)
    const payload: unknown = await response.json()
    if (!isRecord(payload) || !Array.isArray(payload.documents)) {
      throw new PartnerAppRequestError('The partner collection response did not contain a documents list.', url)
    }
    documents.push(...payload.documents)
    pageToken = readNextPageToken(payload)
    if (!pageToken) return { documents }
  }
  throw new PartnerAppRequestError(
    `${collection} exceeds ${MAX_COLLECTION_PAGES * pageSize} records. Narrow the query or add a server-side export.`,
    base,
  )
}

// A partner can write nested delivery/notification/event data. Bound recursion
// and array size so a malicious document cannot freeze the console while it
// decodes a Firestore REST response.
const MAX_DECODE_DEPTH = 20
const MAX_DECODE_ARRAY_ITEMS = 500

export function decodeFirestoreFields(fields: unknown, depth = 0): Record<string, unknown> {
  if (!isRecord(fields)) return {}
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) result[key] = decodeFirestoreValue(value, depth)
  return result
}

function decodeFirestoreValue(value: unknown, depth = 0): unknown {
  if (!isRecord(value) || depth > MAX_DECODE_DEPTH) return null
  if (typeof value.stringValue === 'string') return value.stringValue
  if (typeof value.integerValue === 'string' || typeof value.integerValue === 'number') return Number(value.integerValue)
  if (typeof value.doubleValue === 'number') return value.doubleValue
  if (typeof value.booleanValue === 'boolean') return value.booleanValue
  if (typeof value.timestampValue === 'string') return value.timestampValue
  if ('nullValue' in value) return null
  if (typeof value.referenceValue === 'string') return value.referenceValue
  if (isRecord(value.geoPointValue)) return value.geoPointValue
  if (isRecord(value.mapValue)) return decodeFirestoreFields(value.mapValue.fields, depth + 1)
  if (isRecord(value.arrayValue) && Array.isArray(value.arrayValue.values)) {
    return value.arrayValue.values
      .slice(0, MAX_DECODE_ARRAY_ITEMS)
      .map((item) => decodeFirestoreValue(item, depth + 1))
  }
  return null
}

function pick(source: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      const value = source[key]
      if (value !== undefined && value !== null && value !== '') return value
    }
    const match = Object.keys(source).find((candidate) => candidate.toLowerCase() === key.toLowerCase())
    if (match) {
      const value = source[match]
      if (value !== undefined && value !== null && value !== '') return value
    }
  }
  for (const key of keys) {
    const suffix = `.${key.toLowerCase()}`
    const match = Object.keys(source).find((candidate) => candidate.toLowerCase().endsWith(suffix))
    if (match) {
      const value = source[match]
      if (value !== undefined && value !== null && value !== '') return value
    }
  }
  return undefined
}

function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.trim() || null
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => asString(item)).filter((item): item is string => Boolean(item))
  const text = asString(value)
  return text ? text.split(',').map((item) => item.trim()).filter(Boolean) : []
}

function flattenFields(source: Record<string, unknown>, depth = 0): Record<string, string> {
  const output: Record<string, string> = {}
  const walk = (value: unknown, key: string, level: number) => {
    if (value === null || value === undefined) return
    if (level > MAX_DECODE_DEPTH) {
      output[key] = '[nested data]'
      return
    }
    if (Array.isArray(value)) {
      output[key] = value
        .slice(0, MAX_DECODE_ARRAY_ITEMS)
        .map((item) => (isRecord(item) ? JSON.stringify(item) : String(item)))
        .join(', ')
      return
    }
    if (isRecord(value)) {
      for (const [childKey, child] of Object.entries(value)) {
        walk(child, key ? `${key}.${childKey}` : childKey, level + 1)
      }
      return
    }
    output[key] = String(value)
  }
  for (const [key, value] of Object.entries(source)) walk(value, key, depth)
  return output
}

function toPartnerAppRecord(fields: Record<string, unknown>, id: string, updatedAt: string | null, syncedAt: string): PartnerAppRecord {
  const readableFields = { ...flattenFields(fields), ...fields }
  const statusValue = pick(readableFields, ['status', 'availability', 'accountStatus', 'onlineStatus'])
  const onlineValue = pick(readableFields, ['isOnline', 'isAvailable', 'is_available', 'online', 'availability', 'availabilityStatus', 'onlineStatus'])
  const status = typeof statusValue === 'boolean' ? (statusValue ? 'Online' : 'Offline') : asString(statusValue)
  const normalizedOnline = typeof onlineValue === 'string' ? onlineValue.trim().toLowerCase() : null
  const normalizedStatus = typeof statusValue === 'string' ? statusValue.trim().toLowerCase() : null
  const isOnline = typeof onlineValue === 'boolean'
    ? onlineValue
    : normalizedOnline === 'true' || normalizedOnline === 'online' || normalizedOnline === 'available'
      ? true
      : normalizedOnline === 'false' || normalizedOnline === 'offline' || normalizedOnline === 'unavailable'
        ? false
        : typeof statusValue === 'boolean'
          ? statusValue
          : normalizedStatus === 'online' || normalizedStatus === 'available'
            ? true
            : normalizedStatus === 'offline' || normalizedStatus === 'unavailable'
              ? false
              : null
  return {
    id,
    partnerId: asString(pick(fields, ['partnerId', 'partner_id', 'deliveryPartnerId'])),
    name: asString(pick(fields, ['name', 'fullName', 'partnerName', 'displayName', 'applicantName'])) ?? id,
    phone: asString(pick(fields, ['phone', 'mobile', 'phoneNumber', 'maskedPhone', 'contact'])),
    email: asString(pick(fields, ['email', 'emailAddress'])),
    vehicle: asString(pick(fields, ['vehicle', 'vehicleType', 'vehicle_type'])),
    status,
    applicationStatus: asString(pick(fields, ['applicationStatus', 'application_status'])),
    isOnline,
    serviceAreas: asStringArray(pick(fields, ['serviceAreas', 'serviceArea', 'areas', 'zones'])),
    upiId: asString(pick(fields, ['upiId'])),
    updatedAt: updatedAt ?? asString(pick(fields, ['updatedAt', 'updated_at', 'lastActive', 'lastSeen', 'modifiedAt'])),
    fields: flattenFields(fields),
    syncedAt,
  }
}

function fromFirestoreDocument(document: unknown, syncedAt: string): PartnerAppRecord | null {
  if (!isRecord(document) || typeof document.name !== 'string' || !isRecord(document.fields)) return null
  const id = document.name.split('/').pop() ?? ''
  if (!id) return null
  const fields = decodeFirestoreFields(document.fields)
  return toPartnerAppRecord(fields, id, typeof document.updateTime === 'string' ? document.updateTime : null, syncedAt)
}

function vehicleFieldsById(payload: unknown): Map<string, Record<string, unknown>> {
  const vehicles = new Map<string, Record<string, unknown>>()
  if (!isRecord(payload) || !Array.isArray(payload.documents)) return vehicles
  for (const document of payload.documents) {
    if (!isRecord(document) || typeof document.name !== 'string' || !isRecord(document.fields)) continue
    const id = document.name.split('/').pop()
    if (id) vehicles.set(id, decodeFirestoreFields(document.fields))
  }
  return vehicles
}

/** Adds the delivery_app vehicle document to a partner record without overwriting partner fields. */
function withVehicleFields(record: PartnerAppRecord, vehicle: Record<string, unknown> | undefined): PartnerAppRecord {
  if (!vehicle) return record
  const flat = flattenFields(vehicle)
  const additions: Record<string, string> = {}
  const aliases: Array<[target: string, source: string]> = [
    ['vehicleModel', 'model'],
    ['vehicleColour', 'colour'],
    ['vehicleRegistrationNumber', 'registrationNumber'],
    ['vehicleLicenceNumber', 'licenceNumber'],
    ['vehicleType', 'type'],
  ]
  for (const [target, source] of aliases) {
    if (!record.fields[target] && flat[source]) additions[target] = flat[source]
  }
  // The partner profile reads nested live fields as dotted keys.
  for (const [key, value] of Object.entries(flat)) {
    if (!record.fields[`vehicle.${key}`]) additions[`vehicle.${key}`] = value
  }
  return {
    ...record,
    vehicle: record.vehicle ?? flat.type ?? null,
    fields: { ...record.fields, ...additions },
  }
}

export function normalizePartnerAppRecords(payload: unknown, syncedAt: string, vehiclesPayload?: unknown): PartnerAppRecord[] {
  const records: PartnerAppRecord[] = []
  if (isRecord(payload) && Array.isArray(payload.documents)) {
    for (const document of payload.documents) {
      const record = fromFirestoreDocument(document, syncedAt)
      if (record) records.push(record)
    }
  } else if (isRecord(payload) && typeof payload.name === 'string' && isRecord(payload.fields)) {
    const record = fromFirestoreDocument(payload, syncedAt)
    if (record) records.push(record)
  } else if (Array.isArray(payload)) {
    payload.forEach((item, index) => {
      if (!isRecord(item)) return
      const firestoreRecord = fromFirestoreDocument(item, syncedAt)
      if (firestoreRecord) {
        records.push(firestoreRecord)
        return
      }
      const id = asString(pick(item, ['id', '_id', 'documentId', 'partnerId'])) ?? `record-${index + 1}`
      records.push(toPartnerAppRecord(item, id, asString(pick(item, ['updatedAt', 'updateTime', 'lastActive'])), syncedAt))
    })
  } else if (isRecord(payload)) {
    for (const [key, value] of Object.entries(payload)) {
      if (!isRecord(value)) continue
      records.push(toPartnerAppRecord(value, key, asString(pick(value, ['updatedAt', 'updateTime', 'lastActive'])), syncedAt))
    }
  } else {
    throw new Error('The partner app response did not contain partner records.')
  }
  const unique = new Map<string, PartnerAppRecord>()
  for (const record of records) unique.set(record.id, record)
  const vehicles = vehicleFieldsById(vehiclesPayload)
  return [...unique.values()].map((record) => withVehicleFields(record, vehicles.get(record.id)))
}

export async function syncPartnerAppRecords(config: PartnerAppConfig, token: string) {
  const [payload, vehiclesPayload] = await Promise.all([
    requestPartnerApp(config, token, 300),
    config.mode === 'firestore'
      // Vehicle documents are optional for older accounts and may not be
      // covered by a deployed rules version. A missing vehicles collection must
      // never block the partner sync.
      ? requestFirestoreCollection(config, token, 'vehicles').catch(() => null)
      : Promise.resolve(null),
  ])
  return normalizePartnerAppRecords(payload, new Date().toISOString(), vehiclesPayload)
}

function decodeTicketDocument(document: unknown, syncedAt: string): PartnerAppTicket | null {
  if (!isRecord(document) || typeof document.name !== 'string' || !isRecord(document.fields)) return null
  const id = document.name.split('/').pop() ?? ''
  const fields = decodeFirestoreFields(document.fields)
  if (!id || typeof fields.partnerUid !== 'string' || typeof fields.subject !== 'string' || typeof fields.message !== 'string') return null
  return {
    id,
    partnerUid: fields.partnerUid,
    subject: fields.subject,
    message: fields.message,
    status: typeof fields.status === 'string' ? fields.status : 'Open',
    priority: fields.priority === 'High' ? 'High' : fields.priority === 'Normal' ? 'Normal' : undefined,
    createdAt: typeof fields.createdAt === 'string' ? fields.createdAt : syncedAt,
    updatedAt: typeof fields.updatedAt === 'string' ? fields.updatedAt : null,
    syncedAt,
  }
}

export async function syncPartnerAppTickets(config: PartnerAppConfig, token: string): Promise<PartnerAppTicket[]> {
  if (config.mode !== 'firestore') return []
  const syncedAt = new Date().toISOString()
  const payload = await requestFirestoreCollection(config, token, 'support_tickets')
  const documents = isRecord(payload) && Array.isArray(payload.documents) ? payload.documents : []
  return documents.map((document) => decodeTicketDocument(document, syncedAt)).filter((ticket): ticket is PartnerAppTicket => Boolean(ticket))
}

function decodeDocumentReview(value: unknown): PartnerDocumentReview | null {
  if (!isRecord(value)) return null
  const status = value.status === 'Rejected' ? 'Rejected' : value.status === 'Verified' ? 'Verified' : null
  if (!status) return null
  return {
    status,
    expiresAt: asString(value.expiresAt),
    note: asString(value.note),
    reviewedBy: asString(value.reviewedBy),
    reviewedAt: asString(value.reviewedAt),
  }
}

function decodeDocumentFiles(document: unknown, syncedAt: string): PartnerAppDocument | null {
  if (!isRecord(document) || typeof document.name !== 'string' || !isRecord(document.fields)) return null
  const id = document.name.split('/').pop() ?? ''
  if (!id) return null
  const fields = decodeFirestoreFields(document.fields)
  const rawDocuments = isRecord(fields.documents) ? fields.documents : {}
  const rawReviews = isRecord(fields.adminDocuments) ? fields.adminDocuments : {}
  const rawNumbers = isRecord(fields.documentNumbers) ? fields.documentNumbers : {}
  // delivery_app may submit a document number without a file (files are
  // optional), and an administrator may review a number before any file
  // exists. Keep every known key so the review queue always shows the full
  // KYC checklist instead of only the keys that happen to have uploads.
  const knownKeys = ['aadhaar', 'pan', 'licence', 'registration', 'passbook']
  const keys = [...new Set([...knownKeys, ...Object.keys(rawDocuments), ...Object.keys(rawReviews), ...Object.keys(rawNumbers)])]
  const files: PartnerAppDocumentFile[] = keys.map((key) => {
    const record = isRecord(rawDocuments[key]) ? rawDocuments[key] : {}
    return {
      key,
      fileName: asString(record.fileName),
      storagePath: asString(record.storagePath),
      documentNumber: asString(rawNumbers[key]),
      downloadUrl: asString(record.downloadUrl),
      uploadedAt: asString(record.uploadedAt),
      review: decodeDocumentReview(rawReviews[key]),
    }
  })
  return {
    id,
    files,
    updatedAt: asString(fields.updatedAt),
    syncedAt,
  }
}

export function normalizePartnerAppDocuments(payload: unknown, syncedAt: string): PartnerAppDocument[] {
  const documents = isRecord(payload) && Array.isArray(payload.documents) ? payload.documents : []
  return documents.map((document) => decodeDocumentFiles(document, syncedAt)).filter((record): record is PartnerAppDocument => Boolean(record))
}

export async function syncPartnerAppDocuments(config: PartnerAppConfig, token: string): Promise<PartnerAppDocument[]> {
  if (config.mode !== 'firestore') return []
  const payload = await requestFirestoreCollection(config, token, 'partner_documents')
  return normalizePartnerAppDocuments(payload, new Date().toISOString())
}

/**
 * Reads the partner's onboarding training checklist. The delivery_app stores
 * one training_progress document per authenticated partner; the console only
 * needs the completed count for the partner profile.
 */
export function normalizePartnerAppTraining(payload: unknown, syncedAt: string): PartnerTraining[] {
  const documents = isRecord(payload) && Array.isArray(payload.documents) ? payload.documents : []
  const training: PartnerTraining[] = []
  for (const document of documents) {
    if (!isRecord(document) || typeof document.name !== 'string' || !isRecord(document.fields)) continue
    const id = document.name.split('/').pop()
    if (!id) continue
    const fields = decodeFirestoreFields(document.fields)
    const completedList = Array.isArray(fields.completed) ? fields.completed.filter((value) => value === true) : []
    const completedCount = typeof fields.completedCount === 'number'
      ? Math.max(0, Math.floor(fields.completedCount))
      : completedList.length
    training.push({
      id,
      completed: completedCount,
      total: Array.isArray(fields.completed) ? fields.completed.length : 0,
      updatedAt: typeof fields.updatedAt === 'string' ? fields.updatedAt : null,
      syncedAt,
    })
  }
  return training
}

export async function syncPartnerAppTraining(config: PartnerAppConfig, token: string): Promise<PartnerTraining[]> {
  if (config.mode !== 'firestore') return []
  const payload = await requestFirestoreCollection(config, token, 'training_progress')
  return normalizePartnerAppTraining(payload, new Date().toISOString())
}

/** Authenticated Storage download; avoids long-lived public KYC download URLs. */
export async function fetchPartnerStorageFile(
  config: PartnerAppConfig,
  token: string,
  storagePath: string,
): Promise<Blob> {
  const bucket = config.storageBucket.trim()
  if (!bucket) throw new PartnerAppRequestError('Firebase Storage bucket is not configured in Settings → Partner app.', '')
  if (!storagePath.trim()) throw new PartnerAppRequestError('This document has no Storage path.', '')
  const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(storagePath)}?alt=media`
  const headers: Record<string, string> = { Accept: '*/*' }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  const response = await fetchWithTimeout(url, { headers, cache: 'no-store' }, 'Document download timed out after 20 seconds.')
  if (!response.ok) throw new PartnerAppRequestError(`The document could not be opened (HTTP ${response.status}). Check Storage rules for the administrator account.`, url)
  return response.blob()
}

/**
 * Reads only the fields needed to decide whether a partner is online. This is
 * polled more frequently than the full partner sync so a partner switching
 * Online/Offline in delivery_app is reflected in the console quickly without
 * re-reading every profile field, KYC document and support ticket.
 */
export function normalizePartnerAppPresence(payload: unknown): PartnerPresence[] {
  // `runQuery` returns an array of `{ document }` entries; keep accepting the
  // list-documents shape as well so older callers/tests stay compatible.
  const documents = Array.isArray(payload)
    ? payload.flatMap((entry) => isRecord(entry) && isRecord(entry.document) ? [entry.document] : [])
    : isRecord(payload) && Array.isArray(payload.documents)
      ? payload.documents
      : []
  const presences: PartnerPresence[] = []
  for (const document of documents) {
    if (!isRecord(document) || typeof document.name !== 'string' || !isRecord(document.fields)) continue
    const id = document.name.split('/').pop()
    if (!id) continue
    const fields = decodeFirestoreFields(document.fields)
    presences.push({
      id,
      isOnline: typeof fields.isOnline === 'boolean' ? fields.isOnline : null,
      fields: flattenFields(fields),
    })
  }
  return presences
}

const PRESENCE_FIELD_PATHS = [
  'isOnline',
  'availability',
  'presenceUpdatedAt',
  'lastSeen',
  'lastLocationUpdatedAt',
  'status',
  'applicationStatus',
]

export async function syncPartnerAppPresence(config: PartnerAppConfig, token: string): Promise<PartnerPresence[]> {
  if (config.mode !== 'firestore') return []
  const url = new URL(`${firestoreDocumentsUrl(config)}:runQuery`)
  if (config.apiKey.trim()) url.searchParams.set('key', config.apiKey.trim())
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  const collectionId = config.partnersCollection.trim().replace(/^\/+|\/+$/g, '').split('/').pop() ?? 'partners'
  const response = await fetchWithTimeout(
    url.toString(),
    {
      method: 'POST',
      headers,
      cache: 'no-store',
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'isOnline' },
              op: 'EQUAL',
              value: { booleanValue: true },
            },
          },
          select: {
            fields: PRESENCE_FIELD_PATHS.map((fieldPath) => ({ fieldPath })),
          },
          limit: 500,
        },
      }),
    },
    'Partner presence request timed out after 20 seconds. Check the Firebase connection and try again.',
  )
  if (!response.ok) throw new PartnerAppRequestError(`Partner presence request failed (HTTP ${response.status}).`, url.toString())
  const payload = await response.json()
  return normalizePartnerAppPresence(payload)
}

async function patchFirestoreDocument(
  config: PartnerAppConfig,
  token: string,
  collection: string,
  documentId: string,
  fields: Record<string, unknown>,
  fieldPaths: string[],
  requireExisting = false,
): Promise<void> {
  const url = new URL(partnerAppCollectionDocumentEndpoint(config, collection, documentId))
  for (const path of fieldPaths) url.searchParams.append('updateMask.fieldPaths', path)
  if (requireExisting) url.searchParams.set('currentDocument.exists', 'true')
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  const response = await fetchWithTimeout(url.toString(), {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encodeFirestoreValue(value)])),
    }),
  }, 'delivery_app document update timed out after 20 seconds.')
  if (!response.ok) throw new PartnerAppRequestError(`delivery_app update failed (HTTP ${response.status}).`, url.toString())
}

function encodeFirestoreValue(value: unknown): unknown {
  if (value === null || value === undefined) return { nullValue: null }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeFirestoreValue) } }
  if (isRecord(value)) {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encodeFirestoreValue(item)])) } }
  }
  return { nullValue: null }
}

export async function updateSupportTicketStatus(config: PartnerAppConfig, token: string, ticketId: string, status: string, message?: string) {
  const fields: Record<string, unknown> = { status, updatedAt: new Date().toISOString() }
  if (message !== undefined) fields.message = message
  await patchFirestoreDocument(config, token, 'support_tickets', ticketId, fields, Object.keys(fields))
}

/** Withdrawal requests are created together with a matching support ticket. */
export function isWithdrawalSupportTicket(ticket: Pick<PartnerAppTicket, 'subject' | 'message'>) {
  return /withdrawal request/i.test(ticket.subject ?? '') || /withdrawal requested for/i.test(ticket.message ?? '')
}

/**
 * Mirrors a withdrawal ticket's settlement state into the partner app's
 * `payments` document. The ticket and payment documents share the same id.
 * A missing payment row is not an error for older or manually created tickets.
 */
export async function updateWithdrawalPaymentStatus(
  config: PartnerAppConfig,
  token: string,
  paymentId: string,
  status: 'processing' | 'paid' | 'rejected',
  note?: string,
) {
  try {
    const fields: Record<string, unknown> = { status, updatedAt: new Date().toISOString() }
    if (note !== undefined) fields.note = note.trim() || null
    await patchFirestoreDocument(
      config,
      token,
      'payments',
      paymentId,
      fields,
      Object.keys(fields),
      true,
    )
    return true
  } catch (error) {
    if (error instanceof PartnerAppRequestError && error.message.includes('(HTTP 404)')) return false
    throw error
  }
}

export async function writePartnerDocumentReview(
  config: PartnerAppConfig,
  token: string,
  uid: string,
  documentKey: string,
  review: PartnerDocumentReview,
) {
  await patchFirestoreDocument(
    config,
    token,
    'partner_documents',
    uid,
    { adminDocuments: { [documentKey]: review } },
    [`adminDocuments.${documentKey}`],
  )
}
