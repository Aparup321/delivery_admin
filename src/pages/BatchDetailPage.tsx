import { useState } from 'react'
import { userCan } from '../domain/admin'
import { batchChildState, batchStatusFor, buildManualBatchRoute, getPartnerBatchEligibility } from '../domain/batches'
import type { Delivery, DeliveryBatch, OperationsState } from '../domain/model'
import { Button, ConfirmDialog, Dialog, EmptyState, Icon, Panel, PanelHeading, StatusBadge, formatDate } from '../components/ui'
import { MapPreview, type MapPoint } from '../components/MapPreview'
import { useOperations } from '../state/OperationsProvider'
import { useLiveDeliveries } from '../hooks/useLiveDeliveries'
import { hasFirebaseAdminSession } from '../services/firebaseAuth'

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
  const live = useLiveDeliveries(data.partnerApp, hasFirebaseAdminSession())
  const liveById = new Map(live.deliveries.map((delivery) => [delivery.id, delivery]))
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
  const route = batch.route ?? buildManualBatchRoute(orders)
  const canAssign = userCan(frame.data.user, 'assignment')
  const canManage = userCan(frame.data.user, 'delivery-management')
  const terminal = status === 'Completed' || status === 'Cancelled'
  const editableGroup = batch.status === 'Pending assignment' && !batch.partnerId
  const reassignBlocked = orders.some((order) => order.status === 'Completed'
    || order.status === 'Cancelled'
    || order.status === 'In Transit'
    || (order.liveStatus && !['assigned', 'rejected', 'cancelled'].includes(order.liveStatus)))
  // Reassignment is evaluated without the batch's own current assignments.
  const eligibilityData: OperationsState = batch.partnerId
    ? {
        ...data,
        assignments: data.assignments.map((assignment) => (
          assignment.status === 'Active' && batch.orderIds.includes(assignment.deliveryId)
            ? { ...assignment, status: 'Released' as const }
            : assignment
        )),
      }
    : data
  const partnerRows = data.partners.map((candidate) => ({
    partner: candidate,
    ...getPartnerBatchEligibility(eligibilityData, candidate, orders),
  }))
  const selectedPartner = partnerRows.find((row) => row.partner.id === partnerId)
  const completedCount = orders.filter((order) => order.status === 'Completed').length
  const cancelledCount = orders.filter((order) => order.status === 'Cancelled').length
  const pickupPincodes = [...new Set(orders.map((order) => order.pickupPincode).filter((value): value is string => Boolean(value)))]
  const dropPincodes = [...new Set(orders.map((order) => order.dropPincode).filter((value): value is string => Boolean(value)))]
  const pickupPincodeLabel = pickupPincodes.length === 1 ? pickupPincodes[0] : pickupPincodes.length ? 'Mixed' : 'Missing'
  const dropPincodeLabel = dropPincodes.length === 1 ? dropPincodes[0] : dropPincodes.length ? 'Mixed' : 'Missing'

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
        {!terminal && <Button size="small" variant="secondary" disabled={!canAssign || reassignBlocked} title={!canAssign ? 'Assignment access required' : reassignBlocked ? 'Reassignment is blocked after a child is accepted, started, completed or cancelled.' : undefined} onClick={openPartnerDialog}><Icon name="partners" size={15} />{batch.partnerId ? 'Reassign partner' : 'Assign partner'}</Button>}
        {!terminal && <Button size="small" variant="danger" disabled={!canManage} onClick={() => setCancelOpen(true)}><Icon name="close" size={15} />Cancel batch</Button>}
        <Button size="small" variant="quiet" onClick={() => open('/admin/batches')}><Icon name="arrow" size={14} className="icon-flip" />All batches</Button>
      </div>
    </div>

    <div className="batch-summary-strip">
      <span><Icon name="deliveries" size={15} /><b>{orders.length}</b> orders</span><i />
      <span><Icon name="check-circle" size={15} /><b>{completedCount}</b> delivered</span><i />
      <span><Icon name="alert" size={15} /><b>{cancelledCount}</b> cancelled</span><i />
      <span><Icon name="partners" size={15} />{partner ? `${partner.name} · ${partner.id}` : 'No partner assigned'}</span><i />
      <span><Icon name="route" size={15} />{batch.groupingRule}</span>
    </div>

    <div className="batch-detail-grid">
      <div className="batch-detail-main">
        <Panel>
          <PanelHeading title="Orders in this batch" detail="All children publish together. Each order keeps its own status, assignment, milestones, drop-off code and proof." />
          <div className="table-scroll"><table className="data-table batch-order-table"><thead><tr><th>#</th><th>Order</th><th>Status</th><th>Batch state</th><th>Drop-off code</th><th>Pincodes</th><th>Window</th><th aria-label="Actions" /></tr></thead><tbody>
            {orders.map((order, index) => {
              const assignment = order.assignmentId ? data.assignments.find((item) => item.id === order.assignmentId && item.status === 'Active') : undefined
              const liveChild = liveById.get(order.id)
              const legacyCode = assignment?.dropOtp ?? liveChild?.dropOtp ?? null
              const legacyAdminCode = order.buyerOtpSource === 'admin' ? order.buyerOtp ?? null : null
              const childState = batchChildState(batch, order)
              const canRemove = editableGroup && canManage
              return <tr key={order.id}>
                <td><strong>{order.batchSequence ?? index + 1}</strong></td>
                <td><button className="record-id" onClick={() => open(`/admin/deliveries/${order.id}`)}>{order.id}</button><small className="cell-subtext">{order.pickup} <Icon name="arrow" size={12} /> {order.drop}</small></td>
                <td><StatusBadge status={order.status} />{order.cancelledByPartner && <small className="cell-subtext">Partner cancelled</small>}</td>
                <td><StatusBadge status={childState} />{order.publicationStatus && <small className={`publish-state publish-${order.publicationStatus.toLowerCase().replace(/\s+/g, '-')}`}>{order.publicationStatus}</small>}</td>
                <td>{legacyAdminCode ? <span className="batch-otp-issued" title="Legacy console-issued buyer code retained read-only"><Icon name="shield" size={13} />{legacyAdminCode}</span> : liveChild?.buyerOtp ? <span className="batch-otp-issued"><Icon name="shield" size={13} />Buyer code issued</span> : legacyCode ? <span className="batch-otp-issued" title="Legacy admin-issued code"><Icon name="shield" size={13} />Legacy code</span> : assignment ? <span className="muted-text">Backend issues on accept</span> : <span className="muted-text">—</span>}</td>
                <td><small>{order.pickupPincode || '—'} → {order.dropPincode || '—'}</small></td>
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
          {partner ? <div className="batch-partner-card"><span className="profile-large-avatar">{partner.name.split(' ').map((part) => part[0]).join('').replace('.', '')}</span><div><strong>{partner.name}</strong><small>{partner.id} · {partner.vehicle}</small><StatusBadge status={partner.availability} /><small>Capacity {batch.capacity} orders per batch</small></div></div> : <EmptyState title="No partner assigned" detail="Assign an eligible partner to publish the whole group atomically." action={!terminal && canAssign ? <Button variant="primary" onClick={openPartnerDialog}>Assign partner</Button> : undefined} />}
          {partner && <div className="batch-partner-facts"><div><span>Assigned</span><strong>{formatDate(batch.assignedAt)}</strong></div><div><span>Accepted</span><strong>{formatDate(batch.acceptedAt)}</strong></div><div><span>Completed</span><strong>{formatDate(batch.completedAt)}</strong></div><div><span>Offer expires</span><strong>{formatDate(batch.offerExpiresAt)}</strong></div><div><span>Capacity</span><strong>{batch.capacity} orders</strong></div><div><span>Grouping</span><strong>{batch.groupingRule}</strong></div></div>}
        </Panel>

        <Panel>
          <PanelHeading title="Batch order and map" detail="Operator-selected order; no route optimisation or travel-time estimate." />
          <div className="batch-route-metrics"><div><span>Pickup pincode</span><strong>{pickupPincodeLabel}</strong></div><div><span>Drop pincode</span><strong>{dropPincodeLabel}</strong></div><div><span>Route confirmation</span><strong>{batch.routeConfirmed ? 'Confirmed' : 'Pincode match'}</strong></div><div><span>Child count</span><strong>{orders.length} / {batch.capacity}</strong></div><div><span>Created</span><strong>{formatDate(batch.createdAt)}</strong></div><div><span>Updated</span><strong>{formatDate(batch.updatedAt)}</strong></div></div>
          {route.warnings.length > 0 && <div className="batch-route-warnings">{route.warnings.map((warning) => <span key={warning}><Icon name="info" size={14} />{warning}</span>)}</div>}
          <MapPreview points={batchMapPoints(batch, orders)} ariaLabel={`Batch map for ${batch.id}`} />
          <div className="batch-stop-list">{orders.map((order, index) => <div key={order.id} className="batch-stop"><b>{order.batchSequence ?? index + 1}</b><span><strong>{order.id}</strong><small>{order.pickup} ({order.pickupPincode || '—'}) → {order.drop} ({order.dropPincode || '—'})</small><small>{order.status}{order.liveStatus ? ` · ${order.liveStatus}` : ''}</small></span></div>)}</div>
        </Panel>
      </aside>
    </div>

    {partnerDialog && <Dialog title={batch.partnerId ? `Reassign ${batch.id}` : `Assign ${batch.id}`} onClose={() => setPartnerDialog(false)} wide>
      <p className="dialog-description">The whole group is published in one atomic commit. The partner must be eligible for every child and cannot already have another active batch.</p>
      <div className="batch-partner-options">{partnerRows.map(({ partner: candidate, eligible, reasons, capacity, activeOrderCount }) => <label key={candidate.id} className={`batch-partner-option ${partnerId === candidate.id ? 'selected' : ''} ${!eligible ? 'ineligible' : ''}`}>
        <input type="radio" name="batch-detail-partner" checked={partnerId === candidate.id} disabled={!eligible} onChange={() => setPartnerId(candidate.id)} />
        <span className="batch-partner-copy"><strong>{candidate.name}</strong><small>{candidate.id} · {candidate.vehicle} · {candidate.availability}</small><small>{candidate.serviceAreas.slice(0, 2).join(', ') || 'No service area'} · capacity {capacity} · active {activeOrderCount}</small>{reasons.length > 0 && <em>{reasons.slice(0, 3).join(' · ')}</em>}</span>
      </label>)}</div>
      {batch.partnerId && <label className="field-label">Reassignment reason (required)<textarea rows={3} maxLength={240} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why the batch is moving to another partner" /></label>}
      <div className="dialog-actions"><Button onClick={() => setPartnerDialog(false)}>Cancel</Button><Button variant="primary" disabled={!selectedPartner?.eligible || (Boolean(batch.partnerId) && reason.trim().length < 4)} onClick={confirmPartner}>{batch.partnerId ? 'Reassign batch' : 'Assign batch'}</Button></div>
    </Dialog>}

    {cancelOpen && <ConfirmDialog title={`Cancel ${batch.id}?`} detail="Every open child is cancelled together. Children that are already delivered stay completed and are not changed." reasonLabel="Cancellation reason" confirmLabel="Cancel batch" danger onCancel={() => setCancelOpen(false)} onConfirm={(value) => { dispatch({ type: 'batch.cancel', batchId: batch.id, reason: value.trim() || 'Batch cancelled by the administrator.' }); setCancelOpen(false) }} />}
    {removeTarget && <ConfirmDialog title={`Remove ${removeTarget} from ${batch.id}?`} detail="The order stays in the delivery queue and can be batched again later. This does not cancel the order." reasonLabel="Removal reason" confirmLabel="Remove order" onCancel={() => setRemoveTarget(null)} onConfirm={(value) => { dispatch({ type: 'batch.remove-order', batchId: batch.id, orderId: removeTarget, reason: value.trim() || 'Removed from batch by the administrator.' }); setRemoveTarget(null) }} />}
  </div>
}
