/**
 * Client for the approved DELIVERY API contract.
 *
 * The backend is the only writer of delivery jobs, offers, assignments, events
 * and delivery codes. This client never talks to NOMAD and never invents an
 * endpoint outside `docs/phase-0/DELIVERY_API_CONTRACT.md`.
 */

import { firebaseWebConfig } from '../config/firebase.ts'
import { resolvePartnerAppToken } from './firebaseAuth.ts'
import { readPartnerAppToken } from './partnerApp.ts'

export type DeliverySourceType = 'grocery' | 'restaurant'
export type DeliveryJobStatus =
  | 'DRAFT'
  | 'READY_FOR_ASSIGNMENT'
  | 'OFFERED'
  | 'ACCEPTED'
  | 'PICKUP_ARRIVED'
  | 'PICKED_UP'
  | 'IN_TRANSIT'
  | 'DROP_ARRIVED'
  | 'DELIVERED'
  | 'CANCELLED'
export type OfferStatus = 'DRAFT' | 'PUBLISHED' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'WITHDRAWN'
export type AssignmentStatus = 'ACTIVE' | 'COMPLETED' | 'RELEASED' | 'CANCELLED'
export type OperatorVerificationMethod = 'callback_seller' | 'callback_buyer' | 'in_person' | 'seller_ticket'

export interface DeliveryApiErrorPayload {
  code: string
  message: string
  details?: unknown
  requestId?: string
  retryable?: boolean
}

export class DeliveryBackendError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown
  readonly requestId?: string
  readonly retryable: boolean

  constructor(status: number, error: DeliveryApiErrorPayload) {
    super(error.message)
    this.name = 'DeliveryBackendError'
    this.status = status
    this.code = error.code
    this.details = error.details
    this.requestId = error.requestId
    this.retryable = error.retryable === true
  }
}

export interface AdminSession {
  adminId: string
  permissions: string[]
  serverTime: string
}

export interface PartnerSummary {
  id: string
  uid: string
  fullName: string
  phoneMasked: string
  email: string | null
  city: string | null
  vehicleType: string
  serviceAreas: string[]
  status: string
  applicationStatus: string
  kycStatus: string
  availability: string
  activeJobs: number
  maxActiveJobs: number
  version: number
}

