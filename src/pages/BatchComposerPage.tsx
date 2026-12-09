import { useEffect, useMemo, useState } from 'react'
import { userCan } from '../domain/admin'
import { buildManualBatchRoute, getBatchGrouping, getBatchOrderEligibility, getPartnerBatchEligibility, MAX_BATCH_ORDERS, nextBatchId } from '../domain/batches'
import type { Delivery, OperationsState } from '../domain/model'
import { serviceAreaCoordinate } from '../domain/serviceAreas'
import { Button, EmptyState, Icon, Panel, PanelHeading, formatDate } from '../components/ui'
import { MapPreview, type MapPoint } from '../components/MapPreview'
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

export function BatchComposerPage({ data, open, initialOrderIds }: { data: OperationsState; open: (path: string) => void; initialOrderIds: string[] }) {
  const { frame, dispatch } = useOperations()
  const [selectedIds, setSelectedIds] = useState<string[]>(() => [...new Set(initialOrderIds)].filter((id) => data.deliveries.some((delivery) => delivery.id === id)))
  const [query, setQuery] = useState('')
  const [partnerId, setPartnerId] = useState('')
  const [routeConfirmed, setRouteConfirmed] = useState(false)
  const canCreate = userCan(frame.data.user, 'delivery-management')
  const canAssign = userCan(frame.data.user, 'assignment')

  useEffect(() => {
    setRouteConfirmed(false)
  }, [selectedIds])

  const selectedDeliveries = useMemo(() => selectedIds
    .map((id) => data.deliveries.find((delivery) => delivery.id === id))
    .filter((delivery): delivery is Delivery => Boolean(delivery)), [data.deliveries, selectedIds])
  const grouping = useMemo(() => getBatchGrouping(selectedDeliveries, routeConfirmed), [selectedDeliveries, routeConfirmed])
  const orderRows = useMemo(() => data.deliveries
    .map((delivery) => ({ delivery, eligibility: getBatchOrderEligibility(data, delivery) }))
    .filter(({ delivery }) => (delivery.status !== 'Completed' && delivery.status !== 'Cancelled') || selectedIds.includes(delivery.id))
    .filter(({ delivery }) => !query.trim() || `${delivery.id} ${delivery.pickup} ${delivery.drop} ${delivery.pickupPincode ?? ''} ${delivery.dropPincode ?? ''} ${delivery.status}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((left, right) => Number(right.eligibility.eligible) - Number(left.eligibility.eligible) || left.delivery.id.localeCompare(right.delivery.id)), [data, query, selectedIds])
  const partnerRows = useMemo(() => data.partners.map((partner) => ({ partner, ...getPartnerBatchEligibility(data, partner, selectedDeliveries) })), [data, selectedDeliveries])
  const selectedPartner = partnerRows.find((row) => row.partner.id === partnerId)
  const invalidSelected = selectedDeliveries.filter((delivery) => !getBatchOrderEligibility(data, delivery).eligible)

  function toggleOrder(id: string) {
    setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
  }

  function moveOrder(id: string, direction: -1 | 1) {
    setSelectedIds((current) => {
      const index = current.indexOf(id)
      const next = index + direction
      if (index < 0 || next < 0 || next >= current.length) return current
      const copy = [...current]
      ;[copy[index], copy[next]] = [copy[next], copy[index]]
      return copy
    })
  }

  function createBatch() {
    if (!canCreate || !grouping.eligible || invalidSelected.length > 0) return
    if (partnerId && (!canAssign || !selectedPartner?.eligible)) return
    const batchId = nextBatchId(data)
    dispatch({
      type: 'batch.create',
      batchId,
      orderIds: selectedIds,
      partnerId: partnerId || null,
      routeConfirmed,
      route: buildManualBatchRoute(selectedDeliveries),
      reason: `Batch created from operator-selected orders (${grouping.rule}).`,
    })
    open(`/admin/batches/${batchId}`)
  }

  return <div className="batch-composer-layout">
    <div className="batch-composer-main">
      <Panel className="records-panel">
        <PanelHeading title="Select orders" detail="Choose 2–3 unassigned deliveries that match by pickup pincode, drop pincode, or an operator-confirmed route." action={<span className="batch-selected-count">{selectedDeliveries.length}/{MAX_BATCH_ORDERS} selected</span>} />
        <div className="filter-toolbar"><label className="search-control"><Icon name="search" size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search order, area, pincode, or status" aria-label="Search orders for batch" /></label></div>
        <div className="batch-order-picker">{orderRows.map(({ delivery, eligibility }) => {
          const selected = selectedIds.includes(delivery.id)
          return <label key={delivery.id} className={`batch-order-option ${selected ? 'selected' : ''} ${!eligibility.eligible ? 'ineligible' : ''}`}>
            <input type="checkbox" checked={selected} disabled={!eligibility.eligible && !selected} onChange={() => toggleOrder(delivery.id)} />
            <span className="batch-order-copy"><strong>{delivery.id}</strong><span>{delivery.pickup}<Icon name="arrow" size={12} />{delivery.drop}</span><small>{delivery.status} · {delivery.packageSize} · {formatDate(delivery.scheduledStart, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small><small>Pincode: {delivery.pickupPincode || '—'} → {delivery.dropPincode || '—'}</small>{eligibility.reasons.length > 0 && <em>{eligibility.reasons.slice(0, 2).join(' · ')}</em>}{eligibility.warnings.length > 0 && <em className="batch-warning-text">{eligibility.warnings[0]}</em>}</span>
          </label>
        })}{orderRows.length === 0 && <EmptyState title="No matching orders" detail="Change the search or add an unassigned delivery first." />}</div>
      </Panel>
    </div>
    <aside className="batch-composer-side">
      <Panel>
        <PanelHeading title="Review batch" detail="No route optimisation or travel-time estimate is applied. Confirm the order and the map yourself." />
        {selectedDeliveries.length < 2 && <EmptyState title="Select at least two orders" detail="The pincode match, map preview, and proposed batch sequence appear here." />}
        {selectedDeliveries.length >= 2 && <>
          <div className={`soft-notice ${grouping.eligible ? '' : 'error-notice'}`}><Icon name={grouping.eligible ? 'check-circle' : 'alert'} size={15} /><span><strong>{grouping.rule}</strong>{grouping.pickupPincode ? ` · Pickup ${grouping.pickupPincode}` : ''}{grouping.dropPincode ? ` · Drop ${grouping.dropPincode}` : ''}{!grouping.eligible && grouping.reasons.length > 0 ? ` — ${grouping.reasons[0]}` : ''}</span></div>
          {grouping.warnings.map((warning) => <div key={warning} className="notification-history-note"><Icon name="info" size={14} />{warning}</div>)}
          <div className="batch-route-summary">
            <div className="batch-route-metrics"><div><span>Pickup pincode</span><strong>{grouping.pickupPincode || 'Mixed / missing'}</strong></div><div><span>Drop pincode</span><strong>{grouping.dropPincode || 'Mixed / missing'}</strong></div><div><span>Order count</span><strong>{selectedDeliveries.length}</strong></div></div>
            <div className="batch-stop-list">{selectedDeliveries.map((delivery, index) => <div key={delivery.id} className="batch-stop"><b>{index + 1}</b><span><strong>{delivery.id}</strong><small>{delivery.pickup} ({delivery.pickupPincode || '—'}) → {delivery.drop} ({delivery.dropPincode || '—'})</small><span className="batch-sequence-controls"><Button size="small" variant="quiet" disabled={index === 0} onClick={() => moveOrder(delivery.id, -1)}>Up</Button><Button size="small" variant="quiet" disabled={index === selectedDeliveries.length - 1} onClick={() => moveOrder(delivery.id, 1)}>Down</Button></span></span></div>)}</div>
            <label className="batch-route-confirm"><input type="checkbox" checked={routeConfirmed} onChange={(event) => setRouteConfirmed(event.target.checked)} /><span>I reviewed the map and confirm these deliveries follow the same route.</span></label>
            <MapPreview points={routePoints(selectedDeliveries)} ariaLabel="Batch delivery map preview" />
          </div>
        </>}
      </Panel>
      <Panel>
        <PanelHeading title="Assign partner" detail="Optional at creation. A batch can be assigned later." />
        {selectedDeliveries.length < 2 && <EmptyState title="Select two or three orders" detail="Partner capacity is checked against the selected batch size." />}
        {selectedDeliveries.length >= 2 && <div className="batch-partner-options">{partnerRows.map(({ partner, eligible, reasons, capacity, activeOrderCount }) => <label key={partner.id} className={`batch-partner-option ${partnerId === partner.id ? 'selected' : ''} ${!eligible ? 'ineligible' : ''}`}>
          <input type="radio" name="batch-partner" value={partner.id} checked={partnerId === partner.id} disabled={!canAssign || !eligible} onChange={() => setPartnerId(partner.id)} />
          <span className="batch-partner-copy"><strong>{partner.name}</strong><small>{partner.id} · {partner.vehicle} · {partner.availability}</small><small>{partner.serviceAreas.slice(0, 2).join(', ') || 'No service area'} · capacity {capacity} · active {activeOrderCount}</small>{reasons.length > 0 && <em>{reasons.slice(0, 2).join(' · ')}</em>}</span>
        </label>)}</div>}
        {!canAssign && <div className="notification-history-note"><Icon name="lock" size={14} />Assignment access is required to choose a partner now. You can still create an unassigned batch.</div>}
        {invalidSelected.length > 0 && <div className="soft-notice error-notice"><Icon name="alert" size={15} /><span>{invalidSelected.length} selected order{invalidSelected.length === 1 ? '' : 's'} cannot be batched. Deselect them to continue.</span></div>}
        {!grouping.eligible && selectedDeliveries.length >= 2 && <div className="soft-notice error-notice"><Icon name="alert" size={15} /><span>{grouping.reasons.join(' ')}</span></div>}
        <div className="dialog-actions"><Button onClick={() => open('/admin/batches')}>Cancel</Button><Button variant="primary" disabled={!canCreate || !grouping.eligible || invalidSelected.length > 0 || selectedDeliveries.length > MAX_BATCH_ORDERS || (Boolean(partnerId) && (!canAssign || !selectedPartner?.eligible))} onClick={createBatch}><Icon name="plus" size={15} />Create batch</Button></div>
        <p className="batch-composer-note"><Icon name="info" size={14} />All child offers are published in one atomic commit with the same partner, batchId, batchSize and unique batchSequence. The partner app hides the group until every child matches batchSize.</p>
      </Panel>
    </aside>
  </div>
}
