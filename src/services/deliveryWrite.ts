/**
 * Write-through helpers that publish delivery offers to delivery_app's
 * `deliveries` collection over the Firestore REST API.
 *
 * Assigning a partner PATCHes (and thereby creates) `deliveries/{deliveryId}`
 * with the full offer document; the partner app's live listener picks it up
 * immediately. Cancelling an assigned delivery PATCHes only the cancellation
 * fields so the partner keeps their milestone history. Firestore Security
 * Rules in delivery_app allow only the allow-listed administrator UID to
 * create or fully update these documents.
 */

import type { PartnerAppConfig } from '../domain/model.ts'
import { decodeFirestoreFields, fetchWithTimeout, isRecord, PartnerAppRequestError, partnerAppCollectionDocumentEndpoint } from './partnerApp.ts'
import { encodeValue } from './partnerAppWrite.ts'
import { resolvePartnerAppToken } from './firebaseAuth.ts'

async function requestDeliveryDocument(
  config: PartnerAppConfig,
  token: string,
  documentId: string,
  fields: Record<string, unknown>,
  fieldPaths: string[] | null,
  requireExisting = false,
): Promise<void> {
  const url = new URL(partnerAppCollectionDocumentEndpoint(config, 'deliveries', documentId))

  if (fieldPaths) {
    for (const path of fieldPaths) url.searchParams.append('updateMask.fieldPaths', path)
  }
  if (requireExisting) url.searchParams.set('currentDocument.exists', 'true')

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  let response: Response
  try {
    response = await fetchWithTimeout(url.toString(), {
      method: 'PATCH',
      headers,
      // Without an update mask the PATCH creates or replaces the document,
      // which is what an offer needs; the partner cannot create one.
      body: JSON.stringify({
        fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encodeValue(value)])),
      }),
    }, 'delivery_app delivery update timed out after 20 seconds.')
  } catch (error) {
    throw new PartnerAppRequestError(
      `Could not reach delivery_app's deliveries collection.${error instanceof Error ? ` (${error.message})` : ''}`,
      url.toString(),
    )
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
      ? ' Sign in a Firebase administrator in Settings → Partner app, or verify that firestore.rules allows the admin UID to write deliveries.'
      : ''
    throw new PartnerAppRequestError(
      `delivery_app delivery write failed (HTTP ${response.status})${detail ? `: ${detail}` : '.'}${authHint}`,
      url.toString(),
    )
  }
}

export interface DeliveryAssignmentWrite {
  config: PartnerAppConfig
  token: string
  /** Console delivery id, e.g. DLV-1049; also the Firestore document id. */
  deliveryId: string
  /** delivery_app Firebase UID of the assigned partner. */
  partnerAppUid: string
  partnerName: string
  partnerVehicle: string
  category: 'Grocery' | 'Restaurant'
  pickupName: string
  pickupAddress: string
  pickupLatitude: number
  pickupLongitude: number
  dropName: string
  dropAddress: string
  dropLatitude: number
  dropLongitude: number
  distanceKm: number
  etaMinutes: number
  earnings: number
  itemCount: number
  paymentMode: 'Prepaid' | 'Cash on delivery' | 'UPI'
  customerName: string | null
  customerPhone: string | null
  /** Customer Firebase Auth UID for delivery chat; omitted when not supplied. */
  customerUid?: string | null
  orderValue: number | null
  collectAmount: number | null
  note: string | null
  /** The console no longer issues a drop-off code; the buyer app provides it. */
  dropOtp: string | null
  /** Admin-issued buyer handover code, when the console generated one. */
  buyerOtp?: string | null
  /** Batch membership written by the console; the Partner App ignores it. */
  batchId?: string | null
  batchSize?: number | null
  batchSequence?: number | null
  /** Absolute offer deadline for the partner's response window. */
  expiresAt: string
  requestedAt: string
  at: string
}