export interface DeliveryJob {
  id: string
  displayId: string
  sourceType: DeliverySourceType
  externalReference: {
    system: 'manual' | string
    displayId: string
    trust: 'untrusted'
    note?: string | null
  } | null
  provenance: {
    orderData: 'operator_entered'
    operatorVerification: {
      method: OperatorVerificationMethod
      verifiedBy: string
      verifiedAt: string
      evidenceRef: string
    }
  }
  seller: {
    name: string
    shopId: string | null
    phoneMasked: string
    address: string
  }
  buyer: {
    name: string
    phoneMasked: string
    address: string
    instructions: string | null
  }
  pickup: { name: string; address: string; latitude: number; longitude: number }
  drop: { name: string; address: string; latitude: number; longitude: number }
  package: { itemCount: number; weightKg: number | null; description: string | null }
  payment: { mode: string; orderValuePaise: number | null; collectAmountPaise: number | null }
  schedule: { pickupAfter: string | null; deliverBy: string | null }
  status: DeliveryJobStatus
  deliveryCode: {
    issued: boolean
    version: number | null
    issuedAt: string | null
    expiresAt: string | null
    consumedAt: string | null
    attemptsRemaining: number | null
    lockedUntil: string | null
  }
  activeOfferId: string | null
  activeAssignmentId: string | null
  /** Offer history returned by GET /v1/admin/delivery-jobs/{jobId}. */
  offers?: DeliveryOffer[]
  /** Active assignment returned by the job detail endpoint. */
  assignment?: DeliveryAssignment | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface DeliveryOffer {
  id: string
  jobId: string
  partnerId: string
  status: OfferStatus
  expiresAt: string | null
  createdAt: string
  respondedAt: string | null
  rejectionReason: string | null
  version: number
}

export interface DeliveryAssignment {
  id: string
  jobId: string
  partnerId: string
  status: AssignmentStatus
  acceptedAt: string | null
  releasedAt: string | null
  releaseReason: string | null
  completedAt: string | null
  version: number
}

export interface DeliveryEvent {
  id: string
  jobId: string
  type: string
  actorType: 'admin' | 'partner' | 'system' | string
  actorId: string | null
  at: string
  data: Record<string, unknown> | null
}

export interface Paginated<T> {
  items: T[]
  nextCursor: string | null
}

export interface CreateJobRequest {
  sourceType: DeliverySourceType
  externalReference: {
    system: 'manual'
    displayId: string
    note?: string | null
  }
  seller: {
    name: string
    shopId?: string | null
    phone: string
    address: string
    latitude: number
    longitude: number
  }
  buyer: {
    name: string
    phone: string
    address: string
    latitude: number
    longitude: number
    instructions?: string | null
  }
  package: {
    itemCount: number
    weightKg?: number | null
    description?: string | null
  }
  payment: {
    mode: 'prepaid' | 'cod' | 'upi'
    orderValuePaise?: number | null
    collectAmountPaise?: number | null
  }
  schedule: {
    pickupAfter?: string | null
    deliverBy?: string | null
  }
  operatorVerification: {
    method: OperatorVerificationMethod
    verifiedAt: string
    evidenceRef: string
  }
  duplicateOverride?: { reason: string; confirmedBy: string } | null
}

export interface IssueDeliveryCodeRequest {
  reason: string
  ttlHours?: number
  rotate?: boolean
}

export interface IssuedDeliveryCode {
  code: string
  codeVersion: number
  issuedAt: string
  expiresAt: string
}

export interface OfferExpirySweepResult {
  expired: number
  offerIds: string[]
}

export interface CreateOfferRequest {
  partnerId: string
  expiresInSeconds?: number
}

export interface DeliveryBackendClientOptions {
  /** Full API base including `/v1`, for example `https://api.example.com/v1`. */
  baseUrl: string
  getToken: () => Promise<string>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH'
  body?: unknown
  query?: Record<string, string | number | undefined>
  idempotencyKey?: string
  ifMatch?: string | number
  signal?: AbortSignal
}

const DEFAULT_TIMEOUT_MS = 20_000
const MUTATION_METHODS = new Set(['POST', 'PATCH'])

export function deliveryApiBaseUrl() {
  const configured = (import.meta.env?.VITE_DELIVERY_API_BASE_URL ?? '').trim().replace(/\/+$/, '')
  if (!configured) return ''
  return /\/v1$/i.test(configured) ? configured : `${configured}/v1`
}

export function isDeliveryBackendConfigured() {
  return Boolean(deliveryApiBaseUrl())
}

export function createIdempotencyKey(prefix = 'adm') {
  const api = globalThis.crypto
  if (api && typeof api.randomUUID === 'function') return `${prefix}_${api.randomUUID()}`
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}

export function createDeliveryBackendClient(options: DeliveryBackendClientOptions) {
  const configuredBaseUrl = options.baseUrl.trim().replace(/\/+$/, '')
  if (!configuredBaseUrl) throw new Error('DELIVERY API base URL is not configured.')
  const baseUrl = /\/v1$/i.test(configuredBaseUrl) ? configuredBaseUrl : `${configuredBaseUrl}/v1`
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  if (!fetchImpl) throw new Error('Fetch is not available for the DELIVERY API client.')

  async function request<T>(path: string, requestOptions: RequestOptions = {}): Promise<T> {
    const method = requestOptions.method ?? 'GET'
    const url = new URL(`${baseUrl}${path.startsWith('/') ? path : `/${path}`}`)
    for (const [key, value] of Object.entries(requestOptions.query ?? {})) {
      if (value === undefined || value === '') continue
      url.searchParams.set(key, String(value))
    }
    const token = (await options.getToken()).trim()
    if (!token) throw new DeliveryBackendError(401, { code: 'UNAUTHENTICATED', message: 'Sign in with a Firebase administrator account.' })
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'Cache-Control': 'no-store',
    }
    if (requestOptions.body !== undefined) headers['Content-Type'] = 'application/json'
    if (MUTATION_METHODS.has(method)) headers['Idempotency-Key'] = requestOptions.idempotencyKey ?? createIdempotencyKey()
    if (requestOptions.ifMatch !== undefined) headers['If-Match'] = String(requestOptions.ifMatch)

    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    requestOptions.signal?.addEventListener('abort', () => controller.abort(), { once: true })
    let response: Response
    try {
      response = await fetchImpl(url.toString(), {
        method,
        headers,
        cache: 'no-store',
        signal: controller.signal,
        body: requestOptions.body === undefined ? undefined : JSON.stringify(requestOptions.body),
      })
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError'
      throw new DeliveryBackendError(0, {
        code: aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: aborted
          ? 'The DELIVERY backend did not respond within 20 seconds.'
          : `Could not reach the DELIVERY backend.${error instanceof Error ? ` (${error.message})` : ''}`,
        retryable: true,
      })
    } finally {
      globalThis.clearTimeout(timeout)
    }

    if (!response.ok) {
      let payload: DeliveryApiErrorPayload = {
        code: `HTTP_${response.status}`,
        message: `DELIVERY backend request failed with HTTP ${response.status}.`,
        retryable: response.status === 429 || response.status >= 500,
      }
      try {
        const body: unknown = await response.json()
        if (body && typeof body === 'object' && 'error' in body) {
          const candidate = (body as { error?: unknown }).error
          if (candidate && typeof candidate === 'object') {
            const record = candidate as Record<string, unknown>
            payload = {
              code: typeof record.code === 'string' ? record.code : payload.code,
              message: typeof record.message === 'string' ? record.message : payload.message,
              details: record.details,
              requestId: typeof record.requestId === 'string' ? record.requestId : undefined,
              retryable: typeof record.retryable === 'boolean' ? record.retryable : payload.retryable,
            }
          }
        }
      } catch {
        // Non-JSON error body; keep the status-based error.
      }
      throw new DeliveryBackendError(response.status, payload)
    }

    if (response.status === 204) return undefined as T
    const text = await response.text()
    if (!text.trim()) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      throw new DeliveryBackendError(response.status, {
        code: 'INVALID_RESPONSE',
        message: 'The DELIVERY backend returned a response that was not valid JSON.',
        retryable: false,
      })
    }
  }

  return {
    baseUrl,
    session: () => request<AdminSession>('/admin/session'),
    listPartners: (query?: { status?: string; availability?: string; query?: string; cursor?: string; limit?: number }) =>
      request<Paginated<PartnerSummary>>('/admin/partners', { query }),
    getPartner: (partnerId: string) => request<PartnerSummary>(`/admin/partners/${encodeURIComponent(partnerId)}`),
    getPartnerKyc: (partnerId: string) => request<unknown>(`/admin/partners/${encodeURIComponent(partnerId)}/kyc`),
    reviewPartnerKyc: (partnerId: string, body: unknown, idempotencyKey?: string, ifMatch?: string | number) =>
      request<unknown>(`/admin/partners/${encodeURIComponent(partnerId)}/kyc/review`, { method: 'POST', body, idempotencyKey, ifMatch }),
    setPartnerStatus: (partnerId: string, body: unknown, idempotencyKey?: string, ifMatch?: string | number) =>
      request<PartnerSummary>(`/admin/partners/${encodeURIComponent(partnerId)}/status`, { method: 'POST', body, idempotencyKey, ifMatch }),
    createJob: (body: CreateJobRequest, idempotencyKey?: string) =>
      request<DeliveryJob>('/admin/delivery-jobs', { method: 'POST', body, idempotencyKey }),
    listJobs: (query?: { status?: string; sourceType?: string; partnerId?: string; from?: string; to?: string; cursor?: string; limit?: number }) =>
      request<Paginated<DeliveryJob>>('/admin/delivery-jobs', { query }),
    getJob: (jobId: string) => request<DeliveryJob>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}`),
    updateJob: (jobId: string, body: unknown, ifMatch: string | number, idempotencyKey?: string) =>
      request<DeliveryJob>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}`, { method: 'PATCH', body, ifMatch, idempotencyKey }),
    issueCode: (jobId: string, body: IssueDeliveryCodeRequest, idempotencyKey?: string) =>
      request<IssuedDeliveryCode>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/delivery-code`, { method: 'POST', body, idempotencyKey }),
    createOffer: (jobId: string, body: CreateOfferRequest, idempotencyKey?: string) =>
      request<DeliveryOffer>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/offers`, { method: 'POST', body, idempotencyKey }),
    publishOffer: (jobId: string, offerId: string, idempotencyKey?: string) =>
      request<DeliveryOffer>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/offers/${encodeURIComponent(offerId)}/publish`, { method: 'POST', body: {}, idempotencyKey }),
    withdrawOffer: (jobId: string, offerId: string, body: { reason: string }, idempotencyKey?: string) =>
      request<DeliveryOffer>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/offers/${encodeURIComponent(offerId)}/withdraw`, { method: 'POST', body, idempotencyKey }),
    expireOffer: (jobId: string, offerId: string, body: { reason: string }, idempotencyKey?: string) =>
      request<DeliveryOffer>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/offers/${encodeURIComponent(offerId)}/expire`, { method: 'POST', body, idempotencyKey }),
    /**
     * Triggers the server-side offer sweep. The contract reserves this endpoint
     * for the internal scheduler, but the Admin console calls it with its admin
     * token only when the gateway session is live, as the pilot's manual fallback.
     */
    expireDue: (body: { now?: string } = {}, idempotencyKey?: string) =>
      request<OfferExpirySweepResult>('/internal/offers/expire-due', { method: 'POST', body, idempotencyKey }),
    reassign: (jobId: string, assignmentId: string, body: { partnerId: string; reason: string; expiresInSeconds?: number }, idempotencyKey?: string) =>
      request<{ assignment: DeliveryAssignment; offer: DeliveryOffer }>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/assignments/${encodeURIComponent(assignmentId)}/reassign`, { method: 'POST', body, idempotencyKey }),
    cancelJob: (jobId: string, body: { reason: string }, idempotencyKey?: string) =>
      request<DeliveryJob>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body, idempotencyKey }),
    listEvents: (jobId: string, query?: { cursor?: string; limit?: number }) =>
      request<Paginated<DeliveryEvent>>(`/admin/delivery-jobs/${encodeURIComponent(jobId)}/events`, { query }),
  }
}

export type DeliveryBackendClient = ReturnType<typeof createDeliveryBackendClient>

let defaultClient: DeliveryBackendClient | null = null

/** Returns null until `VITE_DELIVERY_API_BASE_URL` is configured. */
export function deliveryBackend(): DeliveryBackendClient | null {
  const baseUrl = deliveryApiBaseUrl()
  if (!baseUrl) return null
  if (!defaultClient || defaultClient.baseUrl !== baseUrl) {
    defaultClient = createDeliveryBackendClient({
      baseUrl,
      getToken: () => resolvePartnerAppToken(readPartnerAppToken(), firebaseWebConfig.apiKey),
    })
  }
  return defaultClient
}
