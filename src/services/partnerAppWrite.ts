/**
 * Write-through helpers for the delivery_app partner document.
 *
 * The admin console deliberately talks to Firestore over REST. When an
 * Administrator approves/rejects an application or suspends/restores an
 * account, the same decision is PATCHed onto `partners/{uid}` in delivery_app
 * so the partner app's live listener can react immediately.
 */

import type { PartnerAppConfig } from '../domain/model.ts'
import { fetchWithTimeout, isRecord, PartnerAppRequestError, partnerAppCollectionDocumentEndpoint } from './partnerApp.ts'
import { resolvePartnerAppToken } from './firebaseAuth.ts'

export type PartnerAppAccountStatus = 'pending' | 'active' | 'paused'

export function encodeValue(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return { nullValue: null }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value }
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } }
  if (isRecord(value)) {
    return {
      mapValue: {
        fields: Object.fromEntries(Object.entries(value).map(([key, child]) => [key, encodeValue(child)])),
      },
    }
  }
  return { nullValue: null }
}

async function patchCollectionDocument(
  config: PartnerAppConfig,
  token: string,
  collection: string,
  documentId: string,
  fields: Record<string, unknown>,
  timeoutMessage: string,
): Promise<void> {
  const url = new URL(partnerAppCollectionDocumentEndpoint(config, collection, documentId))
  for (const field of Object.keys(fields)) url.searchParams.append('updateMask.fieldPaths', field)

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
      body: JSON.stringify({
        fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encodeValue(value)])),
      }),
    }, timeoutMessage)
  } catch (error) {
    throw new PartnerAppRequestError(
      `Could not reach delivery_app's Firestore document.${error instanceof Error ? ` (${error.message})` : ''}`,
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
      ? ' Sign in a Firebase administrator in Settings → Partner app, or verify that firestore.rules allows the admin UID.'
      : ''
    throw new PartnerAppRequestError(
      `delivery_app update failed (HTTP ${response.status})${detail ? `: ${detail}` : '.'}${authHint}`,
      url.toString(),
    )
  }
}

async function patchPartnerDocument(
  config: PartnerAppConfig,
  token: string,
  documentId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  await patchCollectionDocument(
    config,
    token,
    config.partnersCollection,
    documentId,
    fields,
    'delivery_app partner update timed out after 20 seconds.',
  )
}

export interface ApplicationDecisionWrite {
  config: PartnerAppConfig
  token: string
  partnerAppUid: string
  applicationId: string
  /** The admin partner directory ID created by an approval, when available. */
  adminPartnerId: string | null
  decision: 'Approved' | 'Rejected'
  reason: string
  reviewedBy: string
  at: string
}

/** Mirrors an admin KYC decision onto delivery_app's partner document. */
export async function writeApplicationDecision(write: ApplicationDecisionWrite): Promise<void> {
  const approved = write.decision === 'Approved'
  await patchPartnerDocument(write.config, write.token, write.partnerAppUid, {
    applicationStatus: approved ? 'approved' : 'rejected',
    status: approved ? 'active' : 'pending',
    statusUpdatedAt: write.at,
    updatedAt: write.at,
    adminPartnerId: write.adminPartnerId,
    adminReview: {
      decision: approved ? 'approved' : 'rejected',
      reason: write.reason.trim() || null,
      applicationId: write.applicationId,
      reviewedBy: write.reviewedBy,
      reviewedAt: write.at,
      adminPartnerId: write.adminPartnerId,
    },
  })
}

export interface AccountStatusWrite {
  config: PartnerAppConfig
  token: string
  partnerAppUid: string
  adminPartnerId: string | null
  /** true reinstates the account; false suspends it. */
  active: boolean
  reason: string
  updatedBy: string
  /** Timed suspension deadline; cleared when the account is reinstated. */
  suspendedUntil?: string | null
  suspensionDays?: number | null
  at: string
}

/** Mirrors an admin suspension/reinstatement onto delivery_app's partner document. */
export async function writePartnerAccountStatus(write: AccountStatusWrite): Promise<void> {
  await patchPartnerDocument(write.config, write.token, write.partnerAppUid, {
    status: write.active ? 'active' : 'paused',
    statusUpdatedAt: write.at,
    updatedAt: write.at,
    adminPartnerId: write.adminPartnerId,
    adminSuspension: {
      active: !write.active,
      reason: write.reason.trim() || null,
      updatedBy: write.updatedBy,
      updatedAt: write.at,
      adminPartnerId: write.adminPartnerId,
      until: write.active ? null : write.suspendedUntil ?? null,
      days: write.active ? null : write.suspensionDays ?? null,
    },
  })
}

export interface PartnerProfileWrite {
  config: PartnerAppConfig
  token: string
  partnerAppUid: string
  adminPartnerId: string
  fullName: string
  phone: string
  email: string
  addressLine: string
  city: string
  pincode: string
  vehicleType: string
  serviceAreas: string[]
  upiId: string | null
  at: string
}

/** Mirrors Administrator-edited profile details onto delivery_app's partner document. */
export async function writePartnerProfile(write: PartnerProfileWrite): Promise<void> {
  await patchPartnerDocument(write.config, write.token, write.partnerAppUid, {
    fullName: write.fullName.trim(),
    phone: write.phone.trim(),
    email: write.email.trim(),
    addressLine: write.addressLine.trim(),
    city: write.city.trim(),
    pincode: write.pincode.trim(),
    vehicleType: write.vehicleType,
    serviceAreas: write.serviceAreas,
    upiId: write.upiId,
    updatedAt: write.at,
    adminPartnerId: write.adminPartnerId,
  })
}

export interface PartnerVehicleWrite {
  config: PartnerAppConfig
  token: string
  partnerAppUid: string
  vehicleType: string
  model: string
  colour: string
  registrationNumber: string
  licenceNumber: string
  at: string
}

/** Mirrors Administrator-edited vehicle details onto delivery_app's vehicles document. */
export async function writePartnerVehicle(write: PartnerVehicleWrite): Promise<void> {
  await patchCollectionDocument(
    write.config,
    write.token,
    'vehicles',
    write.partnerAppUid,
    {
      partnerId: write.partnerAppUid,
      type: write.vehicleType,
      model: write.model.trim(),
      colour: write.colour.trim(),
      registrationNumber: write.registrationNumber.trim(),
      licenceNumber: write.licenceNumber.trim(),
      updatedAt: write.at,
    },
    'delivery_app vehicle update timed out after 20 seconds.',
  )
}
