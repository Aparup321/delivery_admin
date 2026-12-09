import type {
  BatchGroupingRule,
  BatchRoutePlan,
  BatchStatus,
  BatchStop,
  Delivery,
  DeliveryBatch,
  DeliveryLocation,
  OperationsState,
  Partner,
} from './model.ts'
import { getPartnerEligibility } from './operations.ts'
import { serviceAreaCoordinate } from './serviceAreas.ts'

export const DEFAULT_BATCH_CAPACITY = 3
export const MAX_BATCH_ORDERS = 3
export const MIN_BATCH_ORDERS = 2

export interface BatchOrderEligibility {
  eligible: boolean
  reasons: string[]
  warnings: string[]
}

export interface BatchPartnerEligibility {
  eligible: boolean
  reasons: string[]
  capacity: number
  activeOrderCount: number
}

export interface BatchGroupingResult {
  eligible: boolean
  rule: BatchGroupingRule
  reasons: string[]
  warnings: string[]
  pickupPincode: string | null
  dropPincode: string | null
}

export function normalizePincode(value: string | null | undefined) {
  const digits = (value ?? '').replace(/\D/g, '').slice(0, 6)
  return digits.length === 6 ? digits : ''
}

function coordinateFor(delivery: Delivery, kind: 'pickup' | 'drop'): DeliveryLocation {
  return kind === 'pickup'
    ? delivery.pickupLocation ?? serviceAreaCoordinate(delivery.pickup)
    : delivery.dropLocation ?? serviceAreaCoordinate(delivery.drop)
}

function stopCompletedAt(delivery: Delivery, kind: 'pickup' | 'drop') {
  const milestone = kind === 'pickup' ? 'Picked Up' : 'Delivered'
  return delivery.milestones.find((item) => item.name === milestone)?.completedAt ?? null
}

/**
 * Builds a stop list in the exact order the operator selected. It deliberately
 * does not optimise the route or estimate distance/travel time; the operator
 * reviews the map and confirms the group.
 */
export function buildManualBatchRoute(deliveries: Delivery[], at = new Date().toISOString()): BatchRoutePlan {
  const stops: BatchStop[] = []
  for (const delivery of deliveries) {
    for (const kind of ['pickup', 'drop'] as const) {
      stops.push({
        sequence: stops.length + 1,
        type: kind,
        deliveryId: delivery.id,
        label: kind === 'pickup' ? delivery.pickup : delivery.drop,
        address: kind === 'pickup' ? delivery.pickupAddress : delivery.dropAddress,
        location: coordinateFor(delivery, kind),
        scheduledAt: kind === 'pickup' ? delivery.scheduledStart : delivery.scheduledEnd,
        completedAt: stopCompletedAt(delivery, kind),
      })
    }
  }
  return {
    stops,
    totalDistanceKm: 0,
    totalDurationMinutes: 0,
    pickupSpreadKm: 0,
    dropSpreadKm: 0,
    detourPercent: 0,
    provider: 'Manual order',
    calculatedAt: at,
    warnings: ['Batch order is operator-selected. No route optimisation, distance, or travel-time estimate is applied.'],
  }
}

