import { adminUserFromAccount, normalizeAdminAccess, normalizeAdminEmail, userCan, userCanReadNotification } from '../domain/admin.ts'
import { batchStatusFor, buildManualBatchRoute, DEFAULT_BATCH_CAPACITY, getBatchGrouping, getBatchOrderEligibility, getPartnerBatchEligibility, MAX_BATCH_ORDERS, MIN_BATCH_ORDERS } from '../domain/batches.ts'
import { DELIVERY_MILESTONES, type AdminAccount, type AdminRole, type AdminSection, type Assignment, type AuditEventType, type AuditLogEntry, type BatchEvent, type BatchRoutePlan, type Delivery, type DeliveryBatch, type DeliveryMilestoneName, type DeliveryProvenance, type DeliveryStatus, type DocumentStatus, type LiveOrderSnapshot, type NotificationCategory, type OperationsState, type Partner, type PartnerAppConfig, type PartnerAppDocument, type PartnerAppRecord, type PartnerAppTicket, type PartnerApplication, type PartnerDetailsUpdate, type PartnerDocumentReview, type PartnerPresence, type PartnerTraining, type Permission } from '../domain/model.ts'
import { createDemoState } from '../domain/seed.ts'
import { getPartnerEligibility, getActiveAssignment, hasPartnerAccepted, isLivePartnerApproved, nextPartnerId, liveServiceAreas, livePresenceState } from '../domain/operations.ts'
import { createBuyerHandoverCode } from '../domain/estimates.ts'
import { DEFAULT_SUSPENSION_DAYS, formatSuspensionEnd, isValidSuspensionDays, suspensionDaysLabel, suspensionEnd } from '../domain/suspension.ts'

export interface AppFrame {
  data: OperationsState
  feedback: { id: number; kind: 'success' | 'error' | 'info'; message: string } | null
  sequence: number
}

export type OperationAction =
  | { type: 'delivery.create'; pickup: string; drop: string; pickupPincode?: string | null; dropPincode?: string | null; pickupLocation?: Delivery['pickupLocation']; dropLocation?: Delivery['dropLocation']; packageSize: Delivery['packageSize']; weight: number; vehicle: Delivery['vehicleRequirement']; scheduledStart: string; scheduledEnd: string; instructions: string; category?: Delivery['category']; itemCount?: number; paymentMode?: Delivery['paymentMode']; earnings?: number | null; customerName?: string; customerPhone?: string; customerUid?: string; orderValue?: number | null; collectAmount?: number | null; provenance?: DeliveryProvenance | null }
  | { type: 'delivery.update'; deliveryId: string; pickup: string; drop: string; pickupPincode?: string | null; dropPincode?: string | null; pickupLocation?: Delivery['pickupLocation']; dropLocation?: Delivery['dropLocation']; packageSize: Delivery['packageSize']; weight: number; vehicle: Delivery['vehicleRequirement']; scheduledStart: string; scheduledEnd: string; instructions: string; category?: Delivery['category']; itemCount?: number; paymentMode?: Delivery['paymentMode']; earnings?: number | null; customerName?: string; customerPhone?: string; customerUid?: string; orderValue?: number | null; collectAmount?: number | null }
  | { type: 'delivery.assign'; deliveryId: string; partnerId: string }
  | { type: 'delivery.generate-buyer-code'; deliveryId: string }
  | { type: 'delivery.unassign'; deliveryId: string; reason: string }
  | { type: 'delivery.advance'; deliveryId: string }
  | { type: 'delivery.delay'; deliveryId: string; reason: string }
  | { type: 'delivery.clear-delay'; deliveryId: string; reason: string }
  | { type: 'delivery.cancel'; deliveryId: string; reason: string }
  | { type: 'delivery.sync-live'; at: string; deliveries: Array<{ id: string; status: 'delivered' | 'cancelled'; cancellationReason: string | null; completedAt: string | null }> }
  | { type: 'delivery.sync-live-orders'; at: string; orders: LiveOrderSnapshot[] }
  | { type: 'batch.create'; batchId: string; orderIds: string[]; partnerId?: string | null; routeConfirmed?: boolean; route?: BatchRoutePlan; reason?: string }
  | { type: 'batch.assign'; batchId: string; partnerId: string; reason?: string }
  | { type: 'batch.reassign'; batchId: string; partnerId: string; reason: string }
  | { type: 'batch.remove-order'; batchId: string; orderId: string; reason: string }
  | { type: 'batch.cancel'; batchId: string; reason: string }
  | { type: 'batch.expire-due'; now: number }
  | { type: 'offer.create'; deliveryId: string; partnerId: string }
  | { type: 'offer.send'; offerId: string }
  | { type: 'offer.accept'; offerId: string }
  | { type: 'offer.reject'; offerId: string; reason: string }
  | { type: 'offer.expire'; offerId: string }
  | { type: 'offer.expire-due'; now: number }
  | { type: 'partner.create'; partnerId: string; name: string; phone: string; email: string; vehicle: Partner['vehicle']; serviceAreas: string[]; registrationLast4: string; note: string; maxActiveOrders?: number }
  | { type: 'partner.details'; partnerId: string; details: PartnerDetailsUpdate; reason: string }
  | { type: 'partner.restrict'; partnerId: string; status: 'Restricted' | 'Suspended'; reason: string; durationDays?: number }
  | { type: 'partner.restore'; partnerId: string; reason: string }
  | { type: 'partner.expire-suspensions'; now: number }
  | { type: 'partner.availability'; partnerId: string; availability: 'Available' | 'Offline'; reason: string }
  | { type: 'partner.capacity'; partnerId: string; maxActiveOrders: number; reason: string }
  | { type: 'document.update'; documentId: string; status: DocumentStatus; reason: string; expiresAt: string | null }
  | { type: 'application.approve'; applicationId: string; note: string }
  | { type: 'application.reject'; applicationId: string; reason: string }
  | { type: 'partnerApp.save'; config: Pick<PartnerAppConfig, 'mode' | 'projectId' | 'apiKey' | 'databaseId' | 'partnersCollection' | 'endpointUrl'> & { storageBucket?: string } }
  | { type: 'partnerApp.connected'; at: string }
  | { type: 'partnerApp.sync-result'; records: PartnerAppRecord[]; tickets?: PartnerAppTicket[]; documents?: PartnerAppDocument[]; training?: PartnerTraining[]; at: string; silent?: boolean }
  | { type: 'partnerApp.tickets'; tickets: PartnerAppTicket[]; at: string }
  | { type: 'partnerApp.presence'; presences: PartnerPresence[]; at: string; complete?: boolean }
  | { type: 'partnerApp.ticket-status'; ticketId: string; status: string; message?: string; at: string }
  | { type: 'partnerApp.document-review'; uid: string; documentKey: string; review: PartnerDocumentReview; at: string }
  | { type: 'partnerApp.failed'; message: string }
  | { type: 'partnerApp.link'; recordId: string; partnerId: string }
  | { type: 'partnerApp.unlink'; partnerId: string }
  | { type: 'partnerApp.review'; recordId: string; decision: 'Approved' | 'Rejected'; note: string }
  | { type: 'partnerApp.write-result'; targetType: 'Application' | 'Partner' | 'Delivery' | 'Batch'; targetId: string; recordId: string; ok: boolean; message: string; at: string; applicationStatus: string | null; accountStatus: string | null }
  | { type: 'notification.read'; notificationId: string }
  | { type: 'notification.read-all' }
  | { type: 'history.prune'; before: string; at: string }
  | { type: 'settings.save'; settings: OperationsState['settings'] }
  | { type: 'admin.create'; name: string; email: string; title: string; role: AdminRole; sections: AdminSection[]; permissions: Permission[] }
  | { type: 'admin.update'; adminId: string; name: string; title: string; role: AdminRole; sections: AdminSection[]; permissions: Permission[] }
  | { type: 'admin.set-active'; adminId: string; active: boolean; reason: string }
  | { type: 'user.identify'; id: string; name: string; email: string }
  | { type: 'state.hydrate'; state: OperationsState }
  | { type: 'demo.reset' }

const permissionByAction: Partial<Record<OperationAction['type'], Permission>> = {
  'delivery.create': 'delivery-management',
  'delivery.update': 'delivery-management',
  'delivery.assign': 'assignment',
  'delivery.generate-buyer-code': 'delivery-management',
  'delivery.unassign': 'assignment',
  'delivery.advance': 'assignment',
  'delivery.delay': 'delivery-management',
  'delivery.clear-delay': 'delivery-management',
  'delivery.cancel': 'delivery-management',
  'offer.create': 'assignment',
  'offer.send': 'assignment',
  'offer.accept': 'assignment',
  'offer.reject': 'assignment',
  'offer.expire': 'assignment',
  'partner.create': 'partner-management',
  'partner.details': 'partner-management',
  'partner.restrict': 'partner-management',
  'partner.restore': 'partner-management',
  'partner.availability': 'partner-management',
  'partner.capacity': 'partner-management',
  'document.update': 'document-review',
  'application.approve': 'application-review',
  'application.reject': 'application-review',
  'partnerApp.save': 'settings',
  // Sync status is a background read and must update for every account that
  // can open Partners. Linking is part of partner management.
  'partnerApp.connected': 'read',
  'partnerApp.sync-result': 'read',
  'partnerApp.tickets': 'read',
  'partnerApp.presence': 'read',
  'partnerApp.failed': 'read',
  'partnerApp.link': 'partner-management',
  'partnerApp.unlink': 'partner-management',
  'partnerApp.review': 'application-review',
  'partnerApp.write-result': 'read',
  'partnerApp.ticket-status': 'partner-management',
  'partnerApp.document-review': 'document-review',
  'delivery.sync-live-orders': 'read',
  'batch.create': 'delivery-management',
  'batch.assign': 'assignment',
  'batch.reassign': 'assignment',
  'batch.remove-order': 'delivery-management',
  'batch.cancel': 'delivery-management',
  'notification.read': 'read',
  'notification.read-all': 'read',
  'history.prune': 'admin',
  'settings.save': 'settings',
  'admin.create': 'admin',
  'admin.update': 'admin',
  'admin.set-active': 'admin',
  // Local demo data does not touch production records. The Settings screen
  // still hides the reset control from read-only accounts.
}

function uid(prefix: string) {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10)
  return `${prefix}-${random.toUpperCase()}`
}

function requireValue(value: string, label: string) {
  if (!value.trim()) throw new Error(`${label} is required.`)
}

function validateDeliveryPayment(
  paymentMode: Delivery['paymentMode'],
  orderValue: number | null | undefined,
  collectAmount: number | null | undefined,
) {
  if (orderValue != null && (!Number.isFinite(orderValue) || orderValue < 0)) {
    throw new Error('Order value must be a positive amount.')
  }
  if (collectAmount != null && (!Number.isFinite(collectAmount) || collectAmount < 0)) {
    throw new Error('Collect amount must be a positive amount.')
  }
  if (paymentMode === 'UPI' && (orderValue == null || orderValue <= 0)) {
    throw new Error('UPI payment requires an order value so the partner QR can collect it.')
  }
  if (paymentMode === 'Cash on delivery' && collectAmount == null && orderValue == null) {
    throw new Error('Cash on delivery requires the amount the partner must collect.')
  }
  if (collectAmount != null && orderValue != null && collectAmount > orderValue) {
    throw new Error('The cash amount to collect cannot be more than the order value.')
  }
}

function findDelivery(data: OperationsState, id: string) {
  const delivery = data.deliveries.find((item) => item.id === id)
  if (!delivery) throw new Error(`Delivery ${id} could not be found.`)
  return delivery
}

function findPartner(data: OperationsState, id: string) {
  const partner = data.partners.find((item) => item.id === id)
  if (!partner) throw new Error(`Partner ${id} could not be found.`)
  return partner
}

function findOffer(data: OperationsState, id: string) {
  const offer = data.offers.find((item) => item.id === id)
  if (!offer) throw new Error(`Offer ${id} could not be found.`)
  return offer
}

function findDocument(data: OperationsState, id: string) {
  const document = data.documents.find((item) => item.id === id)
  if (!document) throw new Error(`Document ${id} could not be found.`)
  return document
}

function findApplication(data: OperationsState, id: string) {
  const application = data.applications.find((item) => item.id === id)
  if (!application) throw new Error(`Application ${id} could not be found.`)
  return application
}

function findAdmin(data: OperationsState, id: string) {
  const admin = data.admins.find((item) => item.id === id)
  if (!admin) throw new Error(`Administrator ${id} could not be found.`)
  return admin
}

function activeMainAdmins(data: OperationsState) {
  return data.admins.filter((account) => account.active && account.role === 'Main Administrator')
}

function adminAccessSummary(account: Pick<AdminAccount, 'role' | 'sections' | 'permissions'>) {
  if (account.role === 'Main Administrator') return 'Main Administrator · full access'
  const sections = account.sections.length ? account.sections.join(', ') : 'no sections'
  const permissions = account.permissions.filter((permission) => permission !== 'read').join(', ') || 'view only'
  return `Restricted Administrator · ${sections} · ${permissions}`
}

function normalizeLinkName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ')
}

/**
 * Seed and real records often share a display name. Linking by an exact,
 * unique normalized name gives the Administrator a useful starting point
 * without guessing when two people have the same name.
 */
function phoneDigits(value: string | null | undefined) {
  return (value ?? '').replace(/\D/g, '')
}

function fullPhoneKey(value: string | null | undefined) {
  const digits = phoneDigits(value)
  return digits.length >= 10 ? digits.slice(-10) : ''
}

function livePresenceForPartner(data: OperationsState, partner: Partner) {
  if (!partner.partnerAppUid) return null
  const record = data.partnerAppRecords.find((item) => item.id === partner.partnerAppUid)
  return record ? livePresenceState(record) : null
}

function syncLinkedPartnerAvailability(data: OperationsState) {
  for (const partner of data.partners) {
    if (!partner.partnerAppUid || partner.availability === 'Restricted' || partner.availability === 'Suspended') continue
    const record = data.partnerAppRecords.find((item) => item.id === partner.partnerAppUid)
    const activeAssignment = getActiveAssignment(data, partner.id)
    // A real assignment is authoritative and keeps the partner busy. When no
    // assignment is active, a stale local On Delivery value must be replaced
    // by the live presence heartbeat instead of blocking every new delivery.
    if (activeAssignment) {
      partner.availability = 'On Delivery'
      continue
    }
    if (!record) {
      // A linked partner with no live record is not present in delivery_app.
      // Do not keep the last known Available/On Delivery value indefinitely.
      partner.availability = 'Offline'
      continue
    }
    const approved = isLivePartnerApproved(record)
      || data.applications.some((application) => application.partnerAppUid === record.id && application.status === 'Approved')
    if (!approved || record.status?.toLowerCase() === 'paused') {
      partner.availability = 'Offline'
      continue
    }
    const presence = livePresenceState(record)
    const liveAvailability = String(record.fields.availability ?? '').trim().toLowerCase()
    const busy = liveAvailability === 'on delivery' || liveAvailability === 'busy'
    partner.availability = presence === 'online' ? (busy ? 'On Delivery' : 'Available') : 'Offline'
  }
}

function syncLinkedPartnerProfile(data: OperationsState) {
  for (const partner of data.partners) {
    if (!partner.partnerAppUid) continue
    const record = data.partnerAppRecords.find((item) => item.id === partner.partnerAppUid)
    if (!record) continue
    // Fill only values the live record can supply and the admin record is
    // missing. Never overwrite a service area or registration edit made here.
    if (!partner.serviceAreas.length) {
      const liveAreas = liveServiceAreas(record)
      if (liveAreas.length) partner.serviceAreas = liveAreas
    }
    if (partner.maskedRegistration === 'Not provided') {
      const registration = String(
        record.fields.vehicleRegistrationNumber
        ?? record.fields['vehicle.registrationNumber']
        ?? record.fields.registrationNumber
        ?? '',
      ).replace(/\D/g, '')
      if (registration.length >= 4) partner.maskedRegistration = `WB-••-${registration.slice(-4)}`
    }
    if (record.upiId?.trim()) partner.upiId = record.upiId.trim()
  }
}

function autoLinkPartnerAppRecords(data: OperationsState) {
  const recordsByName = new Map<string, PartnerAppRecord[]>()
  const recordsByPhone = new Map<string, PartnerAppRecord[]>()
  for (const record of data.partnerAppRecords) {
    const nameKey = normalizeLinkName(record.name)
    if (nameKey) recordsByName.set(nameKey, [...(recordsByName.get(nameKey) ?? []), record])
    const phoneKey = fullPhoneKey(record.phone)
    if (phoneKey) recordsByPhone.set(phoneKey, [...(recordsByPhone.get(phoneKey) ?? []), record])
  }

  for (const partner of data.partners) {
    if (partner.partnerAppUid) continue
    const candidates = recordsByName.get(normalizeLinkName(partner.name)) ?? []
    if (candidates.length === 1) partner.partnerAppUid = candidates[0].id
  }

  // Demo partner numbers link the local sample record to the live partner app
  // document so an admin decision can be demonstrated end to end.
  for (const partner of data.partners) {
    if (partner.partnerAppUid || !partner.demoPhone) continue
    const candidates = recordsByPhone.get(fullPhoneKey(partner.demoPhone)) ?? []
    if (candidates.length === 1) partner.partnerAppUid = candidates[0].id
  }

  for (const application of data.applications) {
    if (application.partnerAppUid) continue
    if (application.partnerId) {
      const partner = data.partners.find((item) => item.id === application.partnerId)
      if (partner?.partnerAppUid) {
        application.partnerAppUid = partner.partnerAppUid
        continue
      }
    }
    const candidates = recordsByName.get(normalizeLinkName(application.applicantName)) ?? []
    if (candidates.length === 1) application.partnerAppUid = candidates[0].id
  }
}

/**
 * Creates local directory records for already-approved delivery_app accounts.
 * Without this, a fresh console has live partner records but an empty All
 * Partners directory and no assignable rider records.
 */
