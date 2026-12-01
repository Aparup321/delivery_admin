import { useState } from 'react'
import { userCan } from '../domain/admin'
import { batchDispatchState, batchStatusFor, buildBatchRoute, getPartnerBatchEligibility, nextBatchOrder } from '../domain/batches'
import type { Delivery, DeliveryBatch, OperationsState } from '../domain/model'
import { Button, ConfirmDialog, Dialog, EmptyState, Icon, Panel, PanelHeading, StatusBadge, formatDate } from '../components/ui'
import { MapPreview, type MapPoint } from '../components/MapPreview'
import { useOperations } from '../state/OperationsProvider'

function ordersFor(data: OperationsState, batch: DeliveryBatch): Delivery[] {
  return batch.orderIds
    .map((id) => data.deliveries.find((delivery) => delivery.id === id))
    .filter((delivery): delivery is Delivery => Boolean(delivery))
}

function batchMapPoints(batch: DeliveryBatch, orders: Delivery[]): MapPoint[] {
  if (batch.route?.stops.length) {
    return batch.route.stops
      .filter((stop) => stop.location)
      .map((stop) => ({
        id: `${stop.sequence}-${stop.deliveryId}-${stop.type}`,
        label: `${stop.sequence}. ${stop.type === 'pickup' ? 'Pickup' : 'Drop'} · ${stop.deliveryId}`,
        latitude: stop.location!.latitude,
        longitude: stop.location!.longitude,
        kind: stop.type,
      }))
  }
  return orders.flatMap((order) => [
    ...(order.pickupLocation ? [{ id: `${order.id}-pickup`, label: `${order.id} pickup`, latitude: order.pickupLocation.latitude, longitude: order.pickupLocation.longitude, kind: 'pickup' as const }] : []),
    ...(order.dropLocation ? [{ id: `${order.id}-drop`, label: `${order.id} drop`, latitude: order.dropLocation.latitude, longitude: order.dropLocation.longitude, kind: 'drop' as const }] : []),
  ])
}