/** Grouping rule: matching 6-digit pickup/drop pincodes or explicit route confirmation. */
export function getBatchGrouping(deliveries: Delivery[], routeConfirmed: boolean): BatchGroupingResult {
  const reasons: string[] = []
  const warnings: string[] = []
  if (deliveries.length < MIN_BATCH_ORDERS) reasons.push(`Select at least ${MIN_BATCH_ORDERS} deliveries.`)
  if (deliveries.length > MAX_BATCH_ORDERS) reasons.push(`A batch can contain at most ${MAX_BATCH_ORDERS} deliveries.`)
  const pickupPincodes = deliveries.map((delivery) => normalizePincode(delivery.pickupPincode))
  const dropPincodes = deliveries.map((delivery) => normalizePincode(delivery.dropPincode))
  const commonPickup = pickupPincodes.every((pincode) => pincode && pincode === pickupPincodes[0]) ? pickupPincodes[0] : null
  const commonDrop = dropPincodes.every((pincode) => pincode && pincode === dropPincodes[0]) ? dropPincodes[0] : null
  if (deliveries.some((delivery) => !normalizePincode(delivery.pickupPincode))) warnings.push('Some orders have no valid 6-digit pickup pincode.')
  if (deliveries.some((delivery) => !normalizePincode(delivery.dropPincode))) warnings.push('Some orders have no valid 6-digit drop pincode.')
  if (commonPickup) {
    return { eligible: reasons.length === 0, rule: 'Same pickup pincode', reasons, warnings, pickupPincode: commonPickup, dropPincode: commonDrop }
  }
  if (commonDrop) {
    return { eligible: reasons.length === 0, rule: 'Same drop pincode', reasons, warnings, pickupPincode: commonPickup, dropPincode: commonDrop }
  }
  if (routeConfirmed) {
    return { eligible: reasons.length === 0, rule: 'Operator route confirmation', reasons, warnings, pickupPincode: commonPickup, dropPincode: commonDrop }
  }
  reasons.push('Pickup pincodes do not match and drop pincodes do not match.')
  reasons.push('Review the map and explicitly confirm that the deliveries follow the same route.')
  return { eligible: false, rule: 'Not confirmed', reasons, warnings, pickupPincode: commonPickup, dropPincode: commonDrop }
}

/** Hard eligibility rules for putting an order into a new batch. */
export function getBatchOrderEligibility(state: OperationsState, delivery: Delivery): BatchOrderEligibility {
  const reasons: string[] = []
  const warnings: string[] = []
  if (delivery.status === 'Completed') reasons.push('Completed orders cannot be batched')
  if (delivery.status === 'Cancelled') reasons.push('Cancelled orders cannot be batched')
  if (delivery.status === 'In Transit') reasons.push('Orders already in transit cannot be batched')
  if (delivery.status === 'Delayed') reasons.push('Resolve the delay before batching this order')
  if (delivery.status === 'Assigned') reasons.push('Remove the current partner before batching this order')
  if (delivery.batchId) reasons.push(`Already assigned to batch ${delivery.batchId}`)
  if (delivery.assignmentId) reasons.push('The order already has an active assignment')
  if (delivery.publicationStatus === 'Pending' || delivery.publicationStatus === 'Failed') {
    reasons.push('Wait for the delivery_app publish to finish before batching')
  }
  if (state.assignments.some((assignment) => assignment.deliveryId === delivery.id && assignment.status === 'Active')) {
    reasons.push('The order already has an active assignment')
  }
  if (state.offers.some((offer) => offer.deliveryId === delivery.id && ['Created', 'Sent', 'Awaiting Response'].includes(offer.status))) {
    reasons.push('Resolve the active assignment offer before batching this order')
  }
  if (!delivery.pickup.trim() || !delivery.drop.trim()) reasons.push('Pickup and drop areas are required')
  if (!Number.isFinite(Date.parse(delivery.scheduledStart)) || !Number.isFinite(Date.parse(delivery.scheduledEnd))) {
    reasons.push('The delivery window is invalid')
  }
  if (!delivery.pickupPincode || !delivery.dropPincode) {
    warnings.push('Pickup and drop pincodes are incomplete; map confirmation will be required.')
  }
  if (!delivery.pickupLocation || !delivery.dropLocation) {
    warnings.push('Map coordinates are missing; service-area coordinates will be used in the preview.')
  }
  return { eligible: reasons.length === 0, reasons: [...new Set(reasons)], warnings }
}