function importApprovedPartnerAppRecords(data: OperationsState, at: string) {
  let changed = 0
  for (const record of data.partnerAppRecords) {
    const approved = isLivePartnerApproved(record)
    if (!approved) continue
    if (data.partners.some((partner) => partner.partnerAppUid === record.id)) continue

    const nameKey = normalizeLinkName(record.name)
    const unlinkedMatches = nameKey
      ? data.partners.filter((partner) => !partner.partnerAppUid && normalizeLinkName(partner.name) === nameKey)
      : []
    if (unlinkedMatches.length === 1) {
      unlinkedMatches[0].partnerAppUid = record.id
      changed += 1
      continue
    }

    const partnerId = nextPartnerId(data)
    const registration = String(
      record.fields.vehicleRegistrationNumber
      ?? record.fields['vehicle.registrationNumber']
      ?? record.fields.registrationNumber
      ?? '',
    ).replace(/\D/g, '')
    const online = livePresenceState(record) === 'online'
    const partner: Partner = {
      id: partnerId,
      name: record.name,
      maskedPhone: maskPhoneNumber(record.phone),
      demoPhone: null,
      maskedEmail: maskEmailAddress(record.email),
      registeredAt: record.updatedAt ?? at,
      vehicle: adminVehicleFor(record.vehicle),
      maskedRegistration: registration.length >= 4 ? `WB-••-${registration.slice(-4)}` : 'Not provided',
      serviceAreas: liveServiceAreas(record),
      availability: online ? 'Available' : 'Offline',
      restrictedReason: null,
      suspendedReason: null,
      suspendedUntil: null,
      suspensionDays: null,
      needsOperationalReview: false,
      partnerAppUid: record.id,
      upiId: record.upiId?.trim() || null,
      source: 'delivery_app',
    }
    data.partners.unshift(partner)
    partnerHistory(data, partnerId, 'Imported from delivery_app', `Approved delivery_app account ${record.id} added to the admin partner directory.`, null, at)
    audit(data, 'Partner created', 'Partner', partnerId, 'Not in the directory', `${partnerId} · ${partner.name} · delivery_app`, 'Imported from an approved delivery_app account.', at)
    changed += 1
  }
  return changed
}

const LIVE_MILESTONE_BY_STATUS: Record<string, DeliveryMilestoneName> = {
  accepted: 'Accepted',
  pickup_arrived: 'Pickup Arrived',
  picked_up: 'Picked Up',
  in_transit: 'In Transit',
  drop_arrived: 'Drop Arrived',
  delivered: 'Delivered',
}

function liveMilestones(order: LiveOrderSnapshot): Delivery['milestones'] {
  return DELIVERY_MILESTONES.map((name) => {
    const event = [...order.events]
      .filter((item) => LIVE_MILESTONE_BY_STATUS[item.status] === name)
      .sort((left, right) => right.at.localeCompare(left.at))[0]
    return {
      name,
      completedAt: event?.at ?? null,
      completedBy: event ? 'Partner app' : null,
    }
  })
}

function localStatusFromLive(order: LiveOrderSnapshot): DeliveryStatus {
  if (order.nativeStatus === 'delivered') return 'Completed'
  if (order.nativeStatus === 'cancelled') return 'Cancelled'
  if (['picked_up', 'in_transit', 'drop_arrived'].includes(order.nativeStatus)) return 'In Transit'
  if (['accepted', 'pickup_arrived'].includes(order.nativeStatus)) return 'Assigned'
  return order.partnerUid ? 'Assigned' : 'Unassigned'
}

/**
 * Reconciles every live order into the shared local queue. New delivery_app
 * orders become visible in Deliveries/Overview, and acceptance, rejection and
 * in-progress milestones stay in step instead of waiting for completion.
 */
function syncLiveOrders(data: OperationsState, orders: LiveOrderSnapshot[], at: string): number {
  let changed = importApprovedPartnerAppRecords(data, at)
  for (const order of orders) {
    const livePartner = order.partnerUid
      ? data.partners.find((partner) => partner.partnerAppUid === order.partnerUid)
      : undefined
    let delivery = data.deliveries.find((item) => item.id === order.id)
    // A local assignment, removal, or cancellation that has not reached
    // delivery_app yet is authoritative until its write succeeds. A stale poll
    // must not restore the previous offer or hide the Retry publish failure.
    if (delivery && (delivery.publicationStatus === 'Pending' || delivery.publicationStatus === 'Failed')) {
      continue
    }
    let previousLiveStatus: string | null | undefined = null
    let previousStatus: DeliveryStatus | null = delivery?.status ?? null
    const isNew = !delivery
    const requestedAt = order.requestedAt ?? order.acceptedAt ?? at
    const milestones = liveMilestones(order)
    // A withdrawn offer is written as a cancelled document with no partner.
    // That must not cancel the delivery itself: it is waiting for reassignment.
    const withdrawn = order.withdrawn
      && delivery?.status !== 'Completed'
      && delivery?.status !== 'Cancelled'
    const partnerCancelled = order.nativeStatus === 'cancelled'
      && !withdrawn
      && order.events.some((event) => event.status === 'cancelled')
    const nextStatus: DeliveryStatus = withdrawn ? 'Unassigned' : localStatusFromLive(order)
    let localChanged = false

    if (!delivery) {
      delivery = {
        id: order.id,
        pickup: order.pickup.name || 'Pickup',
        drop: order.destination.name || 'Drop',
        pickupAddress: order.pickup.address || order.pickup.name,
        dropAddress: order.destination.address || order.destination.name,
        pickupLocation: { latitude: order.pickup.latitude, longitude: order.pickup.longitude },
        dropLocation: { latitude: order.destination.latitude, longitude: order.destination.longitude },
        packageSize: 'Small',
        estimatedWeightKg: 0,
        vehicleRequirement: 'Any',
        scheduledStart: requestedAt,
        scheduledEnd: new Date(new Date(requestedAt).getTime() + Math.max(8, order.etaMinutes) * 60_000).toISOString(),
        specialInstructions: order.note || 'No special instructions',
        createdAt: requestedAt,
        status: nextStatus,
        statusBeforeDelay: null,
        delayReason: null,
        assignmentId: null,
        offerExpiresAt: order.expiresAt,
        buyerOtp: order.buyerOtp,
        buyerOtpSource: order.buyerOtp ? 'buyer' : null,
        milestones,
        category: order.category,
        itemCount: order.itemCount,
        paymentMode: order.paymentMode,
        customerUid: order.customerUid?.trim() || undefined,
        partnerEarnings: order.earnings,
        batchId: order.batchId ?? null,
        batchSize: order.batchSize ?? null,
        batchSequence: order.batchSequence ?? null,
        pickupPincode: order.pickupPincode ?? null,
        dropPincode: order.dropPincode ?? null,
        liveStatus: order.rejected ? 'rejected' : order.nativeStatus,
        publicationStatus: 'Published',
        publishError: null,
      }
      data.deliveries.unshift(delivery)
      localChanged = true
      if (!['delivered', 'cancelled'].includes(order.nativeStatus)) {
        audit(data, 'Delivery created', 'Delivery', delivery.id, 'Not in the console', `${order.displayId} · delivery_app`, 'Imported from delivery_app.', at)
      }
      if (!order.rejected && ['assigned', 'accepted'].includes(order.nativeStatus)
        && new Date(requestedAt).getTime() > Date.now() - 15 * 60_000) {
        notify(data, 'Delivery Assigned', 'New live delivery order', `${order.displayId} · ${delivery.pickup} → ${delivery.drop}${livePartner ? ` · ${livePartner.name}` : ''}.`, `/admin/deliveries/${delivery.id}`, delivery.id, at)
      }
    } else {
      previousStatus = delivery.status
      previousLiveStatus = delivery.liveStatus
      const shouldKeepDelay = delivery.status === 'Delayed'
        && (order.withdrawn || !['delivered', 'cancelled'].includes(order.nativeStatus))
      const rejectionAfterAcceptance = order.rejected && order.nativeStatus !== 'assigned'
      delivery.liveStatus = rejectionAfterAcceptance ? order.nativeStatus : order.rejected ? 'rejected' : order.nativeStatus
      delivery.publicationStatus = 'Published'
      delivery.publishError = null
      if ((delivery.offerExpiresAt ?? null) !== (order.expiresAt ?? null)) {
        delivery.offerExpiresAt = order.expiresAt ?? null
        localChanged = true
      }
      if (order.buyerOtp && delivery.buyerOtpSource !== 'admin' && delivery.buyerOtp !== order.buyerOtp) {
        delivery.buyerOtp = order.buyerOtp
        delivery.buyerOtpSource = 'buyer'
        localChanged = true
      }
      if (delivery.batchId) {
        const batchId = delivery.batchId
        const batch = data.batches.find((item) => item.id === batchId)
        if (batch) {
          if (['accepted', 'pickup_arrived'].includes(order.nativeStatus) && !batch.acceptedAt) {
            batch.acceptedAt = order.acceptedAt ?? at
            batch.updatedAt = at
          }
          refreshBatchStatus(data, batch, at)
        }
      }
      if (order.nativeStatus !== 'cancelled' && delivery.cancelledByPartner) {
        delivery.cancelledByPartner = false
        delivery.cancellationReason = null
        localChanged = true
      }
      if (!shouldKeepDelay && delivery.status !== nextStatus) {
        delivery.status = nextStatus
        localChanged = true
        if (!isNew && !delivery.batchId) {
          audit(data, 'Delivery status changed', 'Delivery', delivery.id, previousStatus, nextStatus, 'Reconciled from delivery_app status.', at)
        }
      }
      if (JSON.stringify(delivery.milestones) !== JSON.stringify(milestones)) {
        delivery.milestones = milestones
        localChanged = true
      }
      if (order.pickup.name && delivery.pickup !== order.pickup.name) {
        delivery.pickup = order.pickup.name
        localChanged = true
      }
      if (order.destination.name && delivery.drop !== order.destination.name) {
        delivery.drop = order.destination.name
        localChanged = true
      }
      if (order.pickup.address && delivery.pickupAddress !== order.pickup.address) {
        delivery.pickupAddress = order.pickup.address
        localChanged = true
      }
      if (order.destination.address && delivery.dropAddress !== order.destination.address) {
        delivery.dropAddress = order.destination.address
        localChanged = true
      }
      delivery.pickupLocation = { latitude: order.pickup.latitude, longitude: order.pickup.longitude }
      delivery.dropLocation = { latitude: order.destination.latitude, longitude: order.destination.longitude }
      if (order.category && delivery.category !== order.category) {
        delivery.category = order.category
        localChanged = true
      }
      if (order.itemCount && delivery.itemCount !== order.itemCount) {
        delivery.itemCount = order.itemCount
        localChanged = true
      }
      if (order.paymentMode && delivery.paymentMode !== order.paymentMode) {
        delivery.paymentMode = order.paymentMode
        localChanged = true
      }
      const liveCustomerUid = order.customerUid?.trim()
      if (liveCustomerUid && delivery.customerUid !== liveCustomerUid) {
        delivery.customerUid = liveCustomerUid
        localChanged = true
      }
      if (order.earnings && delivery.partnerEarnings !== order.earnings) {
        delivery.partnerEarnings = order.earnings
        localChanged = true
      }
      if (order.batchId !== undefined && delivery.batchId !== order.batchId) {
        delivery.batchId = order.batchId
        localChanged = true
      }
      if (order.batchSize !== undefined && delivery.batchSize !== order.batchSize) {
        delivery.batchSize = order.batchSize
        localChanged = true
      }
      if (order.batchSequence !== undefined && delivery.batchSequence !== order.batchSequence) {
        delivery.batchSequence = order.batchSequence
        localChanged = true
      }
      if (order.pickupPincode !== undefined && delivery.pickupPincode !== order.pickupPincode) {
        delivery.pickupPincode = order.pickupPincode
        localChanged = true
      }
      if (order.dropPincode !== undefined && delivery.dropPincode !== order.dropPincode) {
        delivery.dropPincode = order.dropPincode
        localChanged = true
      }
    }

    const activeAssignment = delivery.assignmentId
      ? data.assignments.find((item) => item.id === delivery.assignmentId && item.status === 'Active')
      : undefined

    if (order.rejected && order.nativeStatus === 'assigned') {
      if (activeAssignment) {
        releaseAssignment(data, activeAssignment.id, 'Declined by the partner in delivery_app', at)
        delivery.assignmentId = null
        localChanged = true
      }
      if (delivery.status !== 'Unassigned') {
        delivery.status = 'Unassigned'
        localChanged = true
      }
      if (!delivery.batchId && previousLiveStatus !== 'rejected') {
        audit(data, 'Delivery status changed', 'Delivery', delivery.id, previousStatus ?? 'Assigned', 'Unassigned', 'Declined by the partner in delivery_app.', at)
        notify(data, 'Partner Rejected Offer', 'Partner declined the delivery', `${order.displayId} was declined${livePartner ? ` by ${livePartner.name}` : ''}. Reassign the order.`, `/admin/deliveries/${delivery.id}`, delivery.id, at)
      }
      advanceBatchAfterOrder(data, delivery, 'Unassigned', at)
    } else if (order.rejected) {
      // The partner app must not reject an offer after acceptance. Keep the
      // assignment and surface the invalid transition instead of silently
      // releasing an accepted delivery. Firestore rules/backend enforcement is
      // still required to prevent the write itself.
      if (previousLiveStatus !== 'rejected') {
        audit(data, 'Partner rejection ignored', 'Delivery', delivery.id, order.nativeStatus, 'Assignment preserved', 'Partner attempted to reject after acceptance. The assignment was not released.', at)
      }
    } else if (order.nativeStatus === 'delivered') {
      if (activeAssignment) {
        releaseAssignment(data, activeAssignment.id, 'Delivery completed by the partner app', at, 'Completed')
        localChanged = true
      }
      if (delivery.status !== 'Completed') {
        delivery.status = 'Completed'
        localChanged = true
      }
      if (delivery.milestones.some((milestone) => !milestone.completedAt)) {
        delivery.milestones = milestones.every((milestone) => milestone.completedAt) ? milestones : delivery.milestones.map((milestone) => ({ ...milestone, completedAt: milestone.completedAt ?? order.completedAt ?? at, completedBy: milestone.completedBy ?? 'Partner app' }))
        localChanged = true
      }
      if (!delivery.batchId) notify(data, 'Delivery Completed', 'Delivery completed by the partner', `${delivery.id} was completed in the partner app.`, `/admin/deliveries/${delivery.id}`, delivery.id, at)
      advanceBatchAfterOrder(data, delivery, 'Completed', at)
    } else if (withdrawn) {
      // The document is a withdrawal tombstone, not a customer cancellation.
      // Keep the delivery assignable and clear any assignment a stale poll
      // recreated before the withdrawal write landed.
      if (activeAssignment) {
        releaseAssignment(data, activeAssignment.id, 'Offer withdrawn by the administrator', at)
        delivery.assignmentId = null
        localChanged = true
      }
      if (delivery.status !== 'Delayed' && delivery.status !== nextStatus) {
        delivery.status = nextStatus
        localChanged = true
      }
      advanceBatchAfterOrder(data, delivery, 'Unassigned', at)
    } else if (order.nativeStatus === 'cancelled') {
      if (activeAssignment) {
        releaseAssignment(data, activeAssignment.id, `Cancelled in delivery_app${order.cancellationReason ? `: ${order.cancellationReason}` : ''}`, at)
        localChanged = true
      }
      delivery.assignmentId = null
      delivery.statusBeforeDelay = null
      delivery.delayReason = null
      delivery.cancelledByPartner = partnerCancelled
      delivery.cancellationReason = order.cancellationReason?.trim() || (partnerCancelled ? 'Cancelled by the partner in delivery_app' : null)
      if (delivery.status !== 'Cancelled') {
        delivery.status = 'Cancelled'
        localChanged = true
      }
      if (partnerCancelled && previousLiveStatus !== 'cancelled' && !delivery.batchId) {
        notify(data, 'Unassigned Delivery', 'Partner cancelled delivery', `${order.displayId} was cancelled${livePartner ? ` by ${livePartner.name}` : ''}${order.cancellationReason ? `: ${order.cancellationReason}` : '.'} Reassign the delivery.`, `/admin/deliveries/${delivery.id}/assign`, delivery.id, at)
        audit(data, 'Delivery status changed', 'Delivery', delivery.id, previousStatus ?? 'Assigned', 'Cancelled · reassignable', order.cancellationReason || 'The partner cancelled the delivery in delivery_app.', at)
      }
      advanceBatchAfterOrder(data, delivery, 'Cancelled', at)
    } else if (livePartner) {
      if (!activeAssignment) {
        const assignment: Assignment = {
          id: uid('ASN'),
          deliveryId: delivery.id,
          partnerId: livePartner.id,
          assignedAt: order.acceptedAt ?? requestedAt,
          assignedBy: 'delivery_app',
          status: 'Active',
          releasedAt: null,
          releaseReason: null,
          attempt: data.assignments.filter((item) => item.deliveryId === delivery.id).length + 1,
          dropOtp: order.dropOtp,
        }
        data.assignments.unshift(assignment)
        delivery.assignmentId = assignment.id
        localChanged = true
      } else if (activeAssignment.partnerId !== livePartner.id) {
        releaseAssignment(data, activeAssignment.id, 'Partner changed in delivery_app', at)
        const assignment: Assignment = {
          id: uid('ASN'),
          deliveryId: delivery.id,
          partnerId: livePartner.id,
          assignedAt: order.acceptedAt ?? at,
          assignedBy: 'delivery_app',
          status: 'Active',
          releasedAt: null,
          releaseReason: null,
          attempt: data.assignments.filter((item) => item.deliveryId === delivery.id).length + 1,
          dropOtp: order.dropOtp,
        }
        data.assignments.unshift(assignment)
        delivery.assignmentId = assignment.id
        localChanged = true
      }
      if (livePartner.availability !== 'Suspended' && livePartner.availability !== 'Restricted' && livePartner.availability !== 'On Delivery') {
        livePartner.availability = 'On Delivery'
        localChanged = true
      }
    }

    if (localChanged) changed += 1
  }
  if (changed) syncLinkedPartnerAvailability(data)
  return changed
}

function nextApplicationId(data: OperationsState) {
  const numbers = data.applications.map((item) => Number(item.id.replace(/\D/g, ''))).filter(Number.isFinite)
  return `APP-${Math.max(2_040, ...numbers) + 1}`
}

function maskPhoneNumber(phone: string | null) {
  const digits = (phone ?? '').replace(/\D/g, '')
  return digits.length >= 4 ? `+91 ••••• ${digits.slice(-4)}` : 'Not provided'
}