function deliveryAssignmentFields(write: DeliveryAssignmentWrite) {
  return {
    deliveryId: write.deliveryId,
    displayId: `#${write.deliveryId}`,
    partnerUid: write.partnerAppUid,
    partnerName: write.partnerName,
    vehicleType: write.partnerVehicle,
    source: 'live',
    category: write.category,
    status: 'assigned',
    adminStatus: 'Pending',
    pickup: {
      name: write.pickupName,
      address: write.pickupAddress,
      latitude: write.pickupLatitude,
      longitude: write.pickupLongitude,
    },
    destination: {
      name: write.dropName,
      address: write.dropAddress,
      latitude: write.dropLatitude,
      longitude: write.dropLongitude,
    },
    distanceKm: write.distanceKm,
    etaMinutes: write.etaMinutes,
    earnings: write.earnings,
    itemCount: write.itemCount,
    paymentMode: write.paymentMode,
    customerName: write.customerName,
    customerPhone: write.customerPhone,
    ...(write.customerUid ? { customerUid: write.customerUid } : {}),
    customerPhoneMasked: write.customerPhone
      ? `+91 ••••• ${write.customerPhone.replace(/\D/g, '').slice(-4)}`
      : null,
    orderValue: write.orderValue,
    collectAmount: write.collectAmount,
    note: write.note,
    dropOtp: write.dropOtp,
    ...(write.buyerOtp ? { buyerOtp: write.buyerOtp } : {}),
    ...(write.batchId ? { batchId: write.batchId } : {}),
    ...(write.batchSize ? { batchSize: write.batchSize } : {}),
    ...(write.batchSequence ? { batchSequence: write.batchSequence } : {}),
    expiresAt: write.expiresAt,
    requestedAt: write.requestedAt,
    acceptedAt: null,
    completedAt: null,
    cancellationReason: null,
    proof: null,
    events: [],
    currentLocation: null,
    createdAt: write.at,
    updatedAt: write.at,
  }
}

/**
 * Creates or updates the offer document for the assigned partner. A masked
 * update is used so reassignment never replaces the whole document: legacy
 * `dropOtp` and any future buyer-code fields are preserved. A new document is
 * still created from the fields below because the admin is the offer writer.
 */
export async function writeDeliveryAssignment(write: DeliveryAssignmentWrite): Promise<void> {
  const fields = deliveryAssignmentFields(write)
  await requestDeliveryDocument(
    write.config,
    write.token,
    write.deliveryId,
    fields,
    Object.keys(fields).filter((field) => field !== 'dropOtp'),
  )
}

export interface DeliveryBatchAssignmentWrite {
  config: PartnerAppConfig
  token: string
  batchId: string
  batchSize: number
  children: DeliveryAssignmentWrite[]
}

export interface DeliveryBuyerCodeWrite {
  config: PartnerAppConfig
  token: string
  deliveryId: string
  buyerOtp: string
  at: string
}

/** Writes an Admin-issued buyer handover code onto an existing delivery document. */
export async function writeDeliveryBuyerCode(write: DeliveryBuyerCodeWrite): Promise<void> {
  await requestDeliveryDocument(
    write.config,
    write.token,
    write.deliveryId,
    { buyerOtp: write.buyerOtp, updatedAt: write.at },
    ['buyerOtp', 'updatedAt'],
    true,
  )
}

interface DeliveryCommitWrite {
  deliveryId: string
  fields: Record<string, unknown>
  fieldPaths?: string[]
  requireExisting?: boolean
}

