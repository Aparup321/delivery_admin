import { useEffect, useMemo, useState } from 'react'
import { userCan } from '../domain/admin'
import { buildBatchRoute, getBatchOrderEligibility, getPartnerBatchEligibility, MAX_BATCH_ORDERS, nextBatchId } from '../domain/batches'
import type { BatchRoutePlan, Delivery, OperationsState } from '../domain/model'
import { serviceAreaCoordinate } from '../domain/serviceAreas'
import { Button, EmptyState, Icon, Panel, PanelHeading, formatDate } from '../components/ui'
import { MapPreview, type MapPoint } from '../components/MapPreview'
import { fetchBatchRoadRoute } from '../services/batchRouting'
import { useOperations } from '../state/OperationsProvider'

function routePoints(orders: Delivery[]): MapPoint[] {
  return orders.flatMap((order) => {
    const pickup = order.pickupLocation ?? serviceAreaCoordinate(order.pickup)
    const drop = order.dropLocation ?? serviceAreaCoordinate(order.drop)
    return [
      { id: `${order.id}-pickup`, label: `${order.id} pickup`, latitude: pickup.latitude, longitude: pickup.longitude, kind: 'pickup' as const },
      { id: `${order.id}-drop`, label: `${order.id} drop`, latitude: drop.latitude, longitude: drop.longitude, kind: 'drop' as const },
    ]
  })
}

function RouteSummary({ plan, loading }: { plan: BatchRoutePlan | null; loading: boolean }) {
  if (!plan) return <EmptyState title="Select at least two orders" detail="The batch route, stop sequence, and compatibility checks appear here." />
  return <div className="batch-route-summary">
    <div className="batch-route-metrics">
      <div><span>Total distance</span><strong>{plan.totalDistanceKm} km</strong></div>
      <div><span>Estimated time</span><strong>{plan.totalDurationMinutes} min</strong></div>
      <div><span>Pickup spread</span><strong>{plan.pickupSpreadKm} km</strong></div>
      <div><span>Drop spread</span><strong>{plan.dropSpreadKm} km</strong></div>
      <div><span>Detour</span><strong>{plan.detourPercent}%</strong></div>
      <div><span>Source</span><strong>{loading ? 'Checking OSRM…' : plan.provider}</strong></div>
    </div>
    {plan.warnings.length > 0 && <div className="batch-route-warnings">{plan.warnings.map((warning) => <span key={warning}><Icon name="alert" size={14} />{warning}</span>)}</div>}
    <div className="batch-stop-list">{plan.stops.map((stop) => <div key={`${stop.sequence}-${stop.deliveryId}-${stop.type}`} className={`batch-stop batch-stop-${stop.type}`}><b>{stop.sequence}</b><span><strong>{stop.type === 'pickup' ? 'Pickup' : 'Drop'} · {stop.deliveryId}</strong><small>{stop.label}</small></span></div>)}</div>
  </div>
}