function maskEmailAddress(email: string | null) {
  const value = (email ?? '').trim()
  const [local, domain] = value.split('@')
  return local && domain ? `${local.slice(0, 4)}••@${domain}` : 'Not provided'
}

function adminVehicleFor(value: string | null): Partner['vehicle'] {
  const normalized = (value ?? '').toLowerCase()
  if (normalized.includes('van')) return 'Van'
  if (normalized.includes('scooter')) return 'Scooter'
  if (normalized.includes('bicycle') || normalized.includes('cycle')) return 'Bicycle'
  if (normalized.includes('foot') || normalized.includes('walk')) return 'On foot'
  return 'Bike'
}

function appVehicleType(vehicle: Partner['vehicle']) {
  return vehicle === 'On foot' ? 'foot' : vehicle.toLowerCase()
}

function normalizeProvenance(provenance: DeliveryProvenance | null | undefined, operator: string, at: string): DeliveryProvenance | null {
  if (!provenance) return null
  const sellerName = provenance.seller?.name.trim().replace(/\s+/g, ' ') ?? ''
  const sellerPhone = provenance.seller?.phone.replace(/\D/g, '') ?? ''
  const displayId = provenance.externalReference?.displayId.trim() ?? ''
  const evidenceRef = provenance.verification?.evidenceRef.trim() ?? ''
  if (!sellerName && !sellerPhone && !displayId && !evidenceRef) return null
  return {
    orderData: 'operator_entered',
    seller: sellerName || sellerPhone ? { name: sellerName, phone: sellerPhone } : null,
    externalReference: displayId ? { trust: 'untrusted', system: 'manual', displayId } : null,
    verification: provenance.verification && evidenceRef
      ? {
        method: provenance.verification.method,
        evidenceRef,
        verifiedBy: provenance.verification.verifiedBy || operator,
        verifiedAt: provenance.verification.verifiedAt || at,
      }
      : null,
  }
}

/**
 * A delivery_app account can submit onboarding before the Administrator has a
 * local application record. Building one from the synced record lets the
 * Administrator approve or reject it and keeps both apps in step.
 */
function applicationFromPartnerRecord(data: OperationsState, record: PartnerAppRecord): PartnerApplication {
  if (!record.name.trim() || record.name === record.id) {
    throw new Error('This delivery_app account has not completed onboarding, so there is no application to review.')
  }
  const serviceAreas = liveServiceAreas(record)
  return {
    id: nextApplicationId(data),
    applicantName: record.name,
    businessName: `${record.name} · delivery_app`,
    maskedPhone: maskPhoneNumber(record.phone),
    maskedEmail: maskEmailAddress(record.email),
    vehicle: adminVehicleFor(record.vehicle),
    serviceAreas: serviceAreas.length ? serviceAreas : ['Kolkata'],
    submittedAt: record.updatedAt ?? record.syncedAt,
    // Document files remain in delivery_app; do not claim every required file
    // is attached when the admin sync has not imported document metadata.
    documents: [],
    status: 'Submitted',
    reviewedBy: null,
    reviewedAt: null,
    decisionReason: null,
    partnerId: null,
    partnerAppUid: record.id,
    demoRecord: false,
  }
}

function approveApplication(data: OperationsState, application: PartnerApplication, note: string, at: string, existingPartnerId: string | null = null) {
  if (application.status !== 'Submitted') throw new Error(`${application.id} has already been decided and cannot be reviewed again.`)
  let partner: Partner
  let partnerId: string
  if (existingPartnerId) {
    // A manually linked directory record already represents this person. Keep
    // it instead of adding a duplicate partner on approval.
    partner = findPartner(data, existingPartnerId)
    partnerId = partner.id
    partner.partnerAppUid = application.partnerAppUid
  } else {
    partnerId = nextPartnerId(data)
    partner = {
      id: partnerId,
      name: application.applicantName,
      maskedPhone: application.maskedPhone,
      demoPhone: null,
      maskedEmail: application.maskedEmail,
      registeredAt: at,
      vehicle: application.vehicle,
      maskedRegistration: `WB-••-${String(2300 + data.partners.length).slice(-4)}`,
      serviceAreas: [...application.serviceAreas],
      availability: 'Offline',
      restrictedReason: null,
      suspendedReason: null,
      suspendedUntil: null,
      suspensionDays: null,
      needsOperationalReview: false,
      partnerAppUid: application.partnerAppUid,
      upiId: null,
    }
    data.partners.unshift(partner)
  }
  // Live delivery_app applications keep their document source of truth in
  // Firebase. Do not manufacture local document rows for them; incomplete
  // documents must not block assignment after admin approval.
  if (!application.partnerAppUid) {
    const submittedTypes = new Set(application.documents)
    if (!data.documents.some((document) => document.partnerId === partnerId)) {
      data.settings.requiredDocuments.forEach((type, index) => {
        const submitted = submittedTypes.has(type)
        data.documents.push({
          id: `DOC-${partnerId.slice(-4)}-${index + 1}`,
          partnerId,
          type,
          submittedAt: submitted ? application.submittedAt : null,
          status: submitted ? 'Submitted' : 'Missing',
          expiresAt: null,
          reviewer: null,
          rejectionReason: null,
          history: submitted ? [{ status: 'Submitted', changedAt: at, reviewer: data.user.name, reason: 'Created from an approved onboarding application.' }] : [],
          demoRecord: true,
        })
      })
    }
  }
  const previous = application.status
  application.status = 'Approved'
  application.reviewedBy = data.user.name
  application.reviewedAt = at
  application.decisionReason = note.trim() || null
  application.partnerId = partnerId
  partnerHistory(data, partnerId, 'Application approved', `Onboarding application ${application.id} approved. ${partner.name} is available for delivery operations.`, null, at)
  audit(data, 'Application approved', 'Application', application.id, previous, `Approved · ${partnerId}`, note || 'Approved by Administrator.', at)
  notify(data, 'Partner Application Approved', 'Onboarding application approved', `${application.applicantName} · ${application.businessName} was approved and added as ${partnerId}.`, `/admin/partners/${partnerId}`, application.id, at)

  return { partnerId, message: `${application.id} approved. ${partner.name} added as ${partnerId} and can receive delivery assignments.` }
}

function rejectApplication(data: OperationsState, application: PartnerApplication, reason: string, at: string) {
  requireValue(reason, 'Rejection reason')
  if (application.status !== 'Submitted') throw new Error(`${application.id} has already been decided and cannot be reviewed again.`)
  const previous = application.status
  application.status = 'Rejected'
  application.reviewedBy = data.user.name
  application.reviewedAt = at
  application.decisionReason = reason.trim()
  audit(data, 'Application rejected', 'Application', application.id, previous, 'Rejected', reason, at)
  notify(data, 'Partner Application Rejected', 'Onboarding application rejected', `${application.applicantName} · ${application.businessName}: ${reason.trim()}`, '/admin/kyc', application.id, at)
  return { message: `${application.id} rejected with a recorded reason.` }
}

function audit(data: OperationsState, eventType: AuditEventType, targetType: AuditLogEntry['targetType'], targetId: string, previousValue: string, newValue: string, reason: string, at: string, partnerDetails?: PartnerDetailsUpdate) {
  data.auditLogs.push({
    id: uid('EVT'), eventType, operator: data.user.name, operatorRole: data.user.role,
    targetType, targetId, previousValue, newValue, timestamp: at, reason: reason.trim() || 'No additional note',
    ...(partnerDetails ? { partnerDetails } : {}),
  })
}

function notify(data: OperationsState, category: NotificationCategory, title: string, message: string, path: string, recordId: string, at: string) {
  if (data.settings.notifications[category] === false) return
  data.notifications.unshift({ id: uid('NTF'), category, title, message, createdAt: at, readAt: null, relatedPath: path, relatedRecordId: recordId })
}

function notifyNewTickets(data: OperationsState, previousTicketIds: Set<string>, at: string) {
  for (const ticket of data.partnerAppTickets) {
    if (previousTicketIds.has(ticket.id)) continue
    const partner = data.partners.find((item) => item.partnerAppUid === ticket.partnerUid)
    const path = `/admin/support?ticket=${encodeURIComponent(ticket.id)}`
    notify(data, 'Partner Support Ticket', `New support ticket: ${ticket.subject}`, `${partner?.name ?? ticket.partnerUid}: ${ticket.message}`, path, ticket.id, at)
  }
}

function partnerHistory(data: OperationsState, partnerId: string, type: string, description: string, relatedDeliveryId: string | null, at: string) {
  data.partnerHistory.unshift({ id: uid('PH'), partnerId, type, description, at, actor: data.user.name, relatedDeliveryId })
}

function updatePartnerAvailability(data: OperationsState, partnerId: string) {
  const partner = findPartner(data, partnerId)
  if (partner.availability === 'Restricted' || partner.availability === 'Suspended') return
  partner.availability = data.assignments.some((assignment) => assignment.partnerId === partnerId && assignment.status === 'Active') ? 'On Delivery' : 'Available'
}

function releaseAssignment(data: OperationsState, assignmentId: string, reason: string, at: string, status: 'Released' | 'Completed' = 'Released') {
  const assignment = data.assignments.find((item) => item.id === assignmentId)
  if (!assignment || assignment.status !== 'Active') return
  assignment.status = status
  assignment.releasedAt = at
  assignment.releaseReason = reason
  updatePartnerAvailability(data, assignment.partnerId)
}

/**
 * Mirrors terminal partner-app lifecycle events onto the local records. The
 * console's assignment records are otherwise frozen: a partner who completes a
 * delivery in their app stayed "On Delivery" here forever and was refused by
 * every future assignment. Returns the number of records changed.
 */
function syncLiveDeliveries(
  data: OperationsState,
  deliveries: Array<{ id: string; status: 'delivered' | 'cancelled'; cancellationReason: string | null; completedAt: string | null }>,
  at: string,
): number {
  let changed = 0

  for (const live of deliveries) {
    const delivery = data.deliveries.find((item) => item.id === live.id)
    if (!delivery) continue
    if (delivery.status === 'Completed' || delivery.status === 'Cancelled') continue

    const assignment = delivery.assignmentId
      ? data.assignments.find((item) => item.id === delivery.assignmentId)
      : undefined

    const previous = delivery.status
    const completedAt = live.completedAt ?? at

    if (live.status === 'delivered') {
      delivery.status = 'Completed'
      delivery.statusBeforeDelay = null
      delivery.delayReason = null
      for (const milestone of delivery.milestones) {
        if (!milestone.completedAt) {
          milestone.completedAt = completedAt
          milestone.completedBy = 'Partner app'
        }
      }
      if (assignment?.status === 'Active') {
        releaseAssignment(data, assignment.id, 'Delivery completed by the partner app', at, 'Completed')
      }
      if (!delivery.batchId) notify(data, 'Delivery Completed', 'Delivery completed by the partner', `${delivery.id} was completed in the partner app.`, `/admin/deliveries/${delivery.id}`, delivery.id, at)
    } else {
      delivery.status = 'Cancelled'
      delivery.statusBeforeDelay = null
      delivery.delayReason = null
      delivery.assignmentId = null
      delivery.cancelledByPartner = false
      delivery.cancellationReason = live.cancellationReason
      if (assignment?.status === 'Active') {
        releaseAssignment(data, assignment.id, `Cancelled in the partner app${live.cancellationReason ? `: ${live.cancellationReason}` : ''}`, at)
      }
    }

    advanceBatchAfterOrder(data, delivery, live.status === 'delivered' ? 'Completed' : 'Cancelled', at)

    if (!delivery.batchId) {
      audit(
        data,
        'Delivery status changed',
        'Delivery',
        delivery.id,
        previous,
        delivery.status,
        `Synced from the partner app live record.${live.cancellationReason ? ` Reason: ${live.cancellationReason}` : ''}`,
        at,
      )
    }
    changed += 1
  }

  return changed
}

function activeOffers(data: OperationsState, deliveryId: string) {
  return data.offers.filter((offer) => offer.deliveryId === deliveryId && ['Created', 'Sent', 'Awaiting Response'].includes(offer.status))
}

function makeOffer(data: OperationsState, deliveryId: string, partnerId: string, at: string, sendNow: boolean) {
  const attempt = data.offers.filter((offer) => offer.deliveryId === deliveryId).length + 1
  const sentStates = sendNow
    ? [{ status: 'Created' as const, at }, { status: 'Sent' as const, at }, { status: 'Awaiting Response' as const, at }]
    : [{ status: 'Created' as const, at }]
  const offer = {
    id: uid('OFR'), deliveryId, partnerId,
    status: sendNow ? 'Awaiting Response' as const : 'Created' as const,
    createdAt: at,
    expiresAt: new Date(new Date(at).getTime() + data.settings.offerTimeoutMinutes * 60_000).toISOString(),
    respondedAt: null,
    attempt,
    note: sendNow ? 'Sent locally; awaiting partner response.' : null,
    stateHistory: sentStates,
  }
  data.offers.unshift(offer)
  return offer
}

function assignPartner(data: OperationsState, deliveryId: string, partnerId: string, at: string, reason = 'Manual assignment', batchManaged = false) {
  const delivery = findDelivery(data, deliveryId)
  const partner = findPartner(data, partnerId)
  if (delivery.batchId && !batchManaged) {
    throw new Error(`This order belongs to batch ${delivery.batchId}. Reassign the batch instead of the individual order.`)
  }
  if (delivery.status === 'Completed') throw new Error('Completed deliveries cannot be reassigned.')
  if (delivery.status === 'Cancelled' && delivery.cancelledByPartner !== true) {
    throw new Error('Cancelled deliveries cannot be assigned.')
  }
  const previous = data.assignments.find((assignment) => assignment.deliveryId === deliveryId && assignment.status === 'Active')
  if (previous?.partnerId === partnerId) throw new Error(`${partner.name} is already assigned to ${delivery.id}.`)
  if (previous && (delivery.status === 'In Transit'
    || (delivery.liveStatus && !['assigned', 'rejected', 'cancelled'].includes(delivery.liveStatus)))) {
    throw new Error('This partner has already accepted or started the delivery. Reassignment is blocked after acceptance.')
  }
  const eligibility = getPartnerEligibility(data, partner, delivery, new Date(at).getTime())
  if (!eligibility.eligible) throw new Error(`${partner.name} is ineligible: ${eligibility.reasons.join('; ')}.`)
  const reassigningCancelled = delivery.cancelledByPartner === true

  if (previous) {
    const previousPartner = findPartner(data, previous.partnerId)
    const previousName = previousPartner.name
    previous.status = 'Released'
    previous.releasedAt = at
    previous.releaseReason = `Reassigned to ${partner.id}`
    partnerHistory(data, previous.partnerId, 'Assignment released', `Released from ${delivery.id} after reassignment to ${partner.name}.`, delivery.id, at)
    updatePartnerAvailability(data, previous.partnerId)
    audit(data, 'Delivery reassigned', 'Delivery', delivery.id, previousPartner.id, partner.id, `Previous partner: ${previousName}. ${reason}`, at)
  } else {
    audit(data, 'Delivery assigned', 'Delivery', delivery.id, 'Unassigned', partner.id, reason, at)
  }

  const assignment = {
    id: uid('ASN'), deliveryId, partnerId, assignedAt: at, assignedBy: data.user.name,
    status: 'Active' as const, releasedAt: null, releaseReason: null,
    attempt: data.assignments.filter((item) => item.deliveryId === deliveryId).length + 1,
    dropOtp: null,
  }
  data.assignments.unshift(assignment)
  delivery.assignmentId = assignment.id
  delivery.offerExpiresAt = new Date(new Date(at).getTime() + data.settings.offerTimeoutMinutes * 60_000).toISOString()
  if (!delivery.buyerOtp) {
    delivery.buyerOtp = createBuyerHandoverCode()
    delivery.buyerOtpSource = 'admin'
  }
  delivery.cancelledByPartner = false
  delivery.cancellationReason = null
  if (reassigningCancelled) {
    delivery.milestones = DELIVERY_MILESTONES.map((name) => ({ name, completedAt: null, completedBy: null }))
  }
  if (delivery.status !== 'Delayed') {
    if (!delivery.milestones[0]?.completedAt) {
      delivery.milestones[0] = { name: DELIVERY_MILESTONES[0], completedAt: at, completedBy: partner.name }
    }
    const inTransitStarted = delivery.milestones[2]?.completedAt || delivery.milestones[3]?.completedAt
    delivery.status = inTransitStarted ? 'In Transit' : 'Assigned'
  }
  partner.availability = 'On Delivery'
  partner.needsOperationalReview = false
  partnerHistory(data, partner.id, 'Assignment received', `${delivery.id} assigned to ${partner.name}.`, delivery.id, at)
  notify(data, 'Delivery Assigned', previous ? 'Delivery reassigned' : 'Partner assigned', `${partner.name} ${previous ? 'reassigned to' : 'assigned to'} ${delivery.id}.`, `/admin/deliveries/${delivery.id}`, delivery.id, at)
  for (const offer of activeOffers(data, deliveryId)) {
    if (offer.status !== 'Accepted') {
      offer.status = 'Cancelled'
      offer.respondedAt = at
      offer.note = 'Offer closed because the delivery was assigned.'
      offer.stateHistory.push({ status: 'Cancelled', at })
    }
  }
  return assignment
}

function findBatch(data: OperationsState, batchId: string) {
  const batch = data.batches.find((item) => item.id === batchId)
  if (!batch) throw new Error('Batch could not be found.')
  return batch
}

function batchOrders(data: OperationsState, batch: DeliveryBatch) {
  return batch.orderIds
    .map((id) => data.deliveries.find((delivery) => delivery.id === id))
    .filter((delivery): delivery is Delivery => Boolean(delivery))
}

function addBatchEvent(
  data: OperationsState,
  batch: DeliveryBatch,
  type: BatchEvent['type'],
  detail: string,
  at: string,
  reason: string | null = null,
) {
  batch.events.push({
    id: uid('BE'),
    type,
    actor: data.user.name,
    actorRole: 'Administrator',
    reason: reason?.trim() || null,
    at,
    detail,
  })
  batch.updatedAt = at
}