export function buildDeliveryBatchAssignmentCommitWrites(write: DeliveryBatchAssignmentWrite): DeliveryCommitWrite[] {
  if (write.batchSize < 2 || write.batchSize > 3) {
    throw new PartnerAppRequestError('A batch must contain two or three child deliveries.', firestoreDocumentsUrl(write.config))
  }
  if (write.children.length !== write.batchSize) {
    throw new PartnerAppRequestError('The batch child count does not match batchSize.', firestoreDocumentsUrl(write.config))
  }
  const partnerUid = write.children[0]?.partnerAppUid
  if (!partnerUid || write.children.some((child) => child.partnerAppUid !== partnerUid)) {
    throw new PartnerAppRequestError('Every child in a batch must use the same partnerUid.', firestoreDocumentsUrl(write.config))
  }
  return write.children.map((child, index) => {
    const fields = deliveryAssignmentFields({
      ...child,
      config: write.config,
      token: write.token,
      batchId: write.batchId,
      batchSize: write.batchSize,
      batchSequence: index + 1,
    })
    return {
      deliveryId: child.deliveryId,
      fields,
      fieldPaths: Object.keys(fields).filter((field) => field !== 'dropOtp'),
    }
  })
}

function firestoreDocumentsUrl(config: PartnerAppConfig) {
  const projectId = config.projectId.trim()
  if (!projectId) throw new Error('Enter the Firebase project ID for the partner app.')
  const databaseId = config.databaseId.trim() || '(default)'
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`
}

function firestoreDocumentNameBase(config: PartnerAppConfig) {
  const projectId = config.projectId.trim()
  const databaseId = config.databaseId.trim() || '(default)'
  return `projects/${projectId}/databases/${databaseId}/documents`
}

/**
 * Commits every child delivery in one Firestore REST `:commit` call. Firestore
 * applies the write list atomically, so a batch can never be partially visible
 * to the partner app.
 */
async function commitDeliveryWrites(
  config: PartnerAppConfig,
  token: string,
  writes: DeliveryCommitWrite[],
) {
  if (config.mode !== 'firestore') throw new Error('Batch publishing requires a Firestore connection.')
  if (!writes.length) throw new Error('There are no child deliveries to publish.')
  const documentsUrl = firestoreDocumentsUrl(config)
  const documentNameBase = firestoreDocumentNameBase(config)
  const url = new URL(`${documentsUrl}:commit`)
  if (config.apiKey.trim()) url.searchParams.set('key', config.apiKey.trim())
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  const body = {
    writes: writes.map((write) => ({
      update: {
        name: `${documentNameBase}/deliveries/${write.deliveryId}`,
        fields: Object.fromEntries(Object.entries(write.fields).map(([key, value]) => [key, encodeValue(value)])),
      },
      ...(write.fieldPaths?.length ? { updateMask: { fieldPaths: write.fieldPaths } } : {}),
      ...(write.requireExisting ? { currentDocument: { exists: true } } : {}),
    })),
  }
  let response: Response
  try {
    response = await fetchWithTimeout(url.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }, 'Batch delivery publish timed out after 20 seconds.')
  } catch (error) {
    throw new PartnerAppRequestError(
      `Could not reach delivery_app's deliveries collection.${error instanceof Error ? ` (${error.message})` : ''}`,
      url.toString(),
    )
  }
  if (!response.ok) {
    let detail = ''
    try {
      const payload: unknown = await response.json()
      if (isRecord(payload)) {
        if (isRecord(payload.error) && typeof payload.error.message === 'string') detail = payload.error.message
        else if (typeof payload.message === 'string') detail = payload.message
      }
    } catch {
      // The error response had no JSON body.
    }
    const authHint = response.status === 401 || response.status === 403
      ? ' Sign in a Firebase administrator in Settings → Partner app, or verify that firestore.rules allows the admin UID to write deliveries.'
      : ''
    throw new PartnerAppRequestError(
      `Batch delivery publish failed (HTTP ${response.status})${detail ? `: ${detail}` : '.'}${authHint}`,
      url.toString(),
    )
  }
}

/** Publishes every child of a batch in one atomic commit. */
export async function writeDeliveryBatchAssignment(write: DeliveryBatchAssignmentWrite): Promise<void> {
  await commitDeliveryWrites(write.config, write.token, buildDeliveryBatchAssignmentCommitWrites(write))
}

