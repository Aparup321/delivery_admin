/**
 * Maps Administrator audit entries to delivery_app Firestore writes.
 *
 * Keeping this mapping outside the React provider makes the approve/reject and
 * suspend/restore write-through rules usable by the provider, tests, and the
 * live verification script without rendering React.
 */

import { coordinateDistanceKm, estimateEtaMinutes, estimatePartnerEarnings } from '../domain/estimates.ts'
import type { AuditLogEntry, OperationsState } from '../domain/model.ts'
import { serviceAreaCoordinate } from '../domain/serviceAreas.ts'

export type PartnerAppWriteIntent =
  | {
    kind: 'application'
    targetType: 'Application'
    targetId: string
    partnerAppUid: string
    applicationId: string
    adminPartnerId: string | null
    decision: 'Approved' | 'Rejected'
    reason: string
    reviewedBy: string
    at: string
  }
  | {
    kind: 'delivery-unassign'
    targetType: 'Delivery'
    targetId: string
    deliveryId: string
    partnerAppUid: string
    reason: string
    at: string
  }
  | {
    kind: 'account'
    targetType: 'Partner'
    targetId: string
    partnerAppUid: string
    adminPartnerId: string | null
    active: boolean
    reason: string
    updatedBy: string
    /** Timed suspension window mirrored to delivery_app; null when reinstating. */
    suspendedUntil: string | null
    suspensionDays: number | null
    at: string
  }
  | {
    kind: 'partner-details'
    targetType: 'Partner'
    targetId: string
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
    vehicleModel: string
    vehicleColour: string
    vehicleRegistrationNumber: string
    vehicleLicenceNumber: string
    reason: string
    updatedBy: string
    at: string
  }
  | {
    kind: 'delivery-buyer-code'
    targetType: 'Delivery'
    targetId: string
    deliveryId: string
    buyerOtp: string
    at: string
  }
  | {
    kind: 'delivery-assignment'
    targetType: 'Delivery'
    targetId: string
    deliveryId: string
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
    customerUid?: string | null
    orderValue: number | null
    collectAmount: number | null
    note: string | null
    dropOtp: string | null
    /** Admin-issued buyer handover code; null when the buyer app owns it. */
    buyerOtp: string | null
    batchId?: string | null
    batchSize?: number | null
    batchSequence?: number | null
    expiresAt: string
    requestedAt: string
    at: string
  }
  | {
    kind: 'delivery-details'
    targetType: 'Delivery'
    targetId: string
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
    customerUid?: string | null
    orderValue: number | null
    collectAmount: number | null
    note: string | null
    at: string
  }
  | {
    kind: 'delivery-cancel'
    targetType: 'Delivery'
    targetId: string
    deliveryId: string
    partnerAppUid: string
    reason: string
    at: string
  }
  | {
    kind: 'delivery-batch-assignment'
    targetType: 'Batch'
    targetId: string
    batchId: string
    batchSize: number
    children: DeliveryBatchChildIntent[]
  }
  | {
    kind: 'delivery-batch-unassign'
    targetType: 'Batch'
    targetId: string
    batchId: string
    reason: string
    at: string
    children: Array<{ deliveryId: string }>
  }
  | {
    kind: 'delivery-batch-cancel'
    targetType: 'Batch'
    targetId: string
    batchId: string
    reason: string
    at: string
    children: Array<{ deliveryId: string }>
  }

export interface DeliveryBatchChildIntent {
  deliveryId: string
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
  customerUid?: string | null
  orderValue: number | null
  collectAmount: number | null
  note: string | null
  /** Legacy compatibility field; the console no longer issues this code. */
  dropOtp: string | null
  /** Admin-issued buyer handover code; omitted when the buyer app supplied one. */
  buyerOtp: string | null
  expiresAt: string
  requestedAt: string
  at: string
}

function appVehicleType(value: string | null | undefined) {
  const normalized = (value ?? '').toLowerCase()
  if (normalized.includes('scooter')) return 'scooter'
  if (normalized.includes('bicycle') || normalized.includes('cycle')) return 'bicycle'
  if (normalized.includes('foot') || normalized.includes('walk')) return 'foot'
  return 'bike'
}