function refreshBatchStatus(data: OperationsState, batch: DeliveryBatch, at: string) {
  if (batch.status === 'Completed') return
  const next = batchStatusFor(batch, data.deliveries)
  if (next === batch.status) return
  const previous = batch.status
  batch.status = next
  batch.updatedAt = at
  if (next === 'Completed') {
    batch.completedAt = batch.completedAt ?? at
    batch.offerExpiresAt = null
    addBatchEvent(data, batch, 'Batch completed', `All ${batch.orderIds.length} orders are complete.`, at)
    audit(data, 'Batch completed', 'Batch', batch.id, previous, next, 'All orders in the batch reached a terminal state.', at)
    notify(data, 'Delivery Completed', 'Batch completed', `${batch.id} completed all ${batch.orderIds.length} orders.`, `/admin/batches/${batch.id}`, batch.id, at)
  } else if (next === 'Cancelled') {
    batch.cancelledAt = batch.cancelledAt ?? at
    batch.offerExpiresAt = null
    addBatchEvent(data, batch, 'Progress updated', 'All orders in the batch are cancelled.', at)
    audit(data, 'Batch progress updated', 'Batch', batch.id, previous, next, 'Derived from the individual order statuses.', at)
  } else {
    addBatchEvent(data, batch, 'Progress updated', `Batch status changed from ${previous} to ${next}.`, at)
    audit(data, 'Batch progress updated', 'Batch', batch.id, previous, next, 'Derived from the individual order statuses.', at)
  }
}

function releaseBatchAssignments(data: OperationsState, batch: DeliveryBatch, reason: string, at: string) {
  for (const order of batchOrders(data, batch)) {
    if (order.assignmentId) {
      const assignment = data.assignments.find((item) => item.id === order.assignmentId)
      if (assignment?.status === 'Active') releaseAssignment(data, assignment.id, reason, at)
    }
    order.assignmentId = null
  }
}

/**
 * Publishes the whole group. Every child receives the same partner, batch ID,
 * batch size and a unique 1-based sequence. The provider turns this local state
 * into one atomic Firestore commit.
 */
function assignBatch(
  data: OperationsState,
  batch: DeliveryBatch,
  partner: Partner,
  at: string,
  reason: string,
  reassigning: boolean,
) {
  if (batch.status === 'Completed' || batch.status === 'Cancelled') {
    throw new Error(`This batch is ${batch.status.toLowerCase()} and cannot be assigned.`)
  }
  const orders = batchOrders(data, batch)
  if (orders.length < MIN_BATCH_ORDERS || orders.length > MAX_BATCH_ORDERS) {
    throw new Error(`A batch must contain ${MIN_BATCH_ORDERS} to ${MAX_BATCH_ORDERS} orders.`)
  }
  if (orders.some((order) => order.status === 'Completed'
    || order.status === 'Cancelled'
    || order.status === 'In Transit'
    || (order.liveStatus && !['assigned', 'rejected', 'cancelled'].includes(order.liveStatus)))) {
    throw new Error('Reassignment is blocked after any child has been accepted, started, completed or cancelled.')
  }
  const grouping = getBatchGrouping(orders, batch.routeConfirmed)
  if (!grouping.eligible) throw new Error(`Batch grouping is not valid: ${grouping.reasons.join('; ')}.`)
  const previousPartnerId = batch.partnerId
  // Release an old batch assignment before evaluating the new partner. The
  // reducer works on a cloned state, so a rejected eligibility check leaves the
  // real state untouched.
  if (batch.status === 'Assigned' || previousPartnerId) {
    releaseBatchAssignments(data, batch, `Batch reassigned: ${reason}`, at)
  }
  const eligibility = getPartnerBatchEligibility(data, partner, orders, new Date(at).getTime())
  if (!eligibility.eligible) {
    throw new Error(`${partner.name} cannot take this batch: ${eligibility.reasons.join('; ')}.`)
  }
  batch.partnerId = partner.id
  batch.partnerAppUid = partner.partnerAppUid
  batch.capacity = eligibility.capacity
  batch.status = 'Assigned'
  batch.assignedAt = at
  batch.assignedBy = data.user.name
  batch.acceptedAt = null
  batch.completedAt = null
  batch.cancelledAt = null
  batch.cancellationReason = null
  batch.offerExpiresAt = new Date(new Date(at).getTime() + data.settings.offerTimeoutMinutes * 60_000).toISOString()
  batch.updatedAt = at
  orders.forEach((order, index) => {
    const previousAssignments = data.assignments.filter((item) => item.deliveryId === order.id)
    const assignment: Assignment = {
      id: uid('ASN'),
      deliveryId: order.id,
      partnerId: partner.id,
      assignedAt: at,
      assignedBy: data.user.name,
      status: 'Active',
      releasedAt: null,
      releaseReason: null,
      attempt: previousAssignments.length + 1,
      dropOtp: null,
    }
    data.assignments.unshift(assignment)
    order.assignmentId = assignment.id
    order.offerExpiresAt = batch.offerExpiresAt
    if (!order.buyerOtp) {
      order.buyerOtp = createBuyerHandoverCode()
      order.buyerOtpSource = 'admin'
    }
    order.batchId = batch.id
    order.batchSize = orders.length
    order.batchSequence = index + 1
    order.status = 'Assigned'
    order.statusBeforeDelay = null
    order.delayReason = null
    order.cancelledByPartner = false
    order.cancellationReason = null
    order.liveStatus = 'assigned'
    order.publicationStatus = partner.partnerAppUid ? 'Pending' : 'Not linked'
    order.publishError = null
    if (!order.milestones[0]?.completedAt) {
      order.milestones[0] = { name: 'Accepted', completedAt: at, completedBy: partner.name }
    }
  })
  partner.availability = 'On Delivery'
  partner.needsOperationalReview = false
  partnerHistory(data, partner.id, reassigning ? 'Batch reassigned' : 'Batch assigned', `${batch.id} · ${orders.length} orders assigned to ${partner.name}.`, batch.id, at)
  addBatchEvent(
    data,
    batch,
    reassigning ? 'Partner reassigned' : 'Partner assigned',
    `${partner.name} assigned to ${batch.id} · ${orders.length} orders.`,
    at,
    reason,
  )
  audit(
    data,
    reassigning ? 'Batch reassigned' : 'Batch assigned',
    'Batch',
    batch.id,
    previousPartnerId ?? 'Unassigned',
    partner.id,
    reason,
    at,
  )
  notify(
    data,
    'Delivery Assigned',
    reassigning ? 'Batch reassigned' : 'Batch assigned',
    `${batch.id} · ${orders.length} orders assigned to ${partner.name}. All children are published together.`,
    `/admin/batches/${batch.id}`,
    batch.id,
    at,
  )
}

/**
 * Releases the whole group for reassignment after a rejection, timeout or
 * withdrawal. Child identities, assignments history and batch membership stay
 * intact; only the active workload is removed.
 */
function releaseBatchForReassignment(
  data: OperationsState,
  batch: DeliveryBatch,
  reason: string,
  at: string,
  title: string,
  auditType: 'Batch progress updated' | 'Batch offer expired' | 'Batch offer rejected' = 'Batch progress updated',
) {
  const orders = batchOrders(data, batch)
  if (batch.status === 'Pending assignment' && !batch.partnerId && orders.every((order) => !order.assignmentId)) return
  releaseBatchAssignments(data, batch, reason, at)
  for (const order of orders) {
    if (order.status !== 'Completed' && order.status !== 'Cancelled') {
      order.status = 'Unassigned'
      order.statusBeforeDelay = null
      order.delayReason = null
      order.publicationStatus = 'Failed'
      order.publishError = reason
    }
  }
  batch.status = 'Pending assignment'
  batch.partnerId = null
  batch.partnerAppUid = null
  batch.acceptedAt = null
  batch.offerExpiresAt = null
  batch.updatedAt = at
  addBatchEvent(data, batch, 'Progress updated', reason, at)
  audit(data, auditType, 'Batch', batch.id, 'Assigned', 'Pending assignment', reason, at)
  notify(data, 'Unassigned Delivery', title, `${batch.id} is waiting for reassignment: ${reason}`, `/admin/batches/${batch.id}`, batch.id, at)
}

/** Cancels every non-terminal child in the group and frees the partner. */
function cancelBatchGroup(data: OperationsState, batch: DeliveryBatch, reason: string, at: string) {
  const orders = batchOrders(data, batch)
  if (!orders.some((order) => order.status !== 'Completed' && order.status !== 'Cancelled')) return
  const completed = orders.filter((order) => order.status === 'Completed').length
  for (const order of orders) {
    if (order.status === 'Completed' || order.status === 'Cancelled') continue
    releaseBatchAssignments(data, { ...batch, orderIds: [order.id] }, reason, at)
    order.assignmentId = null
    order.status = 'Cancelled'
    order.statusBeforeDelay = null
    order.cancelledByPartner = false
    order.cancellationReason = reason
    order.liveStatus = 'cancelled'
    order.publicationStatus = batch.partnerAppUid ? 'Pending' : 'Not linked'
    order.publishError = null
    for (const offer of activeOffers(data, order.id)) {
      offer.status = 'Cancelled'
      offer.respondedAt = at
      offer.note = `Batch cancelled: ${reason}`
      offer.stateHistory.push({ status: 'Cancelled', at })
    }
  }
  batch.status = completed > 0 ? 'Partially completed' : 'Cancelled'
  batch.cancelledAt = at
  batch.cancellationReason = reason
  batch.offerExpiresAt = null
  batch.updatedAt = at
  addBatchEvent(data, batch, 'Batch cancelled', `${orders.length - completed} open orders cancelled; ${completed} completed order${completed === 1 ? '' : 's'} preserved.`, at, reason)
  audit(data, 'Batch cancelled', 'Batch', batch.id, `${orders.length} orders`, `${completed} completed · ${orders.length - completed} cancelled`, reason, at)
  notify(data, 'Unassigned Delivery', 'Batch cancelled', `${batch.id} was cancelled: ${reason}`, `/admin/batches/${batch.id}`, batch.id, at)
}

/**
 * Progress is derived from the child deliveries. A single completion never
 * completes the batch; a cancellation updates the remaining group.
 */
function advanceBatchAfterOrder(data: OperationsState, delivery: Delivery, outcome: 'Completed' | 'Cancelled' | 'Unassigned', at: string) {
  if (!delivery.batchId) return
  const batch = data.batches.find((item) => item.id === delivery.batchId)
  if (!batch) return
  if (outcome === 'Unassigned') {
    releaseBatchForReassignment(data, batch, `${delivery.id} was declined or withdrawn.`, at, 'Batch needs reassignment', 'Batch offer rejected')
    return
  }
  if (outcome === 'Cancelled') {
    cancelBatchGroup(data, batch, delivery.cancellationReason || `Cancelled after ${delivery.id}`, at)
    return
  }
  refreshBatchStatus(data, batch, at)
}

function removeBatchOrder(data: OperationsState, batch: DeliveryBatch, orderId: string, reason: string, at: string) {
  if (!batch.orderIds.includes(orderId)) throw new Error('This order is not part of the batch.')
  if (batch.status !== 'Pending assignment' || batch.partnerId) {
    throw new Error('Orders cannot be added, removed, or replaced after the batch is published.')
  }
  const delivery = findDelivery(data, orderId)
  if (delivery.assignmentId) throw new Error('This order has an active assignment and cannot be removed.')
  const remainingIds = batch.orderIds.filter((id) => id !== orderId)
  if (remainingIds.length < MIN_BATCH_ORDERS) throw new Error(`A batch must contain at least ${MIN_BATCH_ORDERS} orders.`)
  const remainingOrders = remainingIds.map((id) => findDelivery(data, id))
  const grouping = getBatchGrouping(remainingOrders, batch.routeConfirmed)
  if (!grouping.eligible) throw new Error(`Removing this order would break the grouping rule: ${grouping.reasons.join('; ')}.`)
  batch.orderIds = remainingIds
  delivery.batchId = null
  delivery.batchSize = null
  delivery.batchSequence = null
  batch.groupingRule = grouping.rule
  batch.route = buildManualBatchRoute(remainingOrders, at)
  batch.updatedAt = at
  addBatchEvent(data, batch, 'Order removed', `${orderId} removed from the batch.`, at, reason)
  audit(data, 'Batch order removed', 'Batch', batch.id, orderId, `${batch.orderIds.length} orders`, reason, at)
  refreshBatchStatus(data, batch, at)
}

function expireBatchOffers(data: OperationsState, now: number) {
  const at = new Date(now).toISOString()
  let expired = 0
  for (const batch of data.batches) {
    if (batch.status !== 'Assigned' || !batch.offerExpiresAt) continue
    if (Date.parse(batch.offerExpiresAt) > now) continue
    const orders = batchOrders(data, batch)
    if (orders.some((order) => order.liveStatus && !['assigned', 'rejected', 'cancelled'].includes(order.liveStatus))) continue
    releaseBatchForReassignment(data, batch, 'The batch offer expired before the partner accepted it.', at, 'Batch offer expired', 'Batch offer expired')
    expired += 1
  }
  return expired
}

function fallbackAfterTimeout(data: OperationsState, deliveryId: string, at: string) {
  if (!data.settings.fallbackEnabled) return
  const attempts = data.offers.filter((offer) => offer.deliveryId === deliveryId)
  const delivery = data.deliveries.find((item) => item.id === deliveryId)
  if (!delivery || ['Completed', 'Cancelled', 'Delayed'].includes(delivery.status)) return
  if (data.settings.fallbackBehavior === 'Return to dispatch queue') return
  if (data.settings.fallbackBehavior === 'Notify operations manager') {
    notify(data, 'Unassigned Delivery', 'Operations review requested', `${deliveryId} offer timed out; the delivery remains in the dispatch queue for manager review.`, `/admin/deliveries/${deliveryId}`, deliveryId, at)
    return
  }
  if (activeOffers(data, deliveryId).length > 0) return
  if (attempts.length >= data.settings.maxAssignmentAttempts) {
    notify(data, 'Unassigned Delivery', 'Maximum offer attempts reached', `${deliveryId} remains in the dispatch queue after ${attempts.length} offer attempts.`, `/admin/deliveries/${deliveryId}`, deliveryId, at)
    return
  }
  const alreadyOffered = new Set(attempts.map((offer) => offer.partnerId))
  const candidate = data.partners.find((partner) => !alreadyOffered.has(partner.id) && getPartnerEligibility(data, partner, delivery, new Date(at).getTime()).eligible)
  if (candidate) {
    const offer = makeOffer(data, deliveryId, candidate.id, at, true)
    offer.note = 'Automatic next-eligible fallback offer · policy enabled.'
    audit(data, 'Assignment offer created', 'Offer', offer.id, 'No active offer', `${candidate.id} · attempt ${offer.attempt}`, 'Fallback explicitly enabled in settings.', at)
  } else {
    notify(data, 'Unassigned Delivery', 'No eligible fallback partner', `${deliveryId} remains unassigned; no additional partner passed eligibility checks.`, `/admin/deliveries/${deliveryId}/assign`, deliveryId, at)
  }
}

function timeoutOffer(data: OperationsState, offerId: string, at: string) {
  const offer = findOffer(data, offerId)
  if (offer.status !== 'Awaiting Response') throw new Error('Only offers awaiting a response can time out.')
  offer.status = 'Timed Out'
  offer.respondedAt = at
  offer.note = 'Timed out in the offer lifecycle.'
  offer.stateHistory.push({ status: 'Timed Out', at })
  audit(data, 'Assignment offer timed out', 'Offer', offer.id, 'Awaiting Response', 'Timed Out', 'Offer deadline elapsed.', at)
  notify(data, 'Assignment Offer Expired', 'Assignment offer expired', `${offer.id} for ${offer.deliveryId} timed out.`, `/admin/deliveries/${offer.deliveryId}`, offer.deliveryId, at)
  fallbackAfterTimeout(data, offer.deliveryId, at)
}

