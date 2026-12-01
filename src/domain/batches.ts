import { coordinateDistanceKm, estimateEtaMinutes } from './estimates.ts'
import type {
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
export const MAX_BATCH_ORDERS = 10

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

function coordinateFor(delivery: Delivery, kind: 'pickup' | 'drop'): DeliveryLocation {
  return kind === 'pickup'
    ? delivery.pickupLocation ?? serviceAreaCoordinate(delivery.pickup)
    : delivery.dropLocation ?? serviceAreaCoordinate(delivery.drop)
}

function distanceBetween(left: DeliveryLocation, right: DeliveryLocation) {
  return coordinateDistanceKm(left, right)
}

function pairwiseSpread(deliveries: Delivery[], kind: 'pickup' | 'drop') {
  let spread = 0
  for (let left = 0; left < deliveries.length; left += 1) {
    for (let right = left + 1; right < deliveries.length; right += 1) {
      spread = Math.max(spread, distanceBetween(coordinateFor(deliveries[left], kind), coordinateFor(deliveries[right], kind)))
    }
  }
  return spread
}

function stopCompletedAt(delivery: Delivery, kind: 'pickup' | 'drop') {
  const milestone = kind === 'pickup' ? 'Picked Up' : 'Delivered'
  return delivery.milestones.find((item) => item.name === milestone)?.completedAt ?? null
}

/**
 * Builds a pickup-before-drop stop sequence using the same coordinate and ETA
 * helpers the console already uses for offers. The result is an estimate; the
 * batch UI can replace it with an OSRM road route when the routing service is
 * reachable.
 */
export function buildBatchRoute(deliveries: Delivery[], at = new Date().toISOString()): BatchRoutePlan {
  const orders = deliveries
  const remaining = orders.map((delivery) => ({
    delivery,
    pickupDone: false,
    dropDone: false,
  }))
  const stops: BatchStop[] = []
  const warnings: string[] = []
  let current: DeliveryLocation | null = null

  if (orders.some((delivery) => !delivery.pickupLocation || !delivery.dropLocation)) {
    warnings.push('Some orders have no stored map coordinates; service-area coordinates were used for the route estimate.')
  }

  while (remaining.some((entry) => !entry.dropDone)) {
    let best: { entry: typeof remaining[number]; kind: 'pickup' | 'drop'; location: DeliveryLocation; distance: number } | null = null
    for (const entry of remaining) {
      if (entry.dropDone) continue
      const kind: 'pickup' | 'drop' = entry.pickupDone ? 'drop' : 'pickup'
      const location: DeliveryLocation = coordinateFor(entry.delivery, kind)
      const distance: number = current ? distanceBetween(current, location) : 0
      if (!best || distance < best.distance) best = { entry, kind, location, distance }
    }
    if (!best) break
    const { entry, kind, location } = best
    const sequence = stops.length + 1
    stops.push({
      sequence,
      type: kind,
      deliveryId: entry.delivery.id,
      label: kind === 'pickup' ? entry.delivery.pickup : entry.delivery.drop,
      address: kind === 'pickup' ? entry.delivery.pickupAddress : entry.delivery.dropAddress,
      location,
      scheduledAt: kind === 'pickup' ? entry.delivery.scheduledStart : entry.delivery.scheduledEnd,
      completedAt: stopCompletedAt(entry.delivery, kind),
    })
    if (kind === 'pickup') entry.pickupDone = true
    else entry.dropDone = true
    current = location
  }

  let totalDistanceKm = 0
  let totalDurationMinutes = 0
  for (let index = 1; index < stops.length; index += 1) {
    const previous = stops[index - 1].location
    const next = stops[index].location
    if (!previous || !next) continue
    const leg = distanceBetween(previous, next)
    totalDistanceKm += leg
    totalDurationMinutes += estimateEtaMinutes(leg)
  }

  const directDistanceKm = orders.reduce((sum, delivery) => (
    sum + distanceBetween(coordinateFor(delivery, 'pickup'), coordinateFor(delivery, 'drop'))
  ), 0)
  const detourPercent = directDistanceKm > 0
    ? Math.max(0, Math.round(((totalDistanceKm - directDistanceKm) / directDistanceKm) * 100))
    : 0
  const pickupSpreadKm = pairwiseSpread(orders, 'pickup')
  const dropSpreadKm = pairwiseSpread(orders, 'drop')

  if (pickupSpreadKm > 8) warnings.push(`Pickup points are spread across ${pickupSpreadKm.toFixed(1)} km.`)
  if (dropSpreadKm > 12) warnings.push(`Drop points are spread across ${dropSpreadKm.toFixed(1)} km.`)
  if (detourPercent > 35) warnings.push(`The combined route is ${detourPercent}% longer than the individual trips.`)
  const windows = orders
    .map((delivery) => ({ start: Date.parse(delivery.scheduledStart), end: Date.parse(delivery.scheduledEnd) }))
    .filter((window) => Number.isFinite(window.start) && Number.isFinite(window.end))
  if (windows.length > 1) {
    const latestStart = Math.max(...windows.map((window) => window.start))
    const earliestEnd = Math.min(...windows.map((window) => window.end))
    if (latestStart > earliestEnd) warnings.push('The order delivery windows do not overlap.')
  }

  return {
    stops,
    totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
    totalDurationMinutes: Math.max(0, Math.round(totalDurationMinutes)),
    pickupSpreadKm: Math.round(pickupSpreadKm * 10) / 10,
    dropSpreadKm: Math.round(dropSpreadKm * 10) / 10,
    detourPercent,
    provider: 'Haversine fallback',
    calculatedAt: at,
    warnings,
  }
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
  if (!delivery.pickupLocation || !delivery.dropLocation) {
    warnings.push('Map coordinates are missing; service-area coordinates will be used.')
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

/** Partner checks for a whole batch, including the batch-size capacity. */
export function getPartnerBatchEligibility(
  state: OperationsState,
  partner: Partner,
  deliveries: Delivery[],
  now = Date.now(),
): BatchPartnerEligibility {
  const capacity = Math.max(1, partner.maxActiveOrders ?? DEFAULT_BATCH_CAPACITY)
  const reasons: string[] = []
  if (deliveries.length > capacity) {
    reasons.push(`Batch has ${deliveries.length} orders; ${partner.name} allows ${capacity}`)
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
    activeOrderCount: activeOrderCountForPartner(state, partner.id),
  }
}

export function nextBatchOrder(batch: DeliveryBatch, deliveries: Delivery[]) {
  for (const id of batch.orderIds) {
    const delivery = deliveries.find((item) => item.id === id)
    if (delivery
      && delivery.status !== 'Completed'
      && delivery.status !== 'Cancelled'
      && !delivery.assignmentId
      && delivery.id !== batch.currentOrderId) {
      return delivery
    }
  }
  return null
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
  if (cancelled > 0) return 'Pending assignment'
  return 'Pending assignment'
}

export function batchDispatchState(batch: DeliveryBatch, delivery: Delivery) {
  if (delivery.status === 'Completed') return 'Delivered'
  if (delivery.status === 'Cancelled') return 'Cancelled'
  if (batch.currentOrderId === delivery.id) return 'Dispatched'
  return 'Queued'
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