/** Number of non-terminal deliveries currently assigned to a partner. */
export function activeOrderCountForPartner(state: OperationsState, partnerId: string) {
  return state.deliveries.filter((delivery) => {
    if (delivery.status === 'Completed' || delivery.status === 'Cancelled') return false
    const assignment = delivery.assignmentId
      ? state.assignments.find((item) => item.id === delivery.assignmentId && item.status === 'Active')
      : undefined
    return assignment?.partnerId === partnerId
  }).length
}

/**
 * Partner checks for a whole batch. The caller must release previous batch
 * assignments first so a reassignment is not blocked by its own old workload.
 */
export function getPartnerBatchEligibility(
  state: OperationsState,
  partner: Partner,
  deliveries: Delivery[],
  now = Date.now(),
): BatchPartnerEligibility {
  const capacity = Math.min(MAX_BATCH_ORDERS, Math.max(1, partner.maxActiveOrders ?? DEFAULT_BATCH_CAPACITY))
  const reasons: string[] = []
  if (deliveries.length > capacity) {
    reasons.push(`Batch has ${deliveries.length} orders; ${partner.name} allows ${capacity}`)
  }
  const activeOrderCount = activeOrderCountForPartner(state, partner.id)
  if (activeOrderCount > 0) {
    reasons.push(`${partner.name} already has ${activeOrderCount} active order${activeOrderCount === 1 ? '' : 's'}; finish the current batch first`)
  }
  for (const delivery of deliveries) {
    const eligibility = getPartnerEligibility(state, partner, delivery, now)
    for (const reason of eligibility.reasons) {
      if (!reasons.includes(reason)) reasons.push(`${delivery.id}: ${reason}`)
    }
  }
  return {
    eligible: reasons.length === 0,
    reasons,
    capacity,
    activeOrderCount,
  }
}

export function batchStatusFor(batch: DeliveryBatch, deliveries: Delivery[]): BatchStatus {
  const orders = batch.orderIds
    .map((id) => deliveries.find((delivery) => delivery.id === id))
    .filter((delivery): delivery is Delivery => Boolean(delivery))
  if (!orders.length) return batch.status
  if (batch.status === 'Completed') return 'Completed'
  const total = orders.length
  const completed = orders.filter((delivery) => delivery.status === 'Completed').length
  const cancelled = orders.filter((delivery) => delivery.status === 'Cancelled').length
  if (completed === total) return 'Completed'
  if (cancelled === total) return 'Cancelled'
  if (completed > 0 && completed + cancelled === total) return 'Partially completed'
  if (batch.status === 'Cancelled') return completed > 0 ? 'Partially completed' : 'Cancelled'
  if (completed > 0) return 'Partially completed'
  const inProgress = orders.some((delivery) => delivery.status === 'In Transit'
    || (delivery.liveStatus && !['assigned', 'rejected', 'cancelled'].includes(delivery.liveStatus)))
  if (inProgress) return 'In progress'
  const accepted = orders.some((delivery) => delivery.liveStatus === 'accepted' || delivery.liveStatus === 'pickup_arrived')
  if (accepted) return 'Accepted'
  if (orders.some((delivery) => delivery.status === 'Assigned')) return 'Assigned'
  return 'Pending assignment'
}

export function batchChildState(batch: DeliveryBatch, delivery: Delivery) {
  if (delivery.status === 'Completed') return 'Delivered'
  if (delivery.status === 'Cancelled') return 'Cancelled'
  if (delivery.batchId === batch.id && delivery.status === 'Assigned') return 'Published'
  if (delivery.status === 'In Transit') return 'In progress'
  return 'Pending'
}

export function nextBatchId(state: OperationsState) {
  const numbers = state.batches
    .map((batch) => Number(batch.id.replace(/\D/g, '')))
    .filter(Number.isFinite)
  return `BAT-${String(Math.max(0, ...numbers) + 1).padStart(4, '0')}`
}

export function batchOrderIdsFor(state: OperationsState, batchId: string) {
  return state.deliveries.filter((delivery) => delivery.batchId === batchId).map((delivery) => delivery.id)
}