export interface DeliveryBatchReleaseWrite {
  config: PartnerAppConfig
  token: string
  batchId: string
  reason: string
  at: string
  children: Array<{ deliveryId: string }>
}

/** Withdraws every child offer atomically while leaving the deliveries assignable. */
export async function writeDeliveryBatchUnassign(write: DeliveryBatchReleaseWrite): Promise<void> {
  const fieldPaths = ['partnerUid', 'status', 'adminStatus', 'cancellationReason', 'completedAt', 'updatedAt']
  await commitDeliveryWrites(write.config, write.token, write.children.map((child) => ({
    deliveryId: child.deliveryId,
    fields: {
      partnerUid: '',
      status: 'cancelled',
      adminStatus: 'Pending',
      cancellationReason: write.reason,
      completedAt: null,
      updatedAt: write.at,
    },
    fieldPaths,
    requireExisting: true,
  })))
}

/** Cancels every child delivery in one atomic commit. */
export async function writeDeliveryBatchCancellation(write: DeliveryBatchReleaseWrite): Promise<void> {
  const fieldPaths = ['status', 'adminStatus', 'cancellationReason', 'completedAt', 'updatedAt']
  await commitDeliveryWrites(write.config, write.token, write.children.map((child) => ({
    deliveryId: child.deliveryId,
    fields: {
      status: 'cancelled',
      adminStatus: 'Cancelled',
      cancellationReason: write.reason,
      completedAt: write.at,
      updatedAt: write.at,
    },
    fieldPaths,
    requireExisting: true,
  })))
}

export interface DeliveryDetailsWrite {
  config: PartnerAppConfig
  token: string
  deliveryId: string
  partnerAppUid: string
  category: 'Grocery' | 'Restaurant'
  pickupName: string
  pickupAddress: string
  pickupLatitude: number
  pickupLongitude: number
  dropName: string
  dropAddress: string
  dropLatitude: number
  dropLongitude: number
  distanceKm: number
  etaMinutes: number
  earnings: number
  itemCount: number
  paymentMode: 'Prepaid' | 'Cash on delivery' | 'UPI'
  customerName: string | null
  customerPhone: string | null
  /** Customer Firebase Auth UID for delivery chat; omitted when not supplied. */
  customerUid?: string | null
  orderValue: number | null
  collectAmount: number | null
  note: string | null
  at: string
}

interface DeliveryDocumentSnapshot {
  fields: Record<string, unknown>
  partnerUid: string
  status: string
}

async function readDeliveryDocument(
  config: PartnerAppConfig,
  token: string,
  documentId: string,
): Promise<DeliveryDocumentSnapshot | null> {
  const url = partnerAppCollectionDocumentEndpoint(config, 'deliveries', documentId)
  const headers: Record<string, string> = { Accept: 'application/json' }
  const accessToken = await resolvePartnerAppToken(token, config.apiKey)
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  let response: Response
  try {
    response = await fetchWithTimeout(url, { headers, cache: 'no-store' }, 'Delivery detail read timed out after 20 seconds.')
  } catch (error) {
    throw new PartnerAppRequestError(
      `Could not reach delivery_app's delivery record.${error instanceof Error ? ` (${error.message})` : ''}`,
      url,
    )
  }
  if (response.status === 404) return null
  if (!response.ok) {
    throw new PartnerAppRequestError(
      `Could not read the live delivery before editing (HTTP ${response.status}).`,
      url,
    )
  }
  const body: unknown = await response.json()
  if (!isRecord(body) || !isRecord(body.fields)) {
    throw new PartnerAppRequestError('The live delivery record was not valid.', url)
  }
  const fields = decodeFirestoreFields(body.fields)
  return {
    fields,
    partnerUid: typeof fields.partnerUid === 'string' ? fields.partnerUid.trim() : '',
    status: typeof fields.status === 'string' ? fields.status.trim() : '',
  }
}

/**
 * Updates the route, customer, package, and payout details of an existing
 * offer without touching its status, acceptance, events, proof, location, or
 * drop code. Refuses to write after the partner has accepted or declined.
 */