export function BatchComposerPage({ data, open, initialOrderIds }: { data: OperationsState; open: (path: string) => void; initialOrderIds: string[] }) {
  const { frame, dispatch } = useOperations()
  const [selectedIds, setSelectedIds] = useState<string[]>(() => [...new Set(initialOrderIds)].filter((id) => data.deliveries.some((delivery) => delivery.id === id)))
  const [query, setQuery] = useState('')
  const [partnerId, setPartnerId] = useState('')
  const [roadPlan, setRoadPlan] = useState<BatchRoutePlan | null>(null)
  const [roadLoading, setRoadLoading] = useState(false)
  const canCreate = userCan(frame.data.user, 'delivery-management')
  const canAssign = userCan(frame.data.user, 'assignment')

  const selectedDeliveries = useMemo(() => data.deliveries.filter((delivery) => selectedIds.includes(delivery.id)), [data.deliveries, selectedIds])
  const fallbackRoute = useMemo(() => selectedDeliveries.length >= 2 ? buildBatchRoute(selectedDeliveries) : null, [selectedDeliveries])
  const routeKey = fallbackRoute?.stops.map((stop) => `${stop.sequence}:${stop.deliveryId}:${stop.type}`).join('|') ?? ''

  useEffect(() => {
    if (!fallbackRoute) {
      setRoadPlan(null)
      setRoadLoading(false)
      return
    }
    let active = true
    setRoadLoading(true)
    void fetchBatchRoadRoute(fallbackRoute.stops, fallbackRoute)
      .then((plan) => { if (active) setRoadPlan(plan) })
      .finally(() => { if (active) setRoadLoading(false) })
    return () => { active = false }
    // The route key captures the selected sequence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey])

  const displayRoute = roadPlan ?? fallbackRoute
  const orderRows = useMemo(() => data.deliveries
    .map((delivery) => ({ delivery, eligibility: getBatchOrderEligibility(data, delivery) }))
    .filter(({ delivery }) => (delivery.status !== 'Completed' && delivery.status !== 'Cancelled') || selectedIds.includes(delivery.id))
    .filter(({ delivery }) => !query.trim() || `${delivery.id} ${delivery.pickup} ${delivery.drop} ${delivery.status}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((left, right) => Number(right.eligibility.eligible) - Number(left.eligibility.eligible) || left.delivery.id.localeCompare(right.delivery.id)), [data, query, selectedIds])
  const partnerRows = useMemo(() => data.partners.map((partner) => ({ partner, ...getPartnerBatchEligibility(data, partner, selectedDeliveries) })), [data, selectedDeliveries])
  const selectedPartner = partnerRows.find((row) => row.partner.id === partnerId)
  const invalidSelected = selectedDeliveries.filter((delivery) => !getBatchOrderEligibility(data, delivery).eligible)

  function toggleOrder(id: string) {
    setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
  }

  function createBatch() {
    if (!canCreate || selectedDeliveries.length < 2 || selectedDeliveries.length > MAX_BATCH_ORDERS || invalidSelected.length > 0) return
    if (partnerId && (!canAssign || !selectedPartner?.eligible)) return
    const batchId = nextBatchId(data)
    dispatch({
      type: 'batch.create',
      batchId,
      orderIds: selectedIds,
      partnerId: partnerId || null,
      route: displayRoute ?? undefined,
      reason: 'Batch created from the batch composer.',
    })
    open(`/admin/batches/${batchId}`)
  }

  return <div className="batch-composer-layout">
    <div className="batch-composer-main">
      <Panel className="records-panel">
        <PanelHeading title="Select orders" detail="Only unassigned or pending orders with no active assignment can be batched." action={<span className="batch-selected-count">{selectedDeliveries.length}/{MAX_BATCH_ORDERS} selected</span>} />
        <div className="filter-toolbar"><label className="search-control"><Icon name="search" size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search order, pickup, drop, or status" aria-label="Search orders for batch" /></label></div>
        <div className="batch-order-picker">{orderRows.map(({ delivery, eligibility }) => {
          const selected = selectedIds.includes(delivery.id)
          return <label key={delivery.id} className={`batch-order-option ${selected ? 'selected' : ''} ${!eligibility.eligible ? 'ineligible' : ''}`}>
            <input type="checkbox" checked={selected} disabled={!eligibility.eligible && !selected} onChange={() => toggleOrder(delivery.id)} />
            <span className="batch-order-copy"><strong>{delivery.id}</strong><span>{delivery.pickup}<Icon name="arrow" size={12} />{delivery.drop}</span><small>{delivery.status} · {delivery.packageSize} · {formatDate(delivery.scheduledStart, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small>{eligibility.reasons.length > 0 && <em>{eligibility.reasons.slice(0, 2).join(' · ')}</em>}{eligibility.warnings.length > 0 && <em className="batch-warning-text">{eligibility.warnings[0]}</em>}</span>
          </label>
        })}{orderRows.length === 0 && <EmptyState title="No matching orders" detail="Change the search or add an unassigned delivery first." />}</div>
      </Panel>
    </div>
    <aside className="batch-composer-side">
      <Panel>
        <PanelHeading title="Route and compatibility" detail="OSRM road routing is used when available; otherwise the existing straight-line estimate is shown." />
        <RouteSummary plan={displayRoute} loading={roadLoading} />
        {displayRoute && <MapPreview points={routePoints(selectedDeliveries)} ariaLabel="Batch route preview" />}
      </Panel>
      <Panel>
        <PanelHeading title="Assign partner" detail="Optional at creation. A batch can be assigned later." />
        {selectedDeliveries.length < 2 && <EmptyState title="Select two or more orders" detail="Partner capacity is checked against the selected batch size." />}
        {selectedDeliveries.length >= 2 && <div className="batch-partner-options">{partnerRows.map(({ partner, eligible, reasons, capacity, activeOrderCount }) => <label key={partner.id} className={`batch-partner-option ${partnerId === partner.id ? 'selected' : ''} ${!eligible ? 'ineligible' : ''}`}>
          <input type="radio" name="batch-partner" value={partner.id} checked={partnerId === partner.id} disabled={!canAssign || !eligible} onChange={() => setPartnerId(partner.id)} />
          <span className="batch-partner-copy"><strong>{partner.name}</strong><small>{partner.id} · {partner.vehicle} · {partner.availability}</small><small>{partner.serviceAreas.slice(0, 2).join(', ') || 'No service area'} · capacity {capacity} · active {activeOrderCount}</small>{reasons.length > 0 && <em>{reasons.slice(0, 2).join(' · ')}</em>}</span>
        </label>)}</div>}
        {!canAssign && <div className="notification-history-note"><Icon name="lock" size={14} />Assignment access is required to choose a partner now. You can still create an unassigned batch.</div>}
        {invalidSelected.length > 0 && <div className="soft-notice error-notice"><Icon name="alert" size={15} /><span>{invalidSelected.length} selected order{invalidSelected.length === 1 ? '' : 's'} cannot be batched. Deselect them to continue.</span></div>}
        <div className="dialog-actions"><Button onClick={() => open('/admin/batches')}>Cancel</Button><Button variant="primary" disabled={!canCreate || selectedDeliveries.length < 2 || selectedDeliveries.length > MAX_BATCH_ORDERS || invalidSelected.length > 0 || (Boolean(partnerId) && (!canAssign || !selectedPartner?.eligible))} onClick={createBatch}><Icon name="plus" size={15} />Create batch</Button></div>
        <p className="batch-composer-note"><Icon name="info" size={14} />Orders are dispatched one at a time to keep the existing Partner App single-active-order workflow intact. Completing one order never completes the batch.</p>
      </Panel>
    </aside>
  </div>
}
