/**
 * Gateway routing for assignment and job/code reads.
 *
 * The DELIVERY gateway is only used after `VITE_DELIVERY_API_BASE_URL` is set
 * and `GET /v1/admin/session` succeeds. Until then, and for legacy records that
 * have no matching backend job or partner, the Admin console keeps using the
 * direct delivery_app Firestore path.
 */

import type {
  AdminSession,
  DeliveryBackendClient,
  DeliveryJob,
  DeliveryOffer,
  PartnerSummary,
} from './deliveryBackend.ts'
import { deliveryBackend } from './deliveryBackend.ts'

export interface DeliveryGatewaySession {
  live: boolean
  session: AdminSession | null
  error: string | null
}

const SESSION_CACHE_MS = 60_000
let cachedSession: { baseUrl: string; checkedAt: number; state: DeliveryGatewaySession } | null = null

/** Verifies the admin session once per minute so disabled gateways stay quiet. */
export async function checkDeliveryGatewaySession(
  client: DeliveryBackendClient | null = deliveryBackend(),
  now = Date.now(),
): Promise<DeliveryGatewaySession> {
  if (!client) return { live: false, session: null, error: null }
  if (cachedSession && cachedSession.baseUrl === client.baseUrl && now - cachedSession.checkedAt < SESSION_CACHE_MS) {
    return cachedSession.state
  }
  try {
    const session = await client.session()
    const state: DeliveryGatewaySession = { live: true, session, error: null }
    cachedSession = { baseUrl: client.baseUrl, checkedAt: now, state }
    return state
  } catch (error) {
    const state: DeliveryGatewaySession = {
      live: false,
      session: null,
      error: error instanceof Error ? error.message : 'The DELIVERY gateway session could not be verified.',
    }
    cachedSession = { baseUrl: client.baseUrl, checkedAt: now, state }
    return state
  }
}

export function resetDeliveryGatewaySessionCache() {
  cachedSession = null
}

function normalizeId(value: string) {
  return value.trim().replace(/^#/, '').toLowerCase()
}

/** Matches a gateway job to a console delivery by opaque id, display id or external reference. */
export function backendJobMatchesDeliveryId(job: DeliveryJob, deliveryId: string) {
  const target = normalizeId(deliveryId)
  return [job.id, job.displayId, job.externalReference?.displayId ?? '']
    .some((candidate) => Boolean(candidate) && normalizeId(candidate) === target)
}

/**
 * Resolves a console delivery to a DELIVERY job. A missing mapping is not an
 * error: legacy deliveries stay on the direct delivery_app write path.
 */
export async function resolveBackendJob(client: DeliveryBackendClient, deliveryId: string): Promise<DeliveryJob | null> {
  try {
    const job = await client.getJob(deliveryId)
    if (backendJobMatchesDeliveryId(job, deliveryId)) return job
  } catch {
    // Job ids are opaque UUIDs; fall through to a display-id page search.
  }
  try {
    const page = await client.listJobs({ limit: 100 })
    return page.items.find((job) => backendJobMatchesDeliveryId(job, deliveryId)) ?? null
  } catch {
    return null
  }
}

/** Resolves an Admin partner to the DELIVERY partner by the linked Firebase UID. */
export async function resolveBackendPartner(
  client: DeliveryBackendClient,
  partnerAppUid: string,
): Promise<PartnerSummary | null> {
  if (!partnerAppUid.trim()) return null
  try {
    let cursor: string | undefined
    for (let page = 0; page < 5; page += 1) {
      const result = await client.listPartners({ limit: 100, cursor })
      const match = result.items.find((partner) => partner.uid === partnerAppUid)
      if (match) return match
      if (!result.nextCursor) break
      cursor = result.nextCursor
    }
  } catch {
    // No mapping means the direct Firestore path remains authoritative.
  }
  return null
}

export interface GatewayAssignmentInput {
  client: DeliveryBackendClient
  deliveryId: string
  partnerAppUid: string
  expiresInSeconds: number
  reason: string
}

export type GatewayAssignmentOutcome =
  | { status: 'published'; job: DeliveryJob; offer: DeliveryOffer | null; assignmentId: string | null }
  | { status: 'unmapped'; detail: string }

/**
 * Creates and publishes a new offer, or reassigns the active assignment. The
 * caller sends the partner accept timer as `expiresInSeconds` so both the
 * gateway and the direct Firestore path use the same configured deadline.
 */
export async function assignDeliveryThroughGateway(
  input: GatewayAssignmentInput,
): Promise<GatewayAssignmentOutcome> {
  const job = await resolveBackendJob(input.client, input.deliveryId)
  if (!job) return { status: 'unmapped', detail: 'No matching DELIVERY backend job.' }

  const partner = await resolveBackendPartner(input.client, input.partnerAppUid)
  if (!partner) return { status: 'unmapped', detail: 'No matching DELIVERY backend partner.' }

  const expiresInSeconds = Math.max(1, Math.round(input.expiresInSeconds))
  if (job.activeAssignmentId) {
    const result = await input.client.reassign(job.id, job.activeAssignmentId, {
      partnerId: partner.id,
      reason: input.reason,
      expiresInSeconds,
    })
    return { status: 'published', job, offer: result.offer, assignmentId: result.assignment.id }
  }

  if (job.activeOfferId) {
    await input.client.withdrawOffer(job.id, job.activeOfferId, { reason: 'Replaced by a new Admin assignment.' })
  }
  const draft = await input.client.createOffer(job.id, { partnerId: partner.id, expiresInSeconds })
  const offer = await input.client.publishOffer(job.id, draft.id)
  return { status: 'published', job, offer, assignmentId: null }
}