export async function writeDeliveryDetails(write: DeliveryDetailsWrite): Promise<void> {
  const current = await readDeliveryDocument(write.config, write.token, write.deliveryId)
  if (!current) {
    throw new PartnerAppRequestError(
      'The live delivery offer no longer exists. Refresh and reassign before editing.',
      partnerAppCollectionDocumentEndpoint(write.config, 'deliveries', write.deliveryId),
    )
  }
  if (current.partnerUid !== write.partnerAppUid) {
    throw new PartnerAppRequestError(
      'The live delivery is assigned to a different partner. Refresh before editing.',
      partnerAppCollectionDocumentEndpoint(write.config, 'deliveries', write.deliveryId),
    )
  }
  if (current.status !== 'assigned') {
    throw new PartnerAppRequestError(
      'The partner has already accepted or started this delivery. Details are locked after acceptance.',
      partnerAppCollectionDocumentEndpoint(write.config, 'deliveries', write.deliveryId),
    )
  }
  const partnerResponse = isRecord(current.fields.partnerResponse) ? current.fields.partnerResponse : null
  if (partnerResponse?.decision === 'rejected') {
    throw new PartnerAppRequestError(
      'The partner declined this offer. Reassign the delivery before editing it.',
      partnerAppCollectionDocumentEndpoint(write.config, 'deliveries', write.deliveryId),
    )
  }

  const customerPhone = write.customerPhone?.replace(/\D/g, '') ?? ''
  const fields = {
    category: write.category,
    pickup: {
      name: write.pickupName,
      address: write.pickupAddress,
      latitude: write.pickupLatitude,
      longitude: write.pickupLongitude,
    },
    destination: {
      name: write.dropName,
      address: write.dropAddress,
      latitude: write.dropLatitude,
      longitude: write.dropLongitude,
    },
    distanceKm: write.distanceKm,
    etaMinutes: write.etaMinutes,
    earnings: write.earnings,
    itemCount: write.itemCount,
    paymentMode: write.paymentMode,
    customerName: write.customerName,
    customerPhone: customerPhone || null,
    ...(write.customerUid ? { customerUid: write.customerUid } : {}),
    customerPhoneMasked: customerPhone ? `+91 ••••• ${customerPhone.slice(-4)}` : null,
    orderValue: write.orderValue,
    collectAmount: write.collectAmount,
    note: write.note,
    updatedAt: write.at,
  }
  await requestDeliveryDocument(
    write.config,
    write.token,
    write.deliveryId,
    fields,
    Object.keys(fields),
  )
}

export interface DeliveryCancellationWrite {
  config: PartnerAppConfig
  token: string
  deliveryId: string
  /** delivery_app Firebase UID the offer was written for. */
  partnerAppUid: string
  reason: string
  at: string
}

/** Removes an unaccepted offer from the previous partner's app. */
export async function writeDeliveryUnassign(write: DeliveryCancellationWrite): Promise<void> {
  await requestDeliveryDocument(
    write.config,
    write.token,
    write.deliveryId,
    {
      partnerUid: '',
      status: 'cancelled',
      adminStatus: 'Pending',
      cancellationReason: write.reason,
      completedAt: null,
      updatedAt: write.at,
    },
    ['partnerUid', 'status', 'adminStatus', 'cancellationReason', 'completedAt', 'updatedAt'],
  )
}

/** Cancels an offer or an in-progress delivery on the shared document. */
export async function writeDeliveryCancellation(write: DeliveryCancellationWrite): Promise<void> {
  await requestDeliveryDocument(
    write.config,
    write.token,
    write.deliveryId,
    {
      status: 'cancelled',
      adminStatus: 'Cancelled',
      cancellationReason: write.reason,
      completedAt: write.at,
      updatedAt: write.at,
    },
    ['status', 'adminStatus', 'cancellationReason', 'completedAt', 'updatedAt'],
  )
}