function batchChildIntent(
  delivery: OperationsState['deliveries'][number],
  partner: OperationsState['partners'][number],
  expiresAt: string,
  at: string,
): DeliveryBatchChildIntent {
  const pickupCoordinate = delivery.pickupLocation ?? serviceAreaCoordinate(delivery.pickup)
  const dropCoordinate = delivery.dropLocation ?? serviceAreaCoordinate(delivery.drop)
  const distanceKm = coordinateDistanceKm(pickupCoordinate, dropCoordinate)
  const instructions = delivery.specialInstructions.trim()
  return {
    deliveryId: delivery.id,
    partnerAppUid: partner.partnerAppUid!,
    partnerName: partner.name,
    partnerVehicle: partner.vehicle,
    category: delivery.category ?? 'Grocery',
    pickupName: delivery.pickup,
    pickupAddress: delivery.pickupAddress,
    pickupLatitude: pickupCoordinate.latitude,
    pickupLongitude: pickupCoordinate.longitude,
    dropName: delivery.drop,
    dropAddress: delivery.dropAddress,
    dropLatitude: dropCoordinate.latitude,
    dropLongitude: dropCoordinate.longitude,
    distanceKm,
    etaMinutes: estimateEtaMinutes(distanceKm),
    earnings: delivery.partnerEarnings ?? estimatePartnerEarnings(distanceKm),
    itemCount: delivery.itemCount ?? 1,
    paymentMode: delivery.paymentMode ?? 'Prepaid',
    customerName: delivery.customerName?.trim() || null,
    customerPhone: delivery.customerPhone?.trim() || null,
    customerUid: delivery.customerUid?.trim() || null,
    orderValue: delivery.orderValue ?? null,
    collectAmount: delivery.collectAmount ?? null,
    note: instructions && instructions !== 'No special instructions' ? instructions : null,
    // The buyer app generates the drop-off code; the partner records it at
    // handover. The console never issues or publishes an OTP.
    dropOtp: null,
    buyerOtp: delivery.buyerOtpSource === 'admin' ? delivery.buyerOtp ?? null : null,
    expiresAt,
    requestedAt: at,
    at,
  }
}

/**
 * Turns the same audit entries that record an Administrator's decision into
 * the write-through request for delivery_app. Anything without a linked
 * Firestore document is intentionally skipped.
 */