export function BatchDetailPage({ data, open, batchId }: { data: OperationsState; open: (path: string) => void; batchId: string }) {
  const { frame, dispatch } = useOperations()
  const batch = data.batches.find((item) => item.id === batchId)
  const [partnerDialog, setPartnerDialog] = useState(false)
  const [partnerId, setPartnerId] = useState('')
  const [reason, setReason] = useState('')
  const [cancelOpen, setCancelOpen] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<string | null>(null)

  if (!batch) {
    return <Panel><EmptyState title="Batch not found" detail="This batch is not in the shared workflow state." action={<Button onClick={() => open('/admin/batches')}>Back to batches</Button>} /></Panel>
  }

  const orders = ordersFor(data, batch)
  const status = batchStatusFor(batch, data.deliveries)
  const partner = batch.partnerId ? data.partners.find((item) => item.id === batch.partnerId) : undefined
  const currentOrder = orders.find((order) => order.id === batch.currentOrderId)
  const nextOrder = nextBatchOrder(batch, data.deliveries)
  const currentOrderActive = Boolean(currentOrder && currentOrder.status !== 'Completed' && currentOrder.status !== 'Cancelled')
  const route = batch.route ?? buildBatchRoute(orders)
  const canAssign = userCan(frame.data.user, 'assignment')
  const canManage = userCan(frame.data.user, 'delivery-management')
  const terminal = status === 'Completed' || status === 'Cancelled'
  const partnerRows = data.partners.map((candidate) => ({
    partner: candidate,
    ...getPartnerBatchEligibility(data, candidate, orders),
  }))
  const selectedPartner = partnerRows.find((row) => row.partner.id === partnerId)
  const completedCount = orders.filter((order) => order.status === 'Completed').length
  const cancelledCount = orders.filter((order) => order.status === 'Cancelled').length

  function openPartnerDialog() {
    setPartnerId(batch?.partnerId ?? '')
    setReason('')
    setPartnerDialog(true)
  }

  function confirmPartner() {
    if (!batch || !selectedPartner?.eligible) return
    if (batch.partnerId) {
      if (reason.trim().length < 4) return
      dispatch({ type: 'batch.reassign', batchId: batch.id, partnerId: selectedPartner.partner.id, reason: reason.trim() })
    } else {
      dispatch({ type: 'batch.assign', batchId: batch.id, partnerId: selectedPartner.partner.id, reason: reason.trim() || 'Batch assigned from the batch detail screen.' })
    }
    setPartnerDialog(false)
  }

  return <div className="page-stack batch-detail-page">
    <div className="detail-action-bar">
      <div className="detail-state"><span className="record-id-large">{batch.id}</span><StatusBadge status={status} /><span className="created-label">Created {formatDate(batch.createdAt)} by {batch.createdBy}</span></div>
      <div className="detail-actions">
        {!terminal && <Button size="small" variant="secondary" disabled={!canAssign} title={canAssign ? undefined : 'Assignment access required'} onClick={openPartnerDialog}><Icon name="partners" size={15} />{batch.partnerId ? 'Reassign partner' : 'Assign partner'}</Button>}
        {!terminal && batch.partnerId && nextOrder && !currentOrderActive && <Button size="small" variant="quiet" disabled={!canAssign} onClick={() => dispatch({ type: 'batch.dispatch-next', batchId: batch.id })}><Icon name="route" size={15} />Dispatch next order</Button>}
        {!terminal && <Button size="small" variant="danger" disabled={!canManage} onClick={() => setCancelOpen(true)}><Icon name="close" size={15} />Cancel batch</Button>}
        <Button size="small" variant="quiet" onClick={() => open('/admin/batches')}><Icon name="arrow" size={14} className="icon-flip" />All batches</Button>
      </div>
    </div>

    <div className="batch-summary-strip">
      <span><Icon name="deliveries" size={15} /><b>{orders.length}</b> orders</span><i />
      <span><Icon name="check-circle" size={15} /><b>{completedCount}</b> delivered</span><i />
      <span><Icon name="alert" size={15} /><b>{cancelledCount}</b> cancelled</span><i />
      <span><Icon name="partners" size={15} />{partner ? `${partner.name} · ${partner.id}` : 'No partner assigned'}</span><i />
      <span><Icon name="route" size={15} />{route.totalDistanceKm} km · {route.totalDurationMinutes} min</span>
    </div>

    <div className="batch-detail-grid">
      <div className="batch-detail-main">
        <Panel>
          <PanelHeading title="Orders in this batch" detail="Each order keeps its own status, assignment, milestones, and delivery OTP." />
          <div className="table-scroll"><table className="data-table batch-order-table"><thead><tr><th>#</th><th>Order</th><th>Status</th><th>Dispatch</th><th>OTP</th><th>Window</th><th aria-label="Actions" /></tr></thead><tbody>
            {orders.map((order, index) => {
              const assignment = order.assignmentId ? data.assignments.find((item) => item.id === order.assignmentId && item.status === 'Active') : undefined
              const dispatchState = batchDispatchState(batch, order)
              const canRemove = dispatchState === 'Queued' && !terminal && canManage
              return <tr key={order.id}>
                <td><strong>{order.batchSequence ?? index + 1}</strong></td>
                <td><button className="record-id" onClick={() => open(`/admin/deliveries/${order.id}`)}>{order.id}</button><small className="cell-subtext">{order.pickup} <Icon name="arrow" size={12} /> {order.drop}</small></td>
                <td><StatusBadge status={order.status} />{order.cancelledByPartner && <small className="cell-subtext">Partner cancelled</small>}</td>
                <td><StatusBadge status={dispatchState} />{batch.currentOrderId === order.id && <small className="cell-subtext">Current order</small>}</td>
                <td>{assignment?.dropOtp ? <span className="batch-otp-issued"><Icon name="shield" size={13} />Issued</span> : <span className="muted-text">—</span>}</td>
                <td>{formatDate(order.scheduledStart, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                <td>{canRemove ? <Button size="small" variant="quiet" onClick={() => setRemoveTarget(order.id)}>Remove</Button> : <span className="muted-text">—</span>}</td>
              </tr>
            })}
          </tbody></table></div>
        </Panel>

        <Panel>
          <PanelHeading title="Batch activity" detail="Administrator and system actions for this batch." />
          <div className="batch-event-list">{batch.events.slice().sort((left, right) => right.at.localeCompare(left.at)).map((event) => <div key={event.id} className="batch-event"><span className="batch-event-icon"><Icon name={event.type.includes('cancelled') ? 'alert' : event.type.includes('completed') ? 'check-circle' : event.type.includes('assigned') ? 'partners' : 'route'} size={15} /></span><span><strong>{event.type}</strong><small>{event.detail}</small><small>{event.actor} · {formatDate(event.at)}{event.reason ? ` · ${event.reason}` : ''}</small></span></div>)}{batch.events.length === 0 && <p className="muted-copy">No batch events recorded yet.</p>}</div>
        </Panel>
      </div>

      <aside className="batch-detail-side">
        <Panel>
          <PanelHeading title="Partner" detail={partner ? 'Assigned delivery partner' : 'Waiting for assignment'} />
          {partner ? <div className="batch-partner-card"><span className="profile-large-avatar">{partner.name.split(' ').map((part) => part[0]).join('').replace('.', '')}</span><div><strong>{partner.name}</strong><small>{partner.id} · {partner.vehicle}</small><StatusBadge status={partner.availability} /><small>Capacity {partner.maxActiveOrders ?? 3} orders per batch</small></div></div> : <EmptyState title="No partner assigned" detail="Assign an eligible partner to start sequential dispatch." action={!terminal && canAssign ? <Button variant="primary" onClick={openPartnerDialog}>Assign partner</Button> : undefined} />}
          {partner && <div className="batch-partner-facts"><div><span>Assigned</span><strong>{formatDate(batch.assignedAt)}</strong></div><div><span>Accepted</span><strong>{formatDate(batch.acceptedAt)}</strong></div><div><span>Completed</span><strong>{formatDate(batch.completedAt)}</strong></div><div><span>Capacity</span><strong>{batch.capacity} orders</strong></div><div><span>Current order</span><strong>{currentOrder?.id ?? 'None'}</strong></div><div><span>Next queued</span><strong>{nextOrder?.id ?? 'None'}</strong></div></div>}
        </Panel>

        <Panel>
          <PanelHeading title="Planned route" detail={`${route.provider} · ${route.stops.length} stops`} />
          <div className="batch-route-metrics"><div><span>Distance</span><strong>{route.totalDistanceKm} km</strong></div><div><span>Duration</span><strong>{route.totalDurationMinutes} min</strong></div><div><span>Pickup spread</span><strong>{route.pickupSpreadKm} km</strong></div><div><span>Drop spread</span><strong>{route.dropSpreadKm} km</strong></div><div><span>Detour</span><strong>{route.detourPercent}%</strong></div><div><span>Calculated</span><strong>{formatDate(route.calculatedAt)}</strong></div></div>
          {route.warnings.length > 0 && <div className="batch-route-warnings">{route.warnings.map((warning) => <span key={warning}><Icon name="alert" size={14} />{warning}</span>)}</div>}
          <MapPreview points={batchMapPoints(batch, orders)} ariaLabel={`Planned route for ${batch.id}`} />
          <div className="batch-stop-list">{route.stops.map((stop) => <div key={`${stop.sequence}-${stop.deliveryId}-${stop.type}`} className={`batch-stop batch-stop-${stop.type}`}><b>{stop.sequence}</b><span><strong>{stop.type === 'pickup' ? 'Pickup' : 'Drop'} · {stop.deliveryId}</strong><small>{stop.label}</small><small>{stop.completedAt ? `Completed ${formatDate(stop.completedAt)}` : stop.scheduledAt ? `Planned ${formatDate(stop.scheduledAt)}` : 'No time recorded'}</small></span></div>)}</div>
        </Panel>
      </aside>
    </div>

    {partnerDialog && <Dialog title={batch.partnerId ? `Reassign ${batch.id}` : `Assign ${batch.id}`} onClose={() => setPartnerDialog(false)} wide>
      <p className="dialog-description">Only partners with available presence, valid documents, compatible vehicles, service-area coverage, and enough batch capacity can be selected.</p>
      <div className="batch-partner-options">{partnerRows.map(({ partner: candidate, eligible, reasons, capacity, activeOrderCount }) => <label key={candidate.id} className={`batch-partner-option ${partnerId === candidate.id ? 'selected' : ''} ${!eligible ? 'ineligible' : ''}`}>
        <input type="radio" name="batch-detail-partner" checked={partnerId === candidate.id} disabled={!eligible} onChange={() => setPartnerId(candidate.id)} />
        <span className="batch-partner-copy"><strong>{candidate.name}</strong><small>{candidate.id} · {candidate.vehicle} · {candidate.availability}</small><small>{candidate.serviceAreas.slice(0, 2).join(', ') || 'No service area'} · capacity {capacity} · active {activeOrderCount}</small>{reasons.length > 0 && <em>{reasons.slice(0, 3).join(' · ')}</em>}</span>
      </label>)}</div>
      {batch.partnerId && <label className="field-label">Reassignment reason (required)<textarea rows={3} maxLength={240} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why the batch is moving to another partner" /></label>}
      <div className="dialog-actions"><Button onClick={() => setPartnerDialog(false)}>Cancel</Button><Button variant="primary" disabled={!selectedPartner?.eligible || (Boolean(batch.partnerId) && reason.trim().length < 4)} onClick={confirmPartner}>{batch.partnerId ? 'Reassign batch' : 'Assign batch'}</Button></div>
    </Dialog>}

    {cancelOpen && <ConfirmDialog title={`Cancel ${batch.id}?`} detail="The current and queued orders are cancelled. Orders that are already delivered stay completed and are not changed." reasonLabel="Cancellation reason" confirmLabel="Cancel batch" danger onCancel={() => setCancelOpen(false)} onConfirm={(value) => { dispatch({ type: 'batch.cancel', batchId: batch.id, reason: value.trim() || 'Batch cancelled by the administrator.' }); setCancelOpen(false) }} />}
    {removeTarget && <ConfirmDialog title={`Remove ${removeTarget} from ${batch.id}?`} detail="The order stays in the delivery queue and can be batched again later. This does not cancel the order." reasonLabel="Removal reason" confirmLabel="Remove order" onCancel={() => setRemoveTarget(null)} onConfirm={(value) => { dispatch({ type: 'batch.remove-order', batchId: batch.id, orderId: removeTarget, reason: value.trim() || 'Removed from batch by the administrator.' }); setRemoveTarget(null) }} />}
  </div>
}