function applyAction(data: OperationsState, action: OperationAction): { message: string; kind?: 'success' | 'info' | 'error'; noChange?: boolean } {
  const at = new Date().toISOString()
  switch (action.type) {
    case 'delivery.create': {
      requireValue(action.pickup, 'Pickup area')
      requireValue(action.drop, 'Drop area')
      if (action.pickup.trim().toLowerCase() === action.drop.trim().toLowerCase()) throw new Error('Pickup and drop areas must be different.')
      if (!Number.isFinite(action.weight) || action.weight <= 0 || action.weight > 100) throw new Error('Estimated weight must be between 0.1 and 100 kg.')
      if (action.earnings != null && (!Number.isFinite(action.earnings) || action.earnings < 0)) throw new Error('Partner payout must be a positive amount.')
      if (action.itemCount != null && (!Number.isInteger(action.itemCount) || action.itemCount < 1 || action.itemCount > 99)) throw new Error('Item count must be between 1 and 99.')
      const customerPhone = (action.customerPhone ?? '').replace(/\D/g, '')
      if (customerPhone && customerPhone.length < 10) throw new Error('Customer phone must have at least 10 digits.')
      const customerUid = action.customerUid?.trim() || undefined
      if (customerUid && (customerUid.length > 128 || /\s/.test(customerUid))) throw new Error('Customer app UID must be a single value up to 128 characters.')
      validateDeliveryPayment(action.paymentMode ?? 'Prepaid', action.orderValue, action.collectAmount)
      const provenance = normalizeProvenance(action.provenance, data.user.name, at)
      const externalReference = provenance?.externalReference?.displayId.toLowerCase()
      if (externalReference) {
        const cutoff = new Date(at).getTime() - 48 * 60 * 60_000
        const sellerKey = provenance?.seller?.name.trim().toLowerCase() ?? ''
        const duplicate = data.deliveries.find((item) => {
          if (item.status === 'Cancelled') return false
          if (new Date(item.createdAt).getTime() < cutoff) return false
          const candidateRef = item.provenance?.externalReference?.displayId.trim().toLowerCase()
          if (candidateRef !== externalReference) return false
          if (!sellerKey) return true
          return (item.provenance?.seller?.name ?? '').trim().toLowerCase() === sellerKey
        })
        if (duplicate) throw new Error(`A recent delivery (${duplicate.id}) already uses external reference ${provenance?.externalReference?.displayId}. Check for a duplicate before creating another job.`)
      }
      const numbers = data.deliveries.map((item) => Number(item.id.replace(/\D/g, ''))).filter(Number.isFinite)
      const id = `DLV-${Math.max(1048, ...numbers) + 1}`
      const starts = new Date(action.scheduledStart)
      const ends = new Date(action.scheduledEnd)
      if (!Number.isFinite(starts.getTime()) || !Number.isFinite(ends.getTime()) || ends <= starts) throw new Error('Choose a valid delivery window.')
      const delivery: Delivery = {
        id, pickup: action.pickup.trim(), drop: action.drop.trim(),
        pickupAddress: `Pickup point · ${action.pickup.trim()}`,
        dropAddress: `Drop point · ${action.drop.trim()}`,
        pickupPincode: action.pickupPincode ?? null,
        dropPincode: action.dropPincode ?? null,
        pickupLocation: action.pickupLocation,
        dropLocation: action.dropLocation,
        packageSize: action.packageSize, estimatedWeightKg: action.weight,
        vehicleRequirement: action.vehicle, scheduledStart: starts.toISOString(), scheduledEnd: ends.toISOString(),
        specialInstructions: action.instructions.trim() || 'No special instructions',
        createdAt: at, provenance,
        status: 'Unassigned', statusBeforeDelay: null, delayReason: null, assignmentId: null,
        milestones: DELIVERY_MILESTONES.map((name) => ({ name, completedAt: null, completedBy: null })),
        category: action.category ?? 'Grocery',
        itemCount: action.itemCount ?? 1,
        paymentMode: action.paymentMode ?? 'Prepaid',
        partnerEarnings: action.earnings ?? null,
        customerName: action.customerName?.trim() || undefined,
        customerPhone: customerPhone || undefined,
        customerUid,
        orderValue: action.orderValue ?? null,
        collectAmount:
          action.paymentMode === 'Cash on delivery'
            ? action.collectAmount ?? action.orderValue ?? null
            : null,
      }
      data.deliveries.unshift(delivery)
      audit(data, 'Delivery created', 'Delivery', id, '—', 'Unassigned', 'Created as a local delivery record.', at)
      notify(data, 'Unassigned Delivery', 'New unassigned delivery', `${id} is waiting for an eligible delivery partner.`, `/admin/deliveries/${id}/assign`, id, at)
      return { message: `${id} created in local data.` }
    }
    case 'delivery.update': {
      const delivery = findDelivery(data, action.deliveryId)
      if (delivery.batchId) throw new Error('Orders in a batch cannot be edited. Remove the order from a pending batch before changing its details.')
      if (delivery.status === 'Completed' || delivery.status === 'Cancelled') {
        throw new Error('Completed or cancelled deliveries cannot be edited.')
      }
      const activeAssignment = delivery.assignmentId
        ? data.assignments.find((item) => item.id === delivery.assignmentId && item.status === 'Active')
        : undefined
      const assignedPartner = activeAssignment
        ? data.partners.find((partner) => partner.id === activeAssignment.partnerId)
        : undefined
      const partnerAccepted = Boolean(
        (activeAssignment && hasPartnerAccepted(delivery, undefined, true))
        || (delivery.liveStatus && !['assigned', 'rejected', 'cancelled'].includes(delivery.liveStatus))
        || delivery.status === 'In Transit',
      )
      if (partnerAccepted) {
        throw new Error('The partner has accepted or started this delivery. Delivery details are locked after acceptance.')
      }
      if (activeAssignment && delivery.publicationStatus === 'Pending') {
        throw new Error('This delivery is still publishing to delivery_app. Wait for the publish to finish or retry before editing.')
      }
      if (activeAssignment && delivery.publicationStatus === 'Failed') {
        throw new Error('The last delivery_app update failed. Retry publishing or remove the partner before editing.')
      }

      requireValue(action.pickup, 'Pickup area')
      requireValue(action.drop, 'Drop area')
      if (action.pickup.trim().toLowerCase() === action.drop.trim().toLowerCase()) throw new Error('Pickup and drop areas must be different.')
      if (!Number.isFinite(action.weight) || action.weight <= 0 || action.weight > 100) throw new Error('Estimated weight must be between 0.1 and 100 kg.')
      if (action.earnings != null && (!Number.isFinite(action.earnings) || action.earnings < 0)) throw new Error('Partner payout must be a positive amount.')
      if (action.itemCount != null && (!Number.isInteger(action.itemCount) || action.itemCount < 1 || action.itemCount > 99)) throw new Error('Item count must be between 1 and 99.')
      const customerPhone = (action.customerPhone ?? '').replace(/\D/g, '')
      if (customerPhone && customerPhone.length < 10) throw new Error('Customer phone must have at least 10 digits.')
      const customerUid = action.customerUid?.trim() || undefined
      if (customerUid && (customerUid.length > 128 || /\s/.test(customerUid))) throw new Error('Customer app UID must be a single value up to 128 characters.')
      validateDeliveryPayment(action.paymentMode ?? 'Prepaid', action.orderValue, action.collectAmount)
      const starts = new Date(action.scheduledStart)
      const ends = new Date(action.scheduledEnd)
      if (!Number.isFinite(starts.getTime()) || !Number.isFinite(ends.getTime()) || ends <= starts) throw new Error('Choose a valid delivery window.')

      const previous = `${delivery.pickup} → ${delivery.drop} · ${delivery.packageSize} · ${delivery.scheduledStart}`
      const pickup = action.pickup.trim()
      const drop = action.drop.trim()
      const pickupChanged = delivery.pickup !== pickup
      const dropChanged = delivery.drop !== drop
      delivery.pickup = pickup
      delivery.drop = drop
      delivery.pickupPincode = action.pickupPincode ?? null
      delivery.dropPincode = action.dropPincode ?? null
      if (pickupChanged) delivery.pickupAddress = pickup
      if (dropChanged) delivery.dropAddress = drop
      delivery.pickupLocation = action.pickupLocation ?? delivery.pickupLocation
      delivery.dropLocation = action.dropLocation ?? delivery.dropLocation
      delivery.packageSize = action.packageSize
      delivery.estimatedWeightKg = action.weight
      delivery.vehicleRequirement = action.vehicle
      delivery.scheduledStart = starts.toISOString()
      delivery.scheduledEnd = ends.toISOString()
      delivery.specialInstructions = action.instructions.trim() || 'No special instructions'
      delivery.category = action.category ?? 'Grocery'
      delivery.itemCount = action.itemCount ?? 1
      delivery.paymentMode = action.paymentMode ?? 'Prepaid'
      delivery.partnerEarnings = action.earnings ?? null
      delivery.customerName = action.customerName?.trim() || undefined
      delivery.customerPhone = customerPhone || undefined
      delivery.customerUid = customerUid
      delivery.orderValue = action.orderValue ?? null
      delivery.collectAmount =
        action.paymentMode === 'Cash on delivery'
          ? action.collectAmount ?? action.orderValue ?? null
          : null

      if (activeAssignment && assignedPartner?.partnerAppUid) {
        // The audit entry below triggers a targeted Firestore update; keep the
        // delivery visibly pending until that write succeeds.
        delivery.publicationStatus = 'Pending'
        delivery.publishError = null
      }
      const next = `${delivery.pickup} → ${delivery.drop} · ${delivery.packageSize} · ${delivery.scheduledStart}`
      audit(data, 'Delivery updated', 'Delivery', delivery.id, previous, next, 'Delivery details updated from the admin console.', at)
      if (assignedPartner) {
        partnerHistory(data, assignedPartner.id, 'Delivery updated', `${delivery.id} details updated by ${data.user.name}.`, delivery.id, at)
      }
      return { message: `${delivery.id} updated.` }
    }
    case 'delivery.assign': {
      const delivery = findDelivery(data, action.deliveryId)
      const partner = findPartner(data, action.partnerId)
      assignPartner(data, delivery.id, partner.id, at)
      delivery.liveStatus = 'assigned'
      delivery.publicationStatus = partner.partnerAppUid ? 'Pending' : 'Not linked'
      delivery.publishError = null
      // An unlinked partner has no delivery_app Firestore record, so the
      // write-through cannot publish an offer and the partner will never see
      // this assignment. Say so instead of reporting a silent success.
      return {
        message: partner.partnerAppUid
          ? `${partner.name} assigned to ${delivery.id}.`
          : `${partner.name} assigned to ${delivery.id}, but this partner is not linked to a partner app account — no offer was sent. Link them under Partners → Partner app first.`,
        kind: partner.partnerAppUid ? 'success' : 'info',
      }
    }
    case 'delivery.generate-buyer-code': {
      const delivery = findDelivery(data, action.deliveryId)
      if (delivery.status === 'Completed' || delivery.status === 'Cancelled') {
        throw new Error('Buyer codes cannot be generated for a terminal delivery.')
      }
      if (delivery.buyerOtp && delivery.buyerOtpSource === 'admin') {
        throw new Error('A buyer handover code has already been issued for this delivery.')
      }
      delivery.buyerOtp = createBuyerHandoverCode()
      delivery.buyerOtpSource = 'admin'
      audit(data, 'Buyer code generated', 'Delivery', delivery.id, 'No code', 'Issued', 'Admin-issued handover code for the buyer. Share it out-of-band; it is not an Admin login OTP.', at)
      return { message: `Buyer handover code generated for ${delivery.id}. Share it with the buyer; the console will not show it in listings.` }
    }
    case 'delivery.unassign': {
      const delivery = findDelivery(data, action.deliveryId)
      if (delivery.batchId) throw new Error(`This order belongs to batch ${delivery.batchId}. Reassign or cancel the batch instead.`)
      const assignment = delivery.assignmentId ? data.assignments.find((item) => item.id === delivery.assignmentId && item.status === 'Active') : undefined
      if (!assignment) throw new Error('This delivery has no active partner assignment.')
      if (delivery.status !== 'Assigned') throw new Error('This partner has accepted or started the delivery and cannot be removed.')
      const partner = findPartner(data, assignment.partnerId)
      releaseAssignment(data, assignment.id, action.reason.trim() || 'Removed by administrator', at)
      delivery.assignmentId = null
      delivery.offerExpiresAt = null
      delivery.status = 'Unassigned'
      delivery.milestones = delivery.milestones.map((milestone) => ({ ...milestone, completedAt: null, completedBy: null }))
      delivery.liveStatus = 'cancelled'
      delivery.publicationStatus = partner.partnerAppUid ? 'Pending' : 'Not linked'
      audit(data, 'Delivery unassigned', 'Delivery', delivery.id, partner.id, 'Unassigned', action.reason, at)
      notify(data, 'Unassigned Delivery', 'Partner removed from delivery', `${partner.name} was removed from ${delivery.id} before acceptance.`, `/admin/deliveries/${delivery.id}/assign`, delivery.id, at)
      return { message: `${partner.name} was removed from ${delivery.id}.` }
    }
    case 'delivery.advance': {
      const delivery = findDelivery(data, action.deliveryId)
      if (delivery.status === 'Delayed') throw new Error('Resolve the delivery delay before advancing its milestone.')
      if (delivery.status === 'Cancelled') throw new Error('Cancelled deliveries cannot continue through milestones.')
      if (delivery.status === 'Completed') throw new Error('This delivery is already complete.')
      const activeAssignment = data.assignments.find((item) => item.id === delivery.assignmentId && item.status === 'Active')
      if (!activeAssignment) throw new Error('Assign a partner before updating delivery milestones.')
      const index = delivery.milestones.findIndex((milestone) => !milestone.completedAt)
      if (index < 0) throw new Error('All delivery milestones are already complete.')
      if (index === 5 && !delivery.milestones[4]?.completedAt) throw new Error('Drop Arrived must be recorded before delivery can be completed.')
      delivery.milestones[index] = { ...delivery.milestones[index], completedAt: at, completedBy: index === 5 ? data.user.name : findPartner(data, activeAssignment.partnerId).name }
      const milestoneName = delivery.milestones[index].name
      const previous = delivery.status
      if (index === 5) {
        delivery.status = 'Completed'
        activeAssignment.status = 'Completed'
        activeAssignment.releasedAt = at
        activeAssignment.releaseReason = 'Delivery completed'
        updatePartnerAvailability(data, activeAssignment.partnerId)
        notify(data, 'Delivery Completed', 'Delivery completed', `${delivery.id} has reached the Delivered milestone.`, `/admin/deliveries/${delivery.id}`, delivery.id, at)
      } else if (index >= 2) delivery.status = 'In Transit'
      else delivery.status = 'Assigned'
      audit(data, 'Delivery status changed', 'Delivery', delivery.id, previous, `${milestoneName} · ${delivery.status}`, `Milestone updated by ${data.user.name}.`, at)
      if (index === 5) advanceBatchAfterOrder(data, delivery, 'Completed', at)
      else if (delivery.batchId) {
        const batch = data.batches.find((item) => item.id === delivery.batchId)
        if (batch) refreshBatchStatus(data, batch, at)
      }
      return { message: `${delivery.id}: ${milestoneName} recorded.` }
    }
    case 'delivery.delay': {
      const delivery = findDelivery(data, action.deliveryId)
      requireValue(action.reason, 'Delay reason')
      if (delivery.status === 'Completed' || delivery.status === 'Cancelled' || delivery.status === 'Delayed') throw new Error(`A ${delivery.status.toLowerCase()} delivery cannot be marked delayed.`)
      const previous = delivery.status
      delivery.statusBeforeDelay = previous
      delivery.status = 'Delayed'
      delivery.delayReason = action.reason.trim()
      audit(data, 'Delivery delayed', 'Delivery', delivery.id, previous, 'Delayed', action.reason, at)
      notify(data, 'Delivery Delayed', 'Delivery needs attention', `${delivery.id} marked delayed: ${action.reason.trim()}`, `/admin/deliveries/${delivery.id}`, delivery.id, at)
      return { message: `${delivery.id} marked delayed.` }
    }
    case 'delivery.clear-delay': {
      const delivery = findDelivery(data, action.deliveryId)
      requireValue(action.reason, 'Resolution note')
      if (delivery.status !== 'Delayed') throw new Error('This delivery is not marked delayed.')
      const previous = delivery.status
      delivery.status = delivery.statusBeforeDelay ?? (delivery.assignmentId ? 'Assigned' : 'Unassigned')
      delivery.statusBeforeDelay = null
      delivery.delayReason = null
      audit(data, 'Delivery status changed', 'Delivery', delivery.id, previous, delivery.status, action.reason, at)
      return { message: `Delay cleared for ${delivery.id}.` }
    }
    case 'delivery.sync-live': {
      // Terminal partner-app events are reconciled by the dedicated
      // appReducer branch, which stays silent when nothing changed.
      return { message: 'No delivery changes to sync.', kind: 'info' }
    }
    case 'delivery.cancel': {
      const delivery = findDelivery(data, action.deliveryId)
      requireValue(action.reason, 'Cancellation reason')
      if (delivery.status === 'Completed') throw new Error('Completed deliveries cannot be cancelled.')
      if (delivery.status === 'Cancelled') throw new Error('This delivery is already cancelled.')
      if (delivery.batchId) {
        const batch = findBatch(data, delivery.batchId)
        if (batch.status === 'Completed' || batch.status === 'Cancelled') {
          throw new Error(`This batch is already ${batch.status.toLowerCase()}.`)
        }
        const completed = batchOrders(data, batch).filter((order) => order.status === 'Completed').length
        cancelBatchGroup(data, batch, action.reason.trim(), at)
        return { message: `Batch ${batch.id} cancelled. ${completed} completed order${completed === 1 ? '' : 's'} preserved.` }
      }
      const previous = delivery.status
      if (delivery.assignmentId) releaseAssignment(data, delivery.assignmentId, `Cancelled: ${action.reason.trim()}`, at)
      delivery.assignmentId = null
      delivery.status = 'Cancelled'
      delivery.cancelledByPartner = false
      delivery.cancellationReason = action.reason.trim()
      delivery.statusBeforeDelay = null
      for (const offer of activeOffers(data, delivery.id)) {
        offer.status = 'Cancelled'
        offer.respondedAt = at
        offer.note = `Delivery cancelled: ${action.reason.trim()}`
        offer.stateHistory.push({ status: 'Cancelled', at })
      }
      audit(data, 'Delivery cancelled', 'Delivery', delivery.id, previous, 'Cancelled', action.reason, at)
      advanceBatchAfterOrder(data, delivery, 'Cancelled', at)
      return { message: `${delivery.id} cancelled.` }
    }
    case 'batch.create': {
      const orderIds = [...new Set(action.orderIds)]
      if (orderIds.length < MIN_BATCH_ORDERS) throw new Error(`Select at least ${MIN_BATCH_ORDERS} orders for a batch.`)
      if (orderIds.length > MAX_BATCH_ORDERS) throw new Error(`A batch can contain at most ${MAX_BATCH_ORDERS} orders.`)
      if (data.batches.some((batch) => batch.id === action.batchId)) throw new Error(`${action.batchId} is already used by another batch.`)
      const orders = orderIds.map((id) => findDelivery(data, id))
      for (const order of orders) {
        const eligibility = getBatchOrderEligibility(data, order)
        if (!eligibility.eligible) throw new Error(`${order.id} cannot be batched: ${eligibility.reasons.join('; ')}.`)
      }
      const grouping = getBatchGrouping(orders, action.routeConfirmed === true)
      if (!grouping.eligible) throw new Error(`These deliveries cannot be grouped: ${grouping.reasons.join('; ')}.`)
      const batch: DeliveryBatch = {
        id: action.batchId,
        orderIds,
        partnerId: null,
        partnerAppUid: null,
        status: 'Pending assignment',
        capacity: DEFAULT_BATCH_CAPACITY,
        createdAt: at,
        createdBy: data.user.name,
        assignedAt: null,
        assignedBy: null,
        acceptedAt: null,
        completedAt: null,
        cancelledAt: null,
        cancellationReason: null,
        groupingRule: grouping.rule,
        routeConfirmed: action.routeConfirmed === true,
        offerExpiresAt: null,
        route: action.route ?? buildManualBatchRoute(orders, at),
        events: [],
        updatedAt: at,
      }
      data.batches.unshift(batch)
      orders.forEach((delivery, index) => {
        delivery.batchId = batch.id
        delivery.batchSize = orders.length
        delivery.batchSequence = index + 1
      })
      addBatchEvent(data, batch, 'Batch created', `${orders.length} orders grouped (${grouping.rule}).`, at, action.reason ?? null)
      audit(data, 'Batch created', 'Batch', batch.id, '—', `${orders.length} orders · ${grouping.rule}`, action.reason ?? 'Batch created from selected orders.', at)
      if (action.partnerId) {
        const partner = findPartner(data, action.partnerId)
        assignBatch(data, batch, partner, at, 'Initial batch assignment', false)
      } else {
        notify(data, 'Unassigned Delivery', 'Batch waiting for a partner', `${batch.id} has ${orders.length} orders and is waiting for assignment.`, `/admin/batches/${batch.id}`, batch.id, at)
      }
      return { message: `Batch ${batch.id} created with ${orders.length} orders.` }
    }
    case 'batch.assign': {
      const batch = findBatch(data, action.batchId)
      if (batch.partnerId) throw new Error('This batch already has a partner. Use reassign instead.')
      const partner = findPartner(data, action.partnerId)
      assignBatch(data, batch, partner, at, action.reason?.trim() || 'Batch assigned', false)
      return { message: `${partner.name} assigned to batch ${batch.id}.` }
    }
    case 'batch.reassign': {
      const batch = findBatch(data, action.batchId)
      if (!batch.partnerId) throw new Error('This batch has no partner yet. Assign it first.')
      requireValue(action.reason, 'Reassignment reason')
      const partner = findPartner(data, action.partnerId)
      assignBatch(data, batch, partner, at, action.reason, true)
      return { message: `${partner.name} reassigned to batch ${batch.id}.` }
    }
    case 'batch.remove-order': {
      const batch = findBatch(data, action.batchId)
      requireValue(action.reason, 'Removal reason')
      removeBatchOrder(data, batch, action.orderId, action.reason, at)
      return { message: `${action.orderId} removed from batch ${batch.id}.` }
    }
    case 'batch.cancel': {
      const batch = findBatch(data, action.batchId)
      requireValue(action.reason, 'Cancellation reason')
      if (batch.status === 'Completed' || batch.status === 'Cancelled') {
        throw new Error(`This batch is already ${batch.status.toLowerCase()}.`)
      }
      const completed = batchOrders(data, batch).filter((order) => order.status === 'Completed').length
      cancelBatchGroup(data, batch, action.reason.trim(), at)
      return { message: `Batch ${batch.id} cancelled. ${completed} completed order${completed === 1 ? '' : 's'} preserved.` }
    }
    case 'offer.create': {
      const delivery = findDelivery(data, action.deliveryId)
      const partner = findPartner(data, action.partnerId)
      if (delivery.status === 'Completed' || delivery.status === 'Cancelled' || delivery.status === 'Delayed') throw new Error(`Offers cannot be created for a ${delivery.status.toLowerCase()} delivery.`)
      if (data.assignments.some((item) => item.deliveryId === delivery.id && item.status === 'Active')) throw new Error('This delivery already has an active assignment.')
      if (activeOffers(data, delivery.id).length) throw new Error('An active offer already exists for this delivery. Resolve it before creating another.')
      if (data.offers.filter((offer) => offer.deliveryId === delivery.id).length >= data.settings.maxAssignmentAttempts) throw new Error('Maximum assignment attempts reached. Review the delivery before retrying.')
      const eligibility = getPartnerEligibility(data, partner, delivery, Date.now())
      if (!eligibility.eligible) throw new Error(`${partner.name} is ineligible: ${eligibility.reasons.join('; ')}.`)
      const offer = makeOffer(data, delivery.id, partner.id, at, false)
      audit(data, 'Assignment offer created', 'Offer', offer.id, 'No offer', `Created · ${partner.id}`, 'Created in the offer lifecycle.', at)
      return { message: `Offer ${offer.id} created. Send it to begin the response window.` }
    }
    case 'offer.send': {
      const offer = findOffer(data, action.offerId)
      if (offer.status !== 'Created' && offer.status !== 'Sent') throw new Error('Only a newly created offer can be sent.')
      offer.status = 'Awaiting Response'
      offer.expiresAt = new Date(new Date(at).getTime() + data.settings.offerTimeoutMinutes * 60_000).toISOString()
      offer.note = 'Sent locally; awaiting partner response.'
      offer.stateHistory.push({ status: 'Sent', at }, { status: 'Awaiting Response', at })
      return { message: `${offer.id} sent; awaiting response.` }
    }
    case 'offer.accept': {
      const offer = findOffer(data, action.offerId)
      if (offer.status !== 'Awaiting Response') throw new Error('This offer is no longer awaiting a response.')
      if (new Date(offer.expiresAt).getTime() <= new Date(at).getTime()) {
        timeoutOffer(data, offer.id, at)
        return { message: `${offer.id} has expired and cannot be accepted.`, kind: 'info' }
      }
      const delivery = findDelivery(data, offer.deliveryId)
      const partner = findPartner(data, offer.partnerId)
      const eligibility = getPartnerEligibility(data, partner, delivery, new Date(at).getTime())
      if (!eligibility.eligible) throw new Error(`Offer cannot be accepted: ${eligibility.reasons.join('; ')}.`)
      offer.status = 'Accepted'
      offer.respondedAt = at
      offer.stateHistory.push({ status: 'Accepted', at })
      assignPartner(data, delivery.id, partner.id, at, `Accepted simulated offer ${offer.id}`)
      offer.status = 'Accepted'
      return { message: `${partner.name} accepted the offer and was assigned.` }
    }
    case 'offer.reject': {
      const offer = findOffer(data, action.offerId)
      requireValue(action.reason, 'Rejection reason')
      if (offer.status !== 'Awaiting Response') throw new Error('Only offers awaiting a response can be rejected.')
      offer.status = 'Rejected'
      offer.respondedAt = at
      offer.note = action.reason.trim()
      offer.stateHistory.push({ status: 'Rejected', at })
      audit(data, 'Assignment offer rejected', 'Offer', offer.id, 'Awaiting Response', 'Rejected', action.reason, at)
      notify(data, 'Partner Rejected Offer', 'Partner declined the offer', `${offer.partnerId} declined the offer for ${offer.deliveryId}: ${action.reason.trim()}`, `/admin/deliveries/${offer.deliveryId}`, offer.deliveryId, at)
      return { message: `Offer ${offer.id} marked rejected.` }
    }
    case 'offer.expire': {
      const offer = findOffer(data, action.offerId)
      if (offer.status !== 'Awaiting Response') throw new Error('Only offers awaiting a response can time out.')
      timeoutOffer(data, offer.id, at)
      return { message: `Timeout simulated for ${offer.id}.` }
    }
    case 'partner.create': {
      const name = action.name.trim().replace(/\s+/g, ' ')
      requireValue(name, 'Partner name')
      if (name.length > 80) throw new Error('Partner name must be 80 characters or fewer.')
      const phoneDigits = action.phone.replace(/\D/g, '')
      if (phoneDigits.length < 7 || phoneDigits.length > 15) throw new Error('Enter a phone number with 7 to 15 digits.')
      const email = action.email.trim()
      if (email.length > 120) throw new Error('Email address must be 120 characters or fewer.')
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address or leave it blank.')
      if (!['Bike', 'Scooter', 'Van', 'Bicycle', 'On foot'].includes(action.vehicle)) throw new Error('Choose a valid vehicle type.')
      const serviceAreas = [...new Set(action.serviceAreas.map((area) => area.trim().replace(/\s+/g, ' ')).filter(Boolean))]
      if (!serviceAreas.length) throw new Error('Add at least one service area.')
      if (serviceAreas.length > 8) throw new Error('Add no more than 8 service areas.')
      if (serviceAreas.some((area) => area.length > 40)) throw new Error('Each service area must be 40 characters or fewer.')
      const partnerId = action.partnerId.trim().toUpperCase()
      if (!/^DP-\d{4}$/.test(partnerId)) throw new Error('Partner ID must look like DP-0000.')
      if (data.partners.some((partner) => partner.id === partnerId)) throw new Error(`${partnerId} is already used by another partner.`)
      const registrationDigits = action.registrationLast4.replace(/\D/g, '')
      if (registrationDigits && registrationDigits.length !== 4) throw new Error('Enter the last four digits of the vehicle registration, or leave it blank.')
      const note = action.note.trim()
      if (note.length > 240) throw new Error('The internal note must be 240 characters or fewer.')
      const maxActiveOrders = action.maxActiveOrders === undefined ? DEFAULT_BATCH_CAPACITY : Number(action.maxActiveOrders)
      if (!Number.isInteger(maxActiveOrders) || maxActiveOrders < 1 || maxActiveOrders > MAX_BATCH_ORDERS) {
        throw new Error(`Max orders per batch must be a whole number from 1 to ${MAX_BATCH_ORDERS}.`)
      }

      const maskedPhone = maskPhoneNumber(phoneDigits)
      const duplicate = data.partners.find((partner) => normalizeLinkName(partner.name) === normalizeLinkName(name) && partner.maskedPhone === maskedPhone)
      if (duplicate) throw new Error(`${duplicate.name} (${duplicate.id}) already uses this phone number.`)

      const partner: Partner = {
        id: partnerId,
        name,
        maskedPhone,
        demoPhone: null,
        maskedEmail: maskEmailAddress(email || null),
        registeredAt: at,
        vehicle: action.vehicle,
        maskedRegistration: registrationDigits ? `WB-••-${registrationDigits}` : 'Not provided',
        serviceAreas,
        availability: 'Offline',
        restrictedReason: null,
        suspendedReason: null,
        suspendedUntil: null,
        suspensionDays: null,
        needsOperationalReview: false,
        partnerAppUid: null,
        maxActiveOrders,
      }
      data.partners.unshift(partner)
      data.settings.requiredDocuments.forEach((type, index) => {
        data.documents.push({
          id: `DOC-${partnerId.slice(-4)}-${index + 1}`,
          partnerId,
          type,
          submittedAt: null,
          status: 'Missing',
          expiresAt: null,
          reviewer: null,
          rejectionReason: null,
          history: [],
          demoRecord: true,
        })
      })
      partnerHistory(data, partnerId, 'Partner created', `Partner record created by ${data.user.name} from the admin console. The partner starts offline with mandatory documents missing.${note ? ` Note: ${note}` : ''}`, null, at)
      audit(data, 'Partner created', 'Partner', partnerId, 'Not in the directory', `${partnerId} · ${name}`, note || `Partner record created by ${data.user.name} with mandatory documents missing.`, at)
      notify(data, 'Verification Required', 'New partner needs KYC verification', `${name} (${partnerId}) was added by ${data.user.name}. Mandatory documents are missing and the partner is offline.`, `/admin/partners/${partnerId}`, partnerId, at)
      return { message: `${name} created as ${partnerId}. The partner is offline until the mandatory documents are verified.` }
    }
    case 'partner.details': {
      const partner = findPartner(data, action.partnerId)
      const details = action.details
      const name = details.name.trim().replace(/\s+/g, ' ')
      requireValue(name, 'Partner name')
      if (name.length > 80) throw new Error('Partner name must be 80 characters or fewer.')
      if (!['Bike', 'Scooter', 'Van', 'Bicycle', 'On foot'].includes(details.vehicle)) throw new Error('Choose a valid vehicle type.')
      if (partner.partnerAppUid && details.vehicle === 'Van') throw new Error('delivery_app supports Bike, Scooter, Bicycle, or On foot vehicles only.')

      let phone: string | undefined
      if (details.phone !== undefined) {
        const digits = details.phone.replace(/\D/g, '')
        if (partner.partnerAppUid) {
          if (!/^[6-9]\d{9}$/.test(digits)) throw new Error('Enter the partner’s 10-digit Indian mobile number.')
        } else if (digits.length < 7 || digits.length > 15) {
          throw new Error('Enter a phone number with 7 to 15 digits.')
        }
        phone = digits
      }

      let email: string | undefined
      if (details.email !== undefined) {
        email = details.email.trim()
        if (email.length > 160) throw new Error('Email address must be 160 characters or fewer.')
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.')
        if (partner.partnerAppUid && !email) throw new Error('A linked delivery_app partner needs a contact email.')
      }

      const serviceAreas = [...new Set(details.serviceAreas.map((area) => area.trim().replace(/\s+/g, ' ')).filter(Boolean))]
      if (!serviceAreas.length) throw new Error('Add at least one service area.')
      if (serviceAreas.length > 8) throw new Error('Add no more than 8 service areas.')
      if (serviceAreas.some((area) => area.length > 40)) throw new Error('Each service area must be 40 characters or fewer.')

      let registrationLast4: string | undefined
      if (details.registrationLast4 !== undefined) {
        const digits = details.registrationLast4.replace(/\D/g, '')
        if (digits && digits.length !== 4) throw new Error('Enter the last four digits of the vehicle registration, or leave it blank.')
        registrationLast4 = digits
      }

      const addressLine = (details.addressLine ?? '').trim()
      const city = (details.city ?? '').trim()
      const pincode = (details.pincode ?? '').trim()
      const vehicleModel = (details.vehicleModel ?? '').trim()
      const vehicleColour = (details.vehicleColour ?? '').trim()
      const vehicleRegistrationNumber = (details.vehicleRegistrationNumber ?? '').trim().toUpperCase()
      const vehicleLicenceNumber = (details.vehicleLicenceNumber ?? '').trim().toUpperCase()
      if (addressLine.length > 300) throw new Error('Address must be 300 characters or fewer.')
      if (city.length > 80) throw new Error('City must be 80 characters or fewer.')
      if (pincode && !/^\d{6}$/.test(pincode)) throw new Error('Enter a valid 6-digit pincode, or leave it blank.')
      if (vehicleModel.length > 120) throw new Error('Vehicle model must be 120 characters or fewer.')
      if (vehicleColour.length > 60) throw new Error('Vehicle colour must be 60 characters or fewer.')
      if (vehicleRegistrationNumber.length > 40) throw new Error('Vehicle registration number must be 40 characters or fewer.')
      if (vehicleLicenceNumber.length > 60) throw new Error('Licence number must be 60 characters or fewer.')

      const hasUpiUpdate = details.upiId !== undefined
      const upiId = hasUpiUpdate ? (details.upiId ?? '').trim() || null : undefined
      if (upiId && !/^[A-Za-z0-9._-]{2,64}@[A-Za-z]{2,32}$/.test(upiId)) throw new Error('Enter a valid UPI ID, for example name@bank.')

      const reason = action.reason.trim()
      if (reason.length < 4) throw new Error('Add a short reason for the profile change.')
      if (reason.length > 240) throw new Error('The reason must be 240 characters or fewer.')

      const record = partner.partnerAppUid
        ? data.partnerAppRecords.find((item) => item.id === partner.partnerAppUid)
        : undefined
      const previousLiveFields = record ? { ...record.fields } : null
      const changed: string[] = []
      const markChanged = (label: string) => {
        if (!changed.includes(label)) changed.push(label)
      }

      if (partner.name !== name) {
        partner.name = name
        markChanged('name')
      }
      if (phone !== undefined) {
        const maskedPhone = maskPhoneNumber(phone)
        const changedPhone = maskedPhone !== partner.maskedPhone || !record
        partner.maskedPhone = maskedPhone
        if (changedPhone) markChanged('phone')
      }
      if (email !== undefined) {
        const maskedEmail = maskEmailAddress(email)
        const changedEmail = maskedEmail !== partner.maskedEmail || !record
        partner.maskedEmail = maskedEmail
        if (changedEmail) markChanged('email')
      }
      if (partner.vehicle !== details.vehicle) {
        partner.vehicle = details.vehicle
        markChanged('vehicle')
      }
      const registrationForMask = details.vehicleRegistrationNumber !== undefined
        ? vehicleRegistrationNumber.replace(/\D/g, '').slice(-4)
        : registrationLast4
      if (registrationForMask !== undefined) {
        const masked = registrationForMask ? `WB-••-${registrationForMask}` : 'Not provided'
        if (partner.maskedRegistration !== masked) {
          partner.maskedRegistration = masked
          markChanged('registration')
        }
      }
      if (partner.serviceAreas.join('|') !== serviceAreas.join('|')) {
        partner.serviceAreas = serviceAreas
        markChanged('service areas')
      }
      if (upiId !== undefined && (partner.upiId ?? null) !== upiId) {
        partner.upiId = upiId
        markChanged('payout UPI')
      }

      if (record) {
        const vehicleType = appVehicleType(details.vehicle)
        record.name = name
        record.fields.fullName = name
        record.fields.name = name
        if (phone !== undefined) record.fields.phone = `+91${phone}`
        if (email !== undefined) record.fields.email = email
        record.fields.vehicleType = vehicleType
        record.fields.addressLine = addressLine
        record.fields.city = city
        record.fields.pincode = pincode
        record.fields.vehicleModel = vehicleModel
        record.fields.vehicleColour = vehicleColour
        record.fields.vehicleRegistrationNumber = vehicleRegistrationNumber
        record.fields.vehicleLicenceNumber = vehicleLicenceNumber
        record.fields.serviceAreas = serviceAreas.join(', ')
        if (hasUpiUpdate) record.fields.upiId = upiId ?? ''
        record.fields.updatedAt = at
        record.phone = phone !== undefined ? `+91${phone}` : record.phone
        record.email = email !== undefined ? email : record.email
        record.vehicle = vehicleType
        record.serviceAreas = serviceAreas
        if (hasUpiUpdate) record.upiId = upiId
        record.updatedAt = at
        if (previousLiveFields) {
          const liveChanges: Array<[string, string]> = [
            ['fullName', 'name'],
            ['phone', 'phone'],
            ['email', 'email'],
            ['vehicleType', 'vehicle'],
            ['addressLine', 'address'],
            ['city', 'city'],
            ['pincode', 'pincode'],
            ['vehicleModel', 'vehicle model'],
            ['vehicleColour', 'vehicle colour'],
            ['vehicleRegistrationNumber', 'registration number'],
            ['vehicleLicenceNumber', 'licence number'],
            ['serviceAreas', 'service areas'],
            ['upiId', 'payout UPI'],
          ]
          for (const [key, label] of liveChanges) {
            if ((previousLiveFields[key] ?? '') !== (record.fields[key] ?? '')) markChanged(label)
          }
        }
      }

      if (!changed.length) throw new Error('Change at least one detail before saving.')

      const fieldSummary = changed.join(', ')
      partnerHistory(data, partner.id, 'Partner details updated', `${data.user.name} updated ${fieldSummary}. Reason: ${reason}`, null, at)
      audit(data, 'Partner details updated', 'Partner', partner.id, 'Partner profile', fieldSummary, reason, at, {
        name,
        phone,
        email,
        vehicle: details.vehicle,
        registrationLast4,
        serviceAreas,
        addressLine,
        city,
        pincode,
        vehicleModel,
        vehicleColour,
        vehicleRegistrationNumber,
        vehicleLicenceNumber,
        upiId: hasUpiUpdate ? upiId ?? null : undefined,
      })
      return { message: `${name} details updated${record ? '. The delivery_app profile update is queued.' : '.'}` }
    }
    case 'partner.restrict': {
      const partner = findPartner(data, action.partnerId)
      requireValue(action.reason, 'Restriction reason')
      if (partner.availability === action.status) throw new Error(`${partner.name} is already ${action.status.toLowerCase()}.`)
      if (partner.availability === 'Suspended' && action.status === 'Restricted') throw new Error('Restore the partner before changing a suspension to a restriction.')
      let suspendedUntil: string | null = null
      let suspensionDays: number | null = null
      if (action.status === 'Suspended') {
        // Keep reducer callers backwards-compatible; the UI always supplies
        // an explicit duration, while older integrations receive the default.
        const days = action.durationDays === undefined ? DEFAULT_SUSPENSION_DAYS : Number(action.durationDays)
        if (!isValidSuspensionDays(days)) throw new Error('Suspension length must be a whole number from 1 to 365 days.')
        suspensionDays = days
        suspendedUntil = suspensionEnd(at, days)
      }
      const previous = partner.availability
      partner.availability = action.status
      partner.restrictedReason = action.status === 'Restricted' ? action.reason.trim() : null
      partner.suspendedReason = action.status === 'Suspended' ? action.reason.trim() : null
      partner.suspendedUntil = suspendedUntil
      partner.suspensionDays = suspensionDays
      const active = getActiveAssignment(data, partner.id)
      partner.needsOperationalReview = Boolean(active)
      const timeline = suspendedUntil ? ` for ${suspensionDaysLabel(suspensionDays ?? 0)} (until ${formatSuspensionEnd(suspendedUntil) ?? 'the scheduled end'})` : ''
      partnerHistory(data, partner.id, action.status, `${action.status}${timeline}: ${action.reason.trim()}${active ? `. Existing ${active.deliveryId} assignment flagged for review.` : ''}`, active?.deliveryId ?? null, at)
      const event = action.status === 'Restricted' ? 'Partner restricted' : 'Partner suspended'
      const newValue = suspendedUntil ? `Suspended until ${formatSuspensionEnd(suspendedUntil) ?? suspendedUntil}` : action.status
      audit(data, event, 'Partner', partner.id, previous, newValue, action.reason, at)
      audit(data, 'Partner eligibility changed', 'Partner', partner.id, 'Eligible state recalculated', 'Ineligible for new offers', action.reason, at)
      const category = action.status === 'Restricted' ? 'Partner Restricted' : 'Partner Suspended'
      notify(data, category, `Partner ${action.status.toLowerCase()}`, `${partner.name} is ${action.status.toLowerCase()}${timeline}: ${action.reason.trim()}`, `/admin/partners/${partner.id}`, partner.id, at)
      const actionLabel = action.status === 'Suspended' ? `suspended${timeline}` : 'restricted'
      return { message: `${partner.name} ${actionLabel}. Existing assignment${active ? ` ${active.deliveryId} was flagged for review` : 's were not changed'}.` }
    }
    case 'partner.restore': {
      const partner = findPartner(data, action.partnerId)
      requireValue(action.reason, 'Reinstatement reason')
      if (partner.availability !== 'Restricted' && partner.availability !== 'Suspended') throw new Error(`${partner.name} is not restricted or suspended.`)
      const previous = partner.availability
      partner.restrictedReason = null
      partner.suspendedReason = null
      partner.suspendedUntil = null
      partner.suspensionDays = null
      const activeAssignment = getActiveAssignment(data, partner.id)
      const presence = livePresenceForPartner(data, partner)
      partner.availability = activeAssignment
        ? 'On Delivery'
        : partner.partnerAppUid
          ? presence === 'online' ? 'Available' : 'Offline'
          : 'Available'
      partner.needsOperationalReview = Boolean(activeAssignment)
      partnerHistory(data, partner.id, 'Eligibility restored', `Restored from ${previous.toLowerCase()}: ${action.reason.trim()}`, getActiveAssignment(data, partner.id)?.deliveryId ?? null, at)
      audit(data, 'Partner eligibility changed', 'Partner', partner.id, previous, partner.availability, action.reason, at)
      return { message: `${partner.name} restored to ${partner.availability.toLowerCase()} status.` }
    }
    case 'partner.availability': {
      const partner = findPartner(data, action.partnerId)
      requireValue(action.reason, 'Operational note')
      if (partner.availability === 'Restricted' || partner.availability === 'Suspended') throw new Error('Restore this partner before changing availability.')
      if (action.availability === 'Available' && getActiveAssignment(data, partner.id)) throw new Error('A partner with an active delivery cannot be set available.')
      if (action.availability === 'Available' && partner.partnerAppUid) {
        const presence = livePresenceForPartner(data, partner)
        if (presence !== 'online') {
          throw new Error(presence === 'stale'
            ? 'Partner presence is stale. Ask them to reopen delivery_app and go Online.'
            : 'Partner is offline in delivery_app. Ask them to go Online first.')
        }
      }
      const previous = partner.availability
      partner.availability = action.availability
      partnerHistory(data, partner.id, 'Availability changed', `Availability changed from ${previous} to ${action.availability}: ${action.reason.trim()}.`, null, at)
      audit(data, 'Partner availability changed', 'Partner', partner.id, previous, action.availability, action.reason, at)
      return { message: `${partner.name} marked ${action.availability.toLowerCase()}.` }
    }
    case 'partner.capacity': {
      const partner = findPartner(data, action.partnerId)
      requireValue(action.reason, 'Capacity change reason')
      if (!Number.isInteger(action.maxActiveOrders) || action.maxActiveOrders < 1 || action.maxActiveOrders > MAX_BATCH_ORDERS) {
        throw new Error(`Max orders per batch must be a whole number from 1 to ${MAX_BATCH_ORDERS}.`)
      }
      const previous = partner.maxActiveOrders ?? DEFAULT_BATCH_CAPACITY
      partner.maxActiveOrders = action.maxActiveOrders
      partnerHistory(data, partner.id, 'Batch capacity changed', `Max orders per batch changed from ${previous} to ${action.maxActiveOrders}: ${action.reason.trim()}.`, null, at)
      audit(data, 'Partner capacity changed', 'Partner', partner.id, String(previous), String(action.maxActiveOrders), action.reason, at)
      return { message: `${partner.name} can now receive up to ${action.maxActiveOrders} orders per batch.` }
    }
    case 'document.update': {
      const document = findDocument(data, action.documentId)
      const partner = findPartner(data, document.partnerId)
      if (action.status === 'Rejected') requireValue(action.reason, 'Rejection reason')
      const previous = document.status
      const reviewer = data.user.name
      document.status = action.status
      document.reviewer = action.status === 'Missing' ? null : reviewer
      document.rejectionReason = action.status === 'Rejected' ? action.reason.trim() : null
      document.submittedAt = action.status === 'Missing' ? null : document.submittedAt ?? at
      document.expiresAt = action.status === 'Expired' ? new Date(new Date(at).getTime() - 60_000).toISOString() : action.expiresAt
      document.history.push({ status: action.status, changedAt: at, reviewer, reason: action.reason.trim() || null })
      audit(data, 'Document verification updated', 'Document', document.id, previous, action.status, action.reason || `Reviewer: ${reviewer}`, at)
      partnerHistory(data, partner.id, 'Document verification', `${document.type} changed from ${previous} to ${action.status}${action.reason ? `: ${action.reason}` : ''}.`, null, at)
      if (action.status === 'Expired') notify(data, 'Document Expired', 'Partner document expired', `${partner.id} · ${document.type} is expired. New offers are blocked until verified.`, `/admin/partners/${partner.id}`, partner.id, at)
      if (['Missing', 'Submitted', 'Under Review', 'Rejected'].includes(action.status)) notify(data, 'Verification Required', 'Partner verification requires review', `${partner.id} · ${document.type} is ${action.status.toLowerCase()}.`, `/admin/partners/${partner.id}`, partner.id, at)
      return { message: `${document.type} for ${partner.name} updated to ${action.status}.` }
    }
    case 'application.approve': {
      const application = findApplication(data, action.applicationId)
      return { message: approveApplication(data, application, action.note, at).message }
    }
    case 'application.reject': {
      const application = findApplication(data, action.applicationId)
      return { message: rejectApplication(data, application, action.reason, at).message }
    }
    case 'partnerApp.save': {
      const { mode } = action.config
      const projectId = action.config.projectId.trim()
      const apiKey = action.config.apiKey.trim()
      const databaseId = action.config.databaseId.trim() || '(default)'
      const storageBucket = (action.config.storageBucket ?? data.partnerApp.storageBucket).trim()
      const partnersCollection = action.config.partnersCollection.trim().replace(/^\/+|\/+$/g, '')
      const endpointUrl = action.config.endpointUrl.trim()
      if (mode !== 'firestore' && mode !== 'endpoint') throw new Error('Choose a valid partner app connection type.')
      if (mode === 'firestore') {
        if (!projectId) throw new Error('Firebase project ID is required for the delivery_app connection.')
        if (!partnersCollection) throw new Error('The Firestore partners collection is required.')
      } else {
        let parsed: URL
        try {
          parsed = new URL(endpointUrl)
        } catch {
          throw new Error('Enter a valid REST endpoint URL that returns partner JSON.')
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('The partner app endpoint must use http or https.')
      }
      const previous = data.partnerApp
      const sourceChanged = previous.mode !== mode || previous.projectId !== projectId || previous.databaseId !== databaseId || previous.partnersCollection !== partnersCollection || previous.endpointUrl !== endpointUrl
      data.partnerApp = {
        mode,
        projectId,
        apiKey,
        databaseId,
        storageBucket,
        partnersCollection,
        endpointUrl,
        lastConnectedAt: sourceChanged ? null : previous.lastConnectedAt,
        lastSyncAt: sourceChanged ? null : previous.lastSyncAt,
        lastError: null,
      }
      if (sourceChanged) data.partnerAppRecords = []
      const describe = (config: PartnerAppConfig) => config.mode === 'firestore'
        ? `Firestore · ${config.projectId || 'no project'} · ${config.partnersCollection || 'no collection'}`
        : `REST · ${config.endpointUrl || 'no endpoint'}`
      audit(data, 'Partner app connection updated', 'Settings', 'partner-app', describe(previous), describe(data.partnerApp), 'Partner app connection saved by Administrator.', at)
      return { message: 'Partner app connection saved. Test the connection or sync partner data.' }
    }
    case 'partnerApp.connected': {
      data.partnerApp.lastConnectedAt = action.at
      data.partnerApp.lastError = null
      return { message: 'Partner app connection verified.', kind: 'info' }
    }
    case 'partnerApp.sync-result': {
      if (!Array.isArray(action.records)) throw new Error('Partner app records were not valid.')
      const previousCount = data.partnerAppRecords.length
      const previousTicketIds = new Set(data.partnerAppTickets.map((ticket) => ticket.id))
      data.partnerAppRecords = action.records.slice(0, 1000).map((record) => ({
        ...record,
        isOnline: typeof record.isOnline === 'boolean'
          ? record.isOnline
          : typeof record.status === 'string' && ['online', 'available', 'true'].includes(record.status.trim().toLowerCase())
            ? true
            : typeof record.status === 'string' && ['offline', 'unavailable', 'false'].includes(record.status.trim().toLowerCase())
              ? false
              : null,
      }))
      data.partnerAppTickets = Array.isArray(action.tickets) ? action.tickets.slice(0, 1000) : data.partnerAppTickets
      data.partnerAppDocuments = Array.isArray(action.documents) ? action.documents.slice(0, 1000) : data.partnerAppDocuments
      data.partnerAppTraining = Array.isArray(action.training) ? action.training.slice(0, 1000) : data.partnerAppTraining
      data.partnerApp.lastError = null
      data.partnerApp.lastSyncAt = action.at
      data.partnerApp.lastConnectedAt = action.at
      autoLinkPartnerAppRecords(data)
      importApprovedPartnerAppRecords(data, at)
      syncLinkedPartnerProfile(data)
      syncLinkedPartnerAvailability(data)
      notifyNewTickets(data, previousTicketIds, at)
      const linkedCount = data.partners.filter((partner) => partner.partnerAppUid).length
      // Background presence polls should update data without writing an audit
      // entry or raising a toast on every online/offline change.
      if (!action.silent) {
        audit(data, 'Partner app data synced', 'Settings', 'partner-app', `${previousCount} cached records`, `${data.partnerAppRecords.length} cached records · ${linkedCount} linked partners`, 'Partner records synced from delivery_app.', at)
      }
      return { message: `${data.partnerAppRecords.length} partner app record${data.partnerAppRecords.length === 1 ? '' : 's'} synced.${linkedCount ? ` ${linkedCount} partner${linkedCount === 1 ? '' : 's'} linked by name.` : ' Link records to admin partners before using live account actions.'}` }
    }
    case 'partnerApp.tickets': {
      if (!Array.isArray(action.tickets)) throw new Error('Partner support tickets were not valid.')
      // `syncedAt` changes on every poll. Ignore it when comparing so an
      // unchanged ticket list does not re-render an open ticket dialog.
      const ticketKey = (tickets: OperationsState['partnerAppTickets']) => JSON.stringify(tickets, (field, value) => field === 'syncedAt' ? undefined : value)
      const nextTickets = action.tickets.slice(0, 1000)
      const message = `${nextTickets.length} support ticket${nextTickets.length === 1 ? '' : 's'} synced.`
      if (ticketKey(data.partnerAppTickets) === ticketKey(nextTickets)) {
        return { message, noChange: true }
      }
      const previousTicketIds = new Set(data.partnerAppTickets.map((ticket) => ticket.id))
      data.partnerAppTickets = nextTickets
      notifyNewTickets(data, previousTicketIds, at)
      return { message }
    }
    case 'partnerApp.presence': {
      if (!Array.isArray(action.presences)) throw new Error('Partner presence data was not valid.')
      const byId = new Map(action.presences.map((presence) => [presence.id, presence]))
      let changed = false
      data.partnerAppRecords = data.partnerAppRecords.map((record) => {
        const presence = byId.get(record.id)
        if (!presence) {
          if (!action.complete) return record
          // The presence query only returns partners whose explicit switch is
          // online. Everything else is offline, even if an older write left an
          // "Available" string behind.
          if (
            record.isOnline === false
            && record.fields.isOnline === 'false'
            && record.fields.availability === 'Offline'
          ) {
            return record
          }
          changed = true
          return {
            ...record,
            isOnline: false,
            fields: { ...record.fields, isOnline: 'false', availability: 'Offline' },
          }
        }
        const nextIsOnline = presence.isOnline ?? record.isOnline ?? null
        const nextFields = { ...record.fields, ...presence.fields }
        const nextStatus = presence.fields.status ?? record.status
        const nextApplicationStatus = presence.fields.applicationStatus ?? record.applicationStatus
        if (
          nextIsOnline === record.isOnline
          && nextStatus === record.status
          && nextApplicationStatus === record.applicationStatus
          && JSON.stringify(nextFields) === JSON.stringify(record.fields)
        ) {
          return record
        }
        changed = true
        return {
          ...record,
          status: nextStatus,
          applicationStatus: nextApplicationStatus,
          isOnline: nextIsOnline,
          fields: nextFields,
        }
      })
      // Re-evaluate even when the raw heartbeat fields did not change: the
      // presence TTL can expire between two identical payloads, which must turn
      // an Online partner Offline without waiting for another profile edit.
      const availabilityBefore = data.partners.map((partner) => `${partner.id}:${partner.availability}`).join('\u0000')
      syncLinkedPartnerAvailability(data)
      const availabilityChanged = data.partners.map((partner) => `${partner.id}:${partner.availability}`).join('\u0000') !== availabilityBefore
      if (!changed && !availabilityChanged) return { message: 'Partner presence unchanged.', kind: 'info', noChange: true }
      return { message: 'Partner presence updated.', kind: 'info' }
    }
    case 'partnerApp.failed': {
      data.partnerApp.lastError = action.message.trim() || 'Partner app request failed.'
      return { message: data.partnerApp.lastError, kind: 'error' }
    }
    case 'partnerApp.link': {
      const partner = findPartner(data, action.partnerId)
      const record = data.partnerAppRecords.find((item) => item.id === action.recordId)
      if (!record) throw new Error('Sync partner app data before linking a delivery_app account.')
      if (partner.partnerAppUid === record.id) throw new Error(`${partner.name} is already linked to this delivery_app account.`)
      const previous = partner.partnerAppUid ?? 'Not linked'
      for (const other of data.partners) {
        if (other.id !== partner.id && other.partnerAppUid === record.id) other.partnerAppUid = null
      }
      for (const application of data.applications) {
        if (application.partnerAppUid === record.id) application.partnerAppUid = null
      }
      partner.partnerAppUid = record.id
      const related = data.applications.filter((application) => application.partnerId === partner.id
        || normalizeLinkName(application.applicantName) === normalizeLinkName(partner.name))
      for (const application of related) application.partnerAppUid = record.id
      syncLinkedPartnerProfile(data)
      audit(data, 'Partner app account updated', 'Partner', partner.id, previous, `${record.id} · ${record.name}`, `Linked manually from the partner app data view.${related.length ? ` ${related.length} application record${related.length === 1 ? '' : 's'} linked too.` : ''}`, at)
      return { message: `${partner.name} linked to delivery_app account ${record.id}.` }
    }
    case 'partnerApp.unlink': {
      const partner = findPartner(data, action.partnerId)
      if (!partner.partnerAppUid) throw new Error(`${partner.name} is not linked to a delivery_app account.`)
      const previous = partner.partnerAppUid
      partner.partnerAppUid = null
      for (const application of data.applications) {
        if (application.partnerAppUid === previous) application.partnerAppUid = null
      }
      audit(data, 'Partner app account updated', 'Partner', partner.id, previous, 'Not linked', 'Unlinked from the partner app data view. Local admin records are unchanged.', at)
      return { message: `${partner.name} unlinked from delivery_app account ${previous}.` }
    }
    case 'partnerApp.review': {
      const record = data.partnerAppRecords.find((item) => item.id === action.recordId)
      if (!record) throw new Error('Sync partner app data before reviewing a delivery_app application.')
      const linkedPartner = data.partners.find((partner) => partner.partnerAppUid === record.id)
      let application = data.applications.find((item) => item.partnerAppUid === record.id)
        ?? (linkedPartner ? data.applications.find((item) => item.partnerId === linkedPartner.id) : undefined)
      const recordStatus = (record.applicationStatus ?? '').toLowerCase()

      if (application && application.status !== 'Submitted') {
        if (application.status === 'Approved') throw new Error(`${application.id} is already approved.`)
        // delivery_app must resubmit before a rejected application can be reviewed again.
        if (recordStatus !== 'submitted' && recordStatus !== 'under_review') {
          throw new Error(`${application.id} is rejected and delivery_app has not resubmitted it.`)
        }
        application.status = 'Submitted'
        application.submittedAt = record.updatedAt ?? at
        application.reviewedBy = null
        application.reviewedAt = null
        application.decisionReason = null
      }

      if (!application) {
        application = applicationFromPartnerRecord(data, record)
        if (linkedPartner) application.partnerId = linkedPartner.id
        data.applications.unshift(application)
      }

      application.partnerAppUid ??= record.id
      if (action.decision === 'Approved') {
        const result = approveApplication(data, application, action.note, at, linkedPartner?.id ?? null)
        const approvedPartner = data.partners.find((partner) => partner.partnerAppUid === record.id)
        if (approvedPartner && record.upiId?.trim()) {
          approvedPartner.upiId = record.upiId.trim()
        }
        return { message: `${result.message} delivery_app will be updated when the Firebase administrator is signed in.` }
      }
      return { message: rejectApplication(data, application, action.note, at).message }
    }
    case 'partnerApp.ticket-status': {
      const ticket = data.partnerAppTickets.find((item) => item.id === action.ticketId)
      if (!ticket) throw new Error('Support ticket could not be found.')
      ticket.status = action.status
      if (action.message !== undefined) ticket.message = action.message
      ticket.updatedAt = action.at
      audit(data, 'Partner app account updated', 'Partner', ticket.partnerUid, 'Open', action.status, `Support ticket ${ticket.id} marked ${action.status}.`, action.at)
      return { message: `Ticket ${ticket.id} marked ${action.status.toLowerCase()}.` }
    }
    case 'partnerApp.document-review': {
      const record = data.partnerAppDocuments.find((item) => item.id === action.uid)
      const file = record?.files.find((item) => item.key === action.documentKey)
      if (!record || !file) throw new Error('Fetch the partner documents before reviewing them.')
      file.review = action.review
      audit(data, 'Document verification updated', 'Document', `${action.uid}:${action.documentKey}`, 'No admin review', action.review.status, action.review.note ?? 'Document reviewed by a main administrator.', action.at)
      return { message: `${action.documentKey} marked ${action.review.status.toLowerCase()}.` }
    }
    case 'partnerApp.write-result': {
      const message = action.message.trim() || (action.ok ? 'delivery_app account updated.' : 'delivery_app account update failed.')
      if (!action.ok) data.partnerApp.lastError = message
      else data.partnerApp.lastError = null
      if (action.targetType === 'Delivery') {
        const delivery = data.deliveries.find((item) => item.id === action.targetId)
        if (delivery) {
          delivery.publicationStatus = action.ok ? 'Published' : 'Failed'
          delivery.publishError = action.ok ? null : message
        }
      }
      if (action.targetType === 'Batch') {
        const batch = data.batches.find((item) => item.id === action.targetId)
        if (batch) {
          for (const order of batchOrders(data, batch)) {
            if (order.publicationStatus !== 'Pending' && order.publicationStatus !== 'Failed') continue
            order.publicationStatus = action.ok
              ? order.status === 'Unassigned' ? 'Not linked' : 'Published'
              : 'Failed'
            order.publishError = action.ok ? null : message
          }
          batch.updatedAt = action.at
        }
      }
      if (action.ok) {
        const cached = data.partnerAppRecords.find((item) => item.id === action.recordId)
        if (cached) {
          if (action.applicationStatus) cached.applicationStatus = action.applicationStatus
          if (action.accountStatus) cached.status = action.accountStatus
          cached.updatedAt = action.at
          cached.fields = {
            ...cached.fields,
            ...(action.applicationStatus ? { applicationStatus: action.applicationStatus } : {}),
            ...(action.accountStatus ? { status: action.accountStatus } : {}),
            updatedAt: action.at,
          }
          syncLinkedPartnerAvailability(data)
        }
      }
      if (action.targetType !== 'Batch') {
        audit(data, 'Partner app account updated', action.targetType, action.targetId,
          'Admin decision recorded locally',
          action.ok ? 'delivery_app account updated' : 'delivery_app account update failed',
          message, action.at)
      }
      return action.ok
        ? { message: action.targetType === 'Batch' ? `Batch ${action.targetId} published to delivery_app.` : `delivery_app account updated for ${action.targetId}.` }
        : { message: `delivery_app update failed for ${action.targetId}: ${message}`, kind: 'error' }
    }
    case 'notification.read': {
      const notification = data.notifications.find((item) => item.id === action.notificationId)
      if (!notification) throw new Error('Notification could not be found.')
      if (!userCanReadNotification(data.user, notification.category)) throw new Error('Your account cannot read this notification.')
      notification.readAt ??= at
      return { message: 'Notification marked as read.', kind: 'info' }
    }
    case 'notification.read-all': {
      data.notifications.forEach((item) => {
        if (userCanReadNotification(data.user, item.category)) item.readAt ??= at
      })
      return { message: 'All notifications marked as read.', kind: 'info' }
    }
    case 'history.prune': {
      const cutoff = Date.parse(action.before)
      if (!Number.isFinite(cutoff)) throw new Error('Choose a valid archive cutoff date.')
      const logsBefore = data.auditLogs.length
      const notificationsBefore = data.notifications.length
      data.auditLogs = data.auditLogs.filter((event) => new Date(event.timestamp).getTime() >= cutoff)
      data.notifications = data.notifications.filter((item) => new Date(item.createdAt).getTime() >= cutoff)
      const removed = (logsBefore - data.auditLogs.length) + (notificationsBefore - data.notifications.length)
      if (!removed) return { message: 'No activity is old enough to prune.', kind: 'info', noChange: true }
      audit(data, 'History archived', 'Settings', 'shared-workflow', `${logsBefore} logs · ${notificationsBefore} notifications`, `${data.auditLogs.length} logs · ${data.notifications.length} notifications`, `Removed activity older than ${action.before.slice(0, 10)}.`, action.at)
      return { message: `${removed} old activity record${removed === 1 ? '' : 's'} pruned.` }
    }
    case 'settings.save': {
      const next = action.settings
      if (!Number.isFinite(next.offerTimeoutMinutes) || next.offerTimeoutMinutes < 1 || next.offerTimeoutMinutes > 60) throw new Error('Offer timeout must be between 1 and 60 minutes.')
      if (!Number.isInteger(next.maxAssignmentAttempts) || next.maxAssignmentAttempts < 1 || next.maxAssignmentAttempts > 10) throw new Error('Maximum attempts must be from 1 to 10.')
      if (!Number.isFinite(next.delayThresholdMinutes) || next.delayThresholdMinutes < 1 || next.delayThresholdMinutes > 180) throw new Error('Delay threshold must be between 1 and 180 minutes.')
      const previous = JSON.stringify(data.settings)
      data.settings = structuredClone(next)
      audit(data, 'Settings modified', 'Settings', 'operations', previous, JSON.stringify(data.settings), 'Updated local configuration.', at)
      return { message: 'Settings saved locally.' }
    }
    case 'admin.create': {
      requireValue(action.name, 'Administrator name')
      requireValue(action.email, 'Administrator email')
      const email = normalizeAdminEmail(action.email)
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid administrator email address.')
      if (data.admins.some((account) => account.email === email)) throw new Error(`${email} is already an administrator account.`)
      const role: AdminRole = action.role === 'Main Administrator' ? 'Main Administrator' : 'Restricted Administrator'
      if (role === 'Main Administrator' && activeMainAdmins(data).length >= 2) {
        throw new Error('Only two main administrators can have full access. Change an existing main administrator to restricted first.')
      }
      const access = normalizeAdminAccess(role, action.sections, action.permissions)
      const account: AdminAccount = {
        id: uid('ADM'),
        name: action.name.trim(),
        email,
        role,
        title: action.title.trim() || 'Delivery Operations Administrator',
        maskedPhone: 'Not provided',
        sections: access.sections,
        permissions: access.permissions,
        active: true,
        createdAt: at,
        lastSignedInAt: null,
      }
      data.admins.push(account)
      audit(data, 'Administrator created', 'Admin user', account.id, 'Not provisioned', adminAccessSummary(account), 'Administrator account created by a main administrator.', at)
      return { message: `${account.name} can now sign in with ${account.email}.` }
    }
    case 'admin.update': {
      const account = findAdmin(data, action.adminId)
      requireValue(action.name, 'Administrator name')
      const role: AdminRole = action.role === 'Main Administrator' ? 'Main Administrator' : 'Restricted Administrator'
      if (role === 'Main Administrator' && account.role !== 'Main Administrator' && activeMainAdmins(data).length >= 2) {
        throw new Error('Only two main administrators can have full access.')
      }
      if (account.active && account.role === 'Main Administrator' && role === 'Restricted Administrator' && activeMainAdmins(data).length <= 1) {
        throw new Error('At least one active main administrator must remain.')
      }
      const previous = adminAccessSummary(account)
      const access = normalizeAdminAccess(role, action.sections, action.permissions)
      account.name = action.name.trim()
      account.title = action.title.trim() || 'Delivery Operations Administrator'
      account.role = role
      account.sections = access.sections
      account.permissions = access.permissions
      if (account.email === normalizeAdminEmail(data.user.email)) {
        data.user = adminUserFromAccount(account, data.user.id)
      }
      audit(data, 'Administrator access changed', 'Admin user', account.id, previous, adminAccessSummary(account), 'Administrator access updated by a main administrator.', at)
      return { message: `${account.name}'s access has been updated.` }
    }
    case 'admin.set-active': {
      const account = findAdmin(data, action.adminId)
      if (account.email === normalizeAdminEmail(data.user.email)) {
        throw new Error('You cannot change your own administrator access here.')
      }
      if (action.active && account.active) throw new Error(`${account.name} is already active.`)
      if (!action.active && !account.active) throw new Error(`${account.name} is already inactive.`)
      if (action.active && account.role === 'Main Administrator' && activeMainAdmins(data).length >= 2) {
        throw new Error('Only two main administrators can have full access. Change one to restricted before reactivating this account.')
      }
      if (!action.active && account.role === 'Main Administrator' && activeMainAdmins(data).length <= 1) {
        throw new Error('At least one active main administrator must remain.')
      }
      account.active = action.active
      audit(
        data,
        action.active ? 'Administrator reactivated' : 'Administrator deactivated',
        'Admin user',
        account.id,
        action.active ? 'Inactive' : 'Active',
        action.active ? 'Active' : 'Inactive',
        action.reason.trim() || 'No additional note.',
        at,
      )
      return { message: `${account.name} is now ${action.active ? 'active' : 'inactive'}.` }
    }
    case 'user.identify': {
      const account = data.admins.find((item) => item.email === normalizeAdminEmail(action.email))
      if (!account || !account.active) {
        data.user = {
          id: action.id.trim() || 'UNPROVISIONED',
          name: action.name.trim() || account?.name || 'Unprovisioned administrator',
          email: action.email.trim(),
          role: 'Restricted Administrator',
          title: account?.title || 'Access not provisioned',
          maskedPhone: account?.maskedPhone || 'Not provided',
          sections: [],
          permissions: [],
          provisioned: false,
        }
        return { message: 'This account has no active administrator access.' }
      }
      account.lastSignedInAt = at
      data.user = adminUserFromAccount(account, action.id)
      return { message: 'Administrator identity synchronized.' }
    }
    case 'demo.reset': {
      const reset = createDemoState()
      reset.admins = data.admins
      reset.user = data.user
      reset.auditLogs.push({
        id: uid('EVT'), eventType: 'Local data reset', operator: data.user.name, operatorRole: data.user.role,
        targetType: 'Local data', targetId: 'local-data', previousValue: 'Saved local changes', newValue: 'Seed data restored',
        timestamp: at, reason: 'Reset confirmed by operator.',
      })
      Object.assign(data, reset)
      return { message: 'Demo data reloaded with the sample partners and deliveries.' }
    }
    case 'offer.expire-due':
      throw new Error('Internal offer sweep must be handled by the scheduler.')
    case 'batch.expire-due':
      throw new Error('Internal batch offer sweep must be handled by the scheduler.')
    case 'delivery.sync-live-orders':
      throw new Error('Live order reconciliation must be handled by the scheduler.')
    case 'state.hydrate':
      throw new Error('Shared state hydration must be handled by the provider.')
    case 'partner.expire-suspensions':
      throw new Error('Internal suspension sweep must be handled by the scheduler.')
  }
  return { message: 'No operation performed.' }
}

function expireDue(data: OperationsState, now: number) {
  const expired = data.offers.filter((offer) => offer.status === 'Awaiting Response' && new Date(offer.expiresAt).getTime() <= now)
  if (!expired.length) return 0
  const at = new Date(now).toISOString()
  for (const offer of expired) timeoutOffer(data, offer.id, at)
  return expired.length
}

function expireSuspensions(data: OperationsState, now: number) {
  const expired = data.partners.filter((partner) => partner.availability === 'Suspended'
    && partner.suspendedUntil
    && new Date(partner.suspendedUntil).getTime() <= now)
  if (!expired.length) return 0
  const at = new Date(now).toISOString()
  for (const partner of expired) {
    const active = getActiveAssignment(data, partner.id)
    const length = partner.suspensionDays ? `${suspensionDaysLabel(partner.suspensionDays)} ` : ''
    partner.availability = active ? 'On Delivery' : 'Available'
    partner.suspendedReason = null
    partner.suspendedUntil = null
    partner.suspensionDays = null
    partner.needsOperationalReview = Boolean(active)
    partnerHistory(
      data,
      partner.id,
      'Suspension expired',
      `Automatic reinstatement after the ${length}suspension period ended.${active ? ` Existing ${active.deliveryId} assignment still needs operational review.` : ''}`,
      active?.deliveryId ?? null,
      at,
    )
    audit(data, 'Partner suspension expired', 'Partner', partner.id, 'Suspended', partner.availability, 'Suspension period ended automatically.', at)
  }
  return expired.length
}

export function appReducer(frame: AppFrame, action: OperationAction): AppFrame {
  if (action.type === 'delivery.sync-live') {
    // Reconciles console records with the partner app's live lifecycle: when
    // the partner completes or cancels in their app, the matching local
    // assignment is released so the partner becomes eligible again. Silent
    // while there is nothing to sync, because it runs on a poll.
    const data = structuredClone(frame.data)
    try {
      const count = syncLiveDeliveries(data, action.deliveries, action.at)
      if (!count) return frame
      return { ...frame, data, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'info', message: `${count} delivery record${count === 1 ? '' : 's'} synced from the partner app.` } }
    } catch (error) {
      return { ...frame, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'error', message: error instanceof Error ? error.message : 'Partner app sync could not be recorded.' } }
    }
  }

  if (action.type === 'state.hydrate') {
    return { ...frame, data: action.state, sequence: frame.sequence + 1, feedback: null }
  }

  if (action.type === 'delivery.sync-live-orders') {
    const data = structuredClone(frame.data)
    try {
      const count = syncLiveOrders(data, action.orders, action.at)
      if (!count) return frame
      // Background reconciliation should not raise a toast for every poll.
      return { ...frame, data, sequence: frame.sequence + 1, feedback: null }
    } catch (error) {
      return { ...frame, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'error', message: error instanceof Error ? error.message : 'Live order sync could not be recorded.' } }
    }
  }

  if (action.type === 'offer.expire-due') {
    const data = structuredClone(frame.data)
    try {
      const count = expireDue(data, action.now)
      if (!count) return frame
      return { ...frame, data, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'info', message: `${count} offer${count === 1 ? '' : 's'} timed out.` } }
    } catch (error) {
      return { ...frame, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'error', message: error instanceof Error ? error.message : 'Offer timeout could not be recorded.' } }
    }
  }

  if (action.type === 'batch.expire-due') {
    const data = structuredClone(frame.data)
    try {
      const count = expireBatchOffers(data, action.now)
      if (!count) return frame
      return { ...frame, data, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'info', message: `${count} batch offer${count === 1 ? '' : 's'} expired.` } }
    } catch (error) {
      return { ...frame, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'error', message: error instanceof Error ? error.message : 'Batch offer timeout could not be recorded.' } }
    }
  }

  if (action.type === 'partner.expire-suspensions') {
    const data = structuredClone(frame.data)
    try {
      const count = expireSuspensions(data, action.now)
      if (!count) return frame
      return { ...frame, data, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'info', message: `${count} partner suspension${count === 1 ? '' : 's'} ended automatically.` } }
    } catch (error) {
      return { ...frame, sequence: frame.sequence + 1, feedback: { id: frame.sequence + 1, kind: 'error', message: error instanceof Error ? error.message : 'Suspension expiry could not be recorded.' } }
    }
  }

  const permission = permissionByAction[action.type]
  if (permission && !userCan(frame.data.user, permission)) {
    const sequence = frame.sequence + 1
    return { ...frame, sequence, feedback: { id: sequence, kind: 'error', message: `Your ${frame.data.user.role} account cannot perform this action.` } }
  }

  const data = structuredClone(frame.data)
  try {
    const result = applyAction(data, action)
    if (result.noChange) return frame
    const sequence = frame.sequence + 1
    return {
      data,
      sequence,
      feedback: action.type === 'user.identify'
        || action.type === 'partnerApp.tickets'
        || action.type === 'partnerApp.presence'
        || (action.type === 'partnerApp.sync-result' && action.silent)
        ? null
        : { id: sequence, kind: result.kind ?? 'success', message: result.message },
    }
  } catch (error) {
    const sequence = frame.sequence + 1
    return { ...frame, sequence, feedback: { id: sequence, kind: 'error', message: error instanceof Error ? error.message : 'The operation could not be completed.' } }
  }
}