export function buildPartnerAppWriteIntent(data: OperationsState, log: AuditLogEntry): PartnerAppWriteIntent | null {
  if (log.eventType === 'Application approved' || log.eventType === 'Application rejected') {
    const application = data.applications.find((item) => item.id === log.targetId)
    if (!application?.partnerAppUid) return null
    return {
      kind: 'application',
      targetType: 'Application',
      targetId: application.id,
      partnerAppUid: application.partnerAppUid,
      applicationId: application.id,
      adminPartnerId: application.partnerId,
      decision: log.eventType === 'Application approved' ? 'Approved' : 'Rejected',
      reason: application.decisionReason ?? log.reason,
      reviewedBy: log.operator,
      at: log.timestamp,
    }
  }

  if (log.eventType === 'Partner details updated') {
    const partner = data.partners.find((item) => item.id === log.targetId)
    if (!partner?.partnerAppUid) return null
    // A newer profile edit supersedes this intent when shared activity is
    // hydrated in one batch. Writing the latest values avoids a stale overwrite.
    const latest = [...data.auditLogs].reverse().find((item) => item.eventType === 'Partner details updated' && item.targetId === log.targetId)
    if (latest?.id !== log.id) return null
    if (log.partnerDetails) {
      const details = log.partnerDetails
      const phoneDigits = (details.phone ?? '').replace(/\D/g, '')
      return {
        kind: 'partner-details',
        targetType: 'Partner',
        targetId: partner.id,
        partnerAppUid: partner.partnerAppUid,
        adminPartnerId: partner.id,
        fullName: details.name.trim(),
        phone: phoneDigits.length === 10 ? `+91${phoneDigits}` : (details.phone ?? '').trim(),
        email: (details.email ?? '').trim(),
        addressLine: (details.addressLine ?? '').trim(),
        city: (details.city ?? '').trim(),
        pincode: (details.pincode ?? '').trim(),
        vehicleType: appVehicleType(details.vehicle),
        serviceAreas: details.serviceAreas,
        upiId: details.upiId ?? null,
        vehicleModel: (details.vehicleModel ?? '').trim(),
        vehicleColour: (details.vehicleColour ?? '').trim(),
        vehicleRegistrationNumber: (details.vehicleRegistrationNumber ?? '').trim(),
        vehicleLicenceNumber: (details.vehicleLicenceNumber ?? '').trim(),
        reason: log.reason,
        updatedBy: log.operator,
        at: log.timestamp,
      }
    }
    const record = data.partnerAppRecords.find((item) => item.id === partner.partnerAppUid)
    if (!record) return null
    const field = (...keys: string[]) => keys.map((key) => record.fields[key]).find((value) => value?.trim()) ?? ''
    return {
      kind: 'partner-details',
      targetType: 'Partner',
      targetId: partner.id,
      partnerAppUid: partner.partnerAppUid,
      adminPartnerId: partner.id,
      fullName: record.name.trim() || field('fullName', 'name'),
      phone: record.phone?.trim() || field('phone', 'phoneNumber'),
      email: record.email?.trim() || field('email', 'emailAddress'),
      addressLine: field('addressLine', 'address', 'fullAddress'),
      city: field('city'),
      pincode: field('pincode', 'postalCode'),
      vehicleType: appVehicleType(record.vehicle ?? field('vehicleType', 'vehicle.type', 'type')),
      serviceAreas: record.serviceAreas,
      upiId: record.upiId?.trim() || field('upiId') || null,
      vehicleModel: field('vehicleModel', 'vehicle.model', 'model'),
      vehicleColour: field('vehicleColour', 'vehicle.color', 'vehicle.colour', 'colour', 'color'),
      vehicleRegistrationNumber: field('vehicleRegistrationNumber', 'vehicle.registrationNumber', 'registrationNumber'),
      vehicleLicenceNumber: field('vehicleLicenceNumber', 'vehicle.licenceNumber', 'licenceNumber', 'licenseNumber'),
      reason: log.reason,
      updatedBy: log.operator,
      at: log.timestamp,
    }
  }

  if (log.eventType === 'Partner suspended' || log.eventType === 'Partner restricted') {
    const partner = data.partners.find((item) => item.id === log.targetId)
    if (!partner?.partnerAppUid) return null
    return {
      kind: 'account',
      targetType: 'Partner',
      targetId: partner.id,
      partnerAppUid: partner.partnerAppUid,
      adminPartnerId: partner.id,
      active: false,
      reason: partner.suspendedReason ?? partner.restrictedReason ?? log.reason,
      updatedBy: log.operator,
      suspendedUntil: partner.suspendedUntil,
      suspensionDays: partner.suspensionDays,
      at: log.timestamp,
    }
  }

  if (log.eventType === 'Partner suspension expired') {
    const partner = data.partners.find((item) => item.id === log.targetId)
    if (!partner?.partnerAppUid) return null
    return {
      kind: 'account',
      targetType: 'Partner',
      targetId: partner.id,
      partnerAppUid: partner.partnerAppUid,
      adminPartnerId: partner.id,
      active: true,
      reason: log.reason,
      updatedBy: log.operator,
      suspendedUntil: null,
      suspensionDays: null,
      at: log.timestamp,
    }
  }

  if (log.eventType === 'Partner eligibility changed'
    && ['Restricted', 'Suspended'].includes(log.previousValue)
    && ['Available', 'On Delivery', 'Offline'].includes(log.newValue)) {
    const partner = data.partners.find((item) => item.id === log.targetId)
    if (!partner?.partnerAppUid) return null
    const application = data.applications.find((item) => item.partnerId === partner.id)
    const cached = data.partnerAppRecords.find((item) => item.id === partner.partnerAppUid)
    const approved = application?.status === 'Approved' || cached?.applicationStatus?.toLowerCase() === 'approved'
    if (!approved) return null
    return {
      kind: 'account',
      targetType: 'Partner',
      targetId: partner.id,
      partnerAppUid: partner.partnerAppUid,
      adminPartnerId: partner.id,
      active: true,
      reason: log.reason,
      updatedBy: log.operator,
      suspendedUntil: null,
      suspensionDays: null,
      at: log.timestamp,
    }
  }

  if (log.eventType === 'Delivery unassigned') {
    const delivery = data.deliveries.find((item) => item.id === log.targetId)
    if (!delivery) return null
    const previousPartner = data.partners.find((partner) => partner.id === log.previousValue)
    if (!previousPartner?.partnerAppUid) return null
    return {
      kind: 'delivery-unassign',
      targetType: 'Delivery',
      targetId: delivery.id,
      deliveryId: delivery.id,
      partnerAppUid: previousPartner.partnerAppUid,
      reason: log.reason,
      at: log.timestamp,
    }
  }

  if (log.eventType === 'Batch assigned' || log.eventType === 'Batch reassigned') {
    const batch = data.batches.find((item) => item.id === log.targetId)
    const partner = batch?.partnerId ? data.partners.find((item) => item.id === batch.partnerId) : undefined
    if (!batch || !partner?.partnerAppUid) return null
    const expiresAt = batch.offerExpiresAt ?? new Date(new Date(log.timestamp).getTime() + data.settings.offerTimeoutMinutes * 60_000).toISOString()
    const children: DeliveryBatchChildIntent[] = []
    for (const orderId of batch.orderIds) {
      const delivery = data.deliveries.find((item) => item.id === orderId)
      const assignment = data.assignments.find((item) => item.deliveryId === orderId && item.status === 'Active')
      if (!delivery || !assignment) return null
      children.push(batchChildIntent(delivery, partner, expiresAt, log.timestamp))
    }
    return {
      kind: 'delivery-batch-assignment',
      targetType: 'Batch',
      targetId: batch.id,
      batchId: batch.id,
      batchSize: batch.orderIds.length,
      children,
    }
  }

  if (log.eventType === 'Batch offer expired' || log.eventType === 'Batch offer rejected') {
    const batch = data.batches.find((item) => item.id === log.targetId)
    if (!batch?.partnerAppUid) return null
    const children = batch.orderIds
      .filter((id) => {
        const status = data.deliveries.find((delivery) => delivery.id === id)?.status
        return status !== 'Completed' && status !== 'Cancelled'
      })
      .map((deliveryId) => ({ deliveryId }))
    if (!children.length) return null
    return {
      kind: 'delivery-batch-unassign',
      targetType: 'Batch',
      targetId: batch.id,
      batchId: batch.id,
      reason: log.reason,
      at: log.timestamp,
      children,
    }
  }

  if (log.eventType === 'Batch cancelled') {
    const batch = data.batches.find((item) => item.id === log.targetId)
    if (!batch?.partnerAppUid) return null
    const children = batch.orderIds
      .filter((id) => data.deliveries.find((delivery) => delivery.id === id)?.status !== 'Completed')
      .map((deliveryId) => ({ deliveryId }))
    if (!children.length) return null
    return {
      kind: 'delivery-batch-cancel',
      targetType: 'Batch',
      targetId: batch.id,
      batchId: batch.id,
      reason: log.reason,
      at: log.timestamp,
      children,
    }
  }

  if (log.eventType === 'Buyer code generated') {
    const delivery = data.deliveries.find((item) => item.id === log.targetId)
    if (!delivery?.buyerOtp || delivery.buyerOtpSource !== 'admin') return null
    // The assignment intent already carries a code generated before publishing.
    if (delivery.publicationStatus !== 'Published') return null
    return {
      kind: 'delivery-buyer-code',
      targetType: 'Delivery',
      targetId: delivery.id,
      deliveryId: delivery.id,
      buyerOtp: delivery.buyerOtp,
      at: log.timestamp,
    }
  }

  // Assigning a partner publishes the offer to delivery_app's deliveries
  // collection so the assigned partner's app receives it live. Reassignments
  // replace partnerUid, which removes the offer from the previous partner.
  if (log.eventType === 'Delivery assigned' || log.eventType === 'Delivery reassigned') {
    const delivery = data.deliveries.find((item) => item.id === log.targetId)
    const assignment = data.assignments.find(
      (item) => item.deliveryId === log.targetId && item.status === 'Active',
    )
    if (!delivery || !assignment) return null
    const partner = data.partners.find((item) => item.id === assignment.partnerId)
    if (!partner?.partnerAppUid) return null

    const pickupCoordinate = delivery.pickupLocation ?? serviceAreaCoordinate(delivery.pickup)
    const dropCoordinate = delivery.dropLocation ?? serviceAreaCoordinate(delivery.drop)
    const distanceKm = coordinateDistanceKm(pickupCoordinate, dropCoordinate)
    const instructions = delivery.specialInstructions.trim()
    const expiresAt = new Date(
      new Date(log.timestamp).getTime() + data.settings.offerTimeoutMinutes * 60_000,
    ).toISOString()

    return {
      kind: 'delivery-assignment',
      targetType: 'Delivery',
      targetId: delivery.id,
      deliveryId: delivery.id,
      partnerAppUid: partner.partnerAppUid,
      partnerName: partner.name,
      partnerVehicle: partner.vehicle,
      category: delivery.category ?? 'Grocery',
      pickupName: delivery.pickup,
      pickupAddress: delivery.pickupAddress,
      pickupLatitude: pickupCoordinate.latitude,
      pickupLongitude: pickupCoordinate.longitude,
      dropName: delivery.drop,
      dropAddress: delivery.dropAddress,
      dropLatitude: dropCoordinate.latitude,
      dropLongitude: dropCoordinate.longitude,
      distanceKm,
      etaMinutes: estimateEtaMinutes(distanceKm),
      earnings: delivery.partnerEarnings ?? estimatePartnerEarnings(distanceKm),
      itemCount: delivery.itemCount ?? 1,
      paymentMode: delivery.paymentMode ?? 'Prepaid',
      customerName: delivery.customerName?.trim() || null,
      customerPhone: delivery.customerPhone?.trim() || null,
      customerUid: delivery.customerUid?.trim() || null,
      orderValue: delivery.orderValue ?? null,
      collectAmount: delivery.collectAmount ?? null,
      note: instructions && instructions !== 'No special instructions' ? instructions : null,
      // The buyer app generates the drop-off code; the partner records it at
      // handover. The console never issues or publishes an OTP.
      dropOtp: null,
      buyerOtp: delivery.buyerOtpSource === 'admin' ? delivery.buyerOtp ?? null : null,
      batchId: delivery.batchId ?? null,
      batchSequence: delivery.batchSequence ?? null,
      expiresAt,
      requestedAt: log.timestamp,
      at: log.timestamp,
    }
  }

  // Editing the pickup, drop, customer, package, or payout of an already
  // published offer updates the live Firestore document without touching its
  // assignment status, events, proof, or current location.
  if (log.eventType === 'Delivery updated') {
    const delivery = data.deliveries.find((item) => item.id === log.targetId)
    const assignment = data.assignments.find(
      (item) => item.deliveryId === log.targetId && item.status === 'Active',
    )
    if (!delivery || !assignment) return null
    const partner = data.partners.find((item) => item.id === assignment.partnerId)
    if (!partner?.partnerAppUid) return null
    // The reducer only marks a linked, active offer as Pending when it needs a
    // live detail update. Local-only edits do not create a Firestore write.
    if (delivery.publicationStatus !== 'Pending') return null

    const pickupCoordinate = delivery.pickupLocation ?? serviceAreaCoordinate(delivery.pickup)
    const dropCoordinate = delivery.dropLocation ?? serviceAreaCoordinate(delivery.drop)
    const distanceKm = coordinateDistanceKm(pickupCoordinate, dropCoordinate)
    const instructions = delivery.specialInstructions.trim()

    return {
      kind: 'delivery-details',
      targetType: 'Delivery',
      targetId: delivery.id,
      deliveryId: delivery.id,
      partnerAppUid: partner.partnerAppUid,
      category: delivery.category ?? 'Grocery',
      pickupName: delivery.pickup,
      pickupAddress: delivery.pickupAddress,
      pickupLatitude: pickupCoordinate.latitude,
      pickupLongitude: pickupCoordinate.longitude,
      dropName: delivery.drop,
      dropAddress: delivery.dropAddress,
      dropLatitude: dropCoordinate.latitude,
      dropLongitude: dropCoordinate.longitude,
      distanceKm,
      etaMinutes: estimateEtaMinutes(distanceKm),
      earnings: delivery.partnerEarnings ?? estimatePartnerEarnings(distanceKm),
      itemCount: delivery.itemCount ?? 1,
      paymentMode: delivery.paymentMode ?? 'Prepaid',
      customerName: delivery.customerName?.trim() || null,
      customerPhone: delivery.customerPhone?.trim() || null,
      customerUid: delivery.customerUid?.trim() || null,
      orderValue: delivery.orderValue ?? null,
      collectAmount: delivery.collectAmount ?? null,
      note: instructions && instructions !== 'No special instructions' ? instructions : null,
      at: log.timestamp,
    }
  }

  // Cancelling an assigned delivery closes the shared document so the
  // partner's active job ends in their app as well.
  if (log.eventType === 'Delivery cancelled') {
    const assignment = data.assignments
      .filter((item) => item.deliveryId === log.targetId)
      .sort((a, b) => b.assignedAt.localeCompare(a.assignedAt))[0]
    const partner = assignment
      ? data.partners.find((item) => item.id === assignment.partnerId)
      : undefined
    if (!partner?.partnerAppUid) return null

    return {
      kind: 'delivery-cancel',
      targetType: 'Delivery',
      targetId: log.targetId,
      deliveryId: log.targetId,
      partnerAppUid: partner.partnerAppUid,
      reason: log.reason,
      at: log.timestamp,
    }
  }

  return null
}
