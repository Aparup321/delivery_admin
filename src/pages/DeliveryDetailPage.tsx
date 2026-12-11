import { useEffect, useMemo, useState } from 'react'
import { userCan } from '../domain/admin'
import { DELIVERY_MILESTONES, type Delivery, type OperationsState } from '../domain/model'
import { hasServiceAreaCoordinate, serviceAreaCoordinate } from '../domain/serviceAreas'
import { deliveryPaymentAmount, deliveryPaymentLabel, canAssignDelivery } from '../domain/operations'
import { MapPreview } from '../components/MapPreview'
import { Button, ConfirmDialog, formatDate, Icon, Panel, PanelHeading, StatusBadge } from '../components/ui'
import { useOperations } from '../state/OperationsProvider'
import { useLiveDeliveries } from '../hooks/useLiveDeliveries'
import { useDeliveryGateway } from '../hooks/useDeliveryGateway'
import { resolveBackendJob } from '../services/deliveryGateway'
import type { DeliveryJob } from '../services/deliveryBackend'
import { hasFirebaseAdminSession } from '../services/firebaseAuth'

interface Props {
  data: OperationsState
  delivery: Delivery
  open: (path: string) => void
}

function timeLeft(expiresAt: string, now: number) {
  const remaining = Math.max(0, new Date(expiresAt).getTime() - now)
  const minutes = Math.floor(remaining / 60_000)
  const seconds = Math.floor(remaining % 60_000 / 1_000)
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function DeliveryDetailPage({ data, delivery, open }: Props) {
  const { frame, dispatch, retryPartnerAppWrites } = useOperations()
  const live = useLiveDeliveries(data.partnerApp, hasFirebaseAdminSession())
  const liveDelivery = live.deliveries.find((item) => item.id === delivery.id || item.displayId.replace(/^#/, '') === delivery.id)
  const [dialog, setDialog] = useState<'cancel' | 'delay' | 'resolve' | string | null>(null)
  const [codeCopied, setCodeCopied] = useState(false)
  const [now, setNow] = useState(Date.now())
  const gateway = useDeliveryGateway()
  const [backendJob, setBackendJob] = useState<DeliveryJob | null>(null)
  const [backendJobState, setBackendJobState] = useState<'idle' | 'loading' | 'loaded' | 'unmapped'>('idle')
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!gateway.live || !gateway.client) {
      setBackendJob(null)
      setBackendJobState('idle')
      return
    }
    let active = true
    setBackendJobState('loading')
    void resolveBackendJob(gateway.client, delivery.id).then((job) => {
      if (!active) return
      setBackendJob(job)
      setBackendJobState(job ? 'loaded' : 'unmapped')
    })
    return () => { active = false }
  }, [delivery.id, gateway.client, gateway.live])

  const history = data.assignments.filter((assignment) => assignment.deliveryId === delivery.id).sort((a, b) => b.assignedAt.localeCompare(a.assignedAt))
  const currentAssignment = history.find((assignment) => assignment.status === 'Active')
  const legacyDropCode = currentAssignment?.dropOtp ?? liveDelivery?.dropOtp ?? null
  // Only codes issued by the retired console workflow are retained. New codes
  // are minted by the DELIVERY backend on partner acceptance and shown to the
  // buyer; the console never displays a plaintext backend code.
  const legacyBuyerCode = delivery.buyerOtpSource === 'admin' ? delivery.buyerOtp ?? null : null
  const assignedPartner = currentAssignment ? data.partners.find((partner) => partner.id === currentAssignment.partnerId) : undefined
  const offers = data.offers.filter((offer) => offer.deliveryId === delivery.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const backendOffer = backendJob
    ? (backendJob.offers?.find((offer) => offer.id === backendJob.activeOfferId)
      ?? backendJob.offers?.find((offer) => offer.status === 'PUBLISHED')
      ?? null)
    : null
  const backendOfferExpired = Boolean(backendOffer?.expiresAt && new Date(backendOffer.expiresAt).getTime() <= now)
  const backendOfferDetail = backendOffer
    ? backendOffer.status === 'PUBLISHED'
      ? backendOfferExpired
        ? 'The backend offer is past its accept deadline; the server sweep will expire it.'
        : backendOffer.expiresAt
          ? `Partner accept timer ends ${formatDate(backendOffer.expiresAt)}.`
          : 'The backend offer is published without an expiry value.'
      : `Backend offer ${backendOffer.status.toLowerCase()}.`
    : 'No active backend offer.'
  const liveAccepts = Boolean(liveDelivery && !['assigned', 'rejected', 'cancelled'].includes(liveDelivery.nativeStatus))
  const localAccepts = Boolean(delivery.liveStatus && !['assigned', 'rejected', 'cancelled'].includes(delivery.liveStatus))
  const nextMilestone = delivery.milestones.findIndex((milestone) => !milestone.completedAt)
  const isTerminal = delivery.status === 'Completed' || delivery.status === 'Cancelled'
  const canReassign = canAssignDelivery(delivery) && !delivery.batchId
  const canOperate = userCan(frame.data.user, 'assignment')
  const canManage = userCan(frame.data.user, 'delivery-management')
  const partnerAccepted = Boolean(currentAssignment && (delivery.status === 'In Transit' || liveAccepts || localAccepts))
  const canRemovePartner = Boolean(currentAssignment && !partnerAccepted && delivery.status === 'Assigned' && canOperate && !isTerminal && !delivery.batchId)
  const paymentAmount = deliveryPaymentAmount(delivery)
  const mapRoute = useMemo(() => ({
    approximate: liveDelivery ? false : !hasServiceAreaCoordinate(delivery.pickup) || !hasServiceAreaCoordinate(delivery.drop),
    points: liveDelivery ? [
      { id: `${delivery.id}-pickup`, label: `Pickup · ${liveDelivery.pickup.name}`, latitude: liveDelivery.pickup.latitude, longitude: liveDelivery.pickup.longitude, kind: 'pickup' as const },
      { id: `${delivery.id}-drop`, label: `Drop · ${liveDelivery.destination.name}`, latitude: liveDelivery.destination.latitude, longitude: liveDelivery.destination.longitude, kind: 'drop' as const },
      ...(liveDelivery.currentLocation ? [{ id: `${delivery.id}-partner`, label: liveDelivery.partnerName, latitude: liveDelivery.currentLocation.latitude, longitude: liveDelivery.currentLocation.longitude, kind: 'partner' as const }] : []),
    ] : [
      { id: `${delivery.id}-pickup`, label: `Pickup · ${delivery.pickup}`, ...(delivery.pickupLocation ?? serviceAreaCoordinate(delivery.pickup)), kind: 'pickup' as const },
      { id: `${delivery.id}-drop`, label: `Drop · ${delivery.drop}`, ...(delivery.dropLocation ?? serviceAreaCoordinate(delivery.drop)), kind: 'drop' as const },
    ],
  }), [liveDelivery, delivery.id, delivery.pickup, delivery.drop])

  return <div className="page-stack detail-page">
    <div className="detail-action-bar">
      <div className="detail-state"><span className="record-id-large">{delivery.id}</span><StatusBadge status={liveDelivery?.status ?? delivery.status} />{liveDelivery && <span className="source-tag source-live"><i />Live delivery_app status</span>}<span className="created-label">Created {formatDate(delivery.createdAt)}</span></div>
      <div className="detail-actions"><Button size="small" variant="secondary" onClick={() => open(`/admin/deliveries/${delivery.id}/assign`)} disabled={!canOperate || !canReassign || partnerAccepted} title={partnerAccepted ? 'The partner has already accepted this delivery.' : !canReassign ? 'This delivery cannot be assigned.' : !canOperate ? 'Read-only operational access' : undefined}><Icon name="route" size={15} />{currentAssignment ? 'Reassign' : delivery.cancelledByPartner ? 'Reassign cancelled order' : 'Assign partner'}</Button>
        {canRemovePartner && <Button size="small" variant="quiet" onClick={() => setDialog('remove')}>Remove partner</Button>}
        {delivery.status === 'Delayed' ? <Button size="small" onClick={() => setDialog('resolve')} disabled={!canManage}>Resolve delay</Button> : <Button size="small" onClick={() => setDialog('delay')} disabled={!canManage || isTerminal}>Mark delayed</Button>}
        <Button size="small" variant="danger" onClick={() => setDialog('cancel')} disabled={!canManage || isTerminal}>Cancel delivery</Button>
      </div>
    </div>

    {delivery.publicationStatus && delivery.publicationStatus !== 'Published' && <div className={`soft-notice ${delivery.publicationStatus === 'Failed' ? 'error-notice' : ''}`}><Icon name={delivery.publicationStatus === 'Failed' ? 'alert' : 'info'} size={15} /><span>{delivery.publicationStatus === 'Not linked' ? 'This partner is not linked to delivery_app, so no order was sent.' : delivery.publicationStatus === 'Pending' ? 'Publishing this order to delivery_app…' : `Publishing failed${delivery.publishError ? `: ${delivery.publishError}` : '.'}`}</span>{delivery.publicationStatus === 'Failed' && <Button size="small" variant="quiet" onClick={retryPartnerAppWrites}>Retry publish</Button>}</div>}
    {delivery.status === 'Delayed' && <div className="exception-banner"><Icon name="alert" size={17} /><div><strong>Delivery delayed · underlying milestone preserved</strong><span>{delivery.delayReason || 'No reason recorded.'} · Current progress: {delivery.milestones.filter((item) => item.completedAt).length} of 6 milestones</span></div></div>}
    {delivery.cancelledByPartner && <div className="soft-notice"><Icon name="alert" size={15} /><span><strong>Partner cancelled this delivery.</strong>{delivery.cancellationReason ? ` ${delivery.cancellationReason}.` : ''} It is ready to be reassigned from the assignment screen.</span></div>}
    {currentAssignment && delivery.status === 'Assigned' && delivery.offerExpiresAt && new Date(delivery.offerExpiresAt).getTime() <= now && !partnerAccepted && <div className="soft-notice error-notice"><Icon name="clock" size={15} /><span><strong>Offer deadline has passed.</strong> The Partner App hides expired offers. Reassign the delivery or remove the partner to release it; automatic release requires the server-side offer sweep.</span></div>}
    {delivery.batchId && <div className="soft-notice"><Icon name="route" size={15} /><span><strong>Part of batch <button className="text-link" onClick={() => open(`/admin/batches/${delivery.batchId}`)}>{delivery.batchId}</button>.</strong>{delivery.batchSequence ? ` Planned stop ${delivery.batchSequence}.` : ''} The order keeps its own status, milestones, and buyer-provided drop-off code.</span></div>}
    {delivery.provenance && <div className="soft-notice provenance-notice"><Icon name="info" size={15} /><span><strong>Operator-entered job · not verified against NOMAD.</strong>{delivery.provenance.seller ? ` Seller: ${delivery.provenance.seller.name || 'not named'}${delivery.provenance.seller.phone ? ` · ${delivery.provenance.seller.phone}` : ''}.` : ''}{delivery.provenance.externalReference ? ` External reference: ${delivery.provenance.externalReference.displayId} (untrusted).` : ''}{delivery.provenance.verification ? ` Verified by ${delivery.provenance.verification.verifiedBy} via ${delivery.provenance.verification.method.replace(/_/g, ' ')} · ${delivery.provenance.verification.evidenceRef}.` : ' No operator verification reference is recorded.'}</span></div>}
    {legacyBuyerCode && <div className="soft-notice"><Icon name="shield" size={15} /><span><strong>Legacy admin-issued buyer code: <code>{legacyBuyerCode}</code></strong> Retained read-only for older records. New DELIVERY jobs mint the four-digit code on partner acceptance and reveal it to the buyer in their app; the console no longer issues plaintext codes.</span><Button size="small" variant="quiet" onClick={() => { void navigator.clipboard?.writeText(legacyBuyerCode).then(() => setCodeCopied(true)).catch(() => setCodeCopied(false)) }}>{codeCopied ? 'Copied' : 'Copy legacy code'}</Button></div>}
    {gateway.live && backendJob && <div className={`soft-notice ${backendOfferExpired ? 'error-notice' : ''}`}><Icon name={backendOfferExpired ? 'clock' : 'shield'} size={15} /><span><strong>DELIVERY backend · {backendJob.displayId} · {backendJob.status}.</strong> {backendOfferDetail} Buyer code {backendJob.deliveryCode.issued ? `issued${backendJob.deliveryCode.version ? ` · v${backendJob.deliveryCode.version}` : ''}` : 'not yet issued'}; the backend mints it when the partner accepts.</span></div>}
    {assignedPartner?.needsOperationalReview && <div className="exception-banner exception-review"><Icon name="shield" size={17} /><div><strong>Partner requires an operational review</strong><span>The partner’s availability changed while this assignment was active. Assignment history is preserved; review the operational handoff.</span></div></div>}

    <div className="detail-main-grid">
      <div className="detail-left-column">
        <Panel>
          <PanelHeading title="Delivery information" detail={delivery.publicationStatus === 'Published' ? 'Published DELIVERY record' : 'Admin record'} />
          <div className="detail-info-grid">
            <div className="detail-info-item"><span>Pickup</span><strong><Icon name="pin" size={15} />{delivery.pickup}</strong><small>{delivery.pickupAddress}{delivery.pickupPincode ? ` · ${delivery.pickupPincode}` : ''}</small></div>
            <div className="detail-info-item"><span>Drop</span><strong><Icon name="pin" size={15} />{delivery.drop}</strong><small>{delivery.dropAddress}{delivery.dropPincode ? ` · ${delivery.dropPincode}` : ''}</small></div>
            <div className="detail-info-item"><span>Package</span><strong><Icon name="deliveries" size={15} />{delivery.packageSize} · {delivery.estimatedWeightKg > 0 ? `${delivery.estimatedWeightKg.toFixed(1)} kg` : 'weight not provided'}</strong><small>Vehicle requirement: {delivery.vehicleRequirement}</small></div>
            <div className="detail-info-item"><span>Scheduled window</span><strong><Icon name="calendar" size={15} />{formatDate(delivery.scheduledStart)} — {formatDate(delivery.scheduledEnd)}</strong><small>Times are local schedule values</small></div>
            <div className="detail-info-item detail-instructions"><span>Special instructions</span><strong>{delivery.specialInstructions || 'No special instructions'}</strong><small>Customer details are shared only with the assigned partner.</small></div>
            {delivery.customerName || delivery.customerPhone ? <div className="detail-info-item"><span>Customer</span><strong>{delivery.customerName || 'Customer'}{delivery.customerPhone ? ` · ${delivery.customerPhone}` : ''}</strong><small>Contact shared with the assigned partner</small></div> : null}
            <div className="detail-info-item"><span>Payment</span><strong>{deliveryPaymentLabel(delivery)}</strong><small>{delivery.paymentMode === 'UPI' ? paymentAmount != null ? `UPI QR amount ₹${paymentAmount.toLocaleString('en-IN')} is generated in the partner app` : 'UPI order · no amount set for the QR' : delivery.paymentMode === 'Cash on delivery' ? paymentAmount != null ? `Partner collects ₹${paymentAmount.toLocaleString('en-IN')} in cash` : 'Cash on delivery · no collection amount set' : 'Prepaid order · no collection at handover'}</small></div>
            {delivery.customerUid ? <div className="detail-info-item"><span>Customer chat UID</span><strong>{delivery.customerUid}</strong><small>Customer can join deliveries/{delivery.id}/messages</small></div> : null}
          </div>
        </Panel>

        <Panel>
          <PanelHeading title="Route map" detail={liveDelivery ? 'Live delivery_app location' : 'OpenStreetMap preview · no live GPS'} />
          <MapPreview points={mapRoute.points} ariaLabel={`OpenStreetMap preview from ${delivery.pickup} to ${delivery.drop}`} followPointId={liveDelivery?.currentLocation ? `${delivery.id}-partner` : undefined} />
          <p className="osm-map-footnote"><Icon name="info" size={13} />Tiles are shared with delivery_app. {liveDelivery?.currentLocation?.updatedAt ? `Partner location updated ${formatDate(liveDelivery.currentLocation.updatedAt)}. ` : liveDelivery ? 'Partner location is not currently available. ' : ''}{mapRoute.approximate ? 'Some area coordinates are approximate. ' : ''}Routing and ETAs are not connected.</p>
        </Panel>

        <Panel className="milestone-panel">
          <PanelHeading title="Delivery milestones" detail={liveDelivery ? 'Partner-controlled lifecycle from delivery_app' : `${delivery.milestones.filter((item) => item.completedAt).length} of 6 recorded`} action={!liveDelivery && !isTerminal && <Button size="small" variant="primary" disabled={!canOperate || delivery.status === 'Delayed' || !currentAssignment || nextMilestone < 0} onClick={() => dispatch({ type: 'delivery.advance', deliveryId: delivery.id })}>{nextMilestone === 5 ? 'Mark as delivered' : nextMilestone > -1 ? `Record ${DELIVERY_MILESTONES[nextMilestone]}` : 'Complete'}<Icon name="arrow" size={14} /></Button>} />
          <div className="milestone-list">{delivery.milestones.map((milestone, index) => {
            const complete = Boolean(milestone.completedAt)
            const current = !complete && index === nextMilestone && !isTerminal
            return <div key={milestone.name} className={`milestone-row ${complete ? 'milestone-done' : ''} ${current ? 'milestone-current' : ''}`}>
              <div className="milestone-track"><span className="milestone-marker">{complete ? <Icon name="check" size={12} /> : current ? <i /> : <span />}</span>{index < delivery.milestones.length - 1 && <span className="milestone-line" />}</div>
              <div className="milestone-copy"><div><strong>{milestone.name}</strong>{current && <span className="current-step-tag">NEXT</span>}</div><small>{complete ? `${formatDate(milestone.completedAt)} · ${milestone.completedBy}` : current ? 'Ready to record' : 'Not yet recorded'}</small></div>
              <span className={`milestone-state ${complete ? 'state-complete' : current ? 'state-current' : ''}`}>{complete ? 'Complete' : current ? 'In progress' : 'Upcoming'}</span>
            </div>
          })}</div>
          <p className="milestone-note"><Icon name="info" size={14} />{liveDelivery ? 'Status and location are read from the shared delivery_app Firestore record.' : 'Milestones are local until this delivery is published to delivery_app.'}</p>
        </Panel>

        <Panel>
          <PanelHeading title="Assignment offers" detail={`${offers.length} recorded attempt${offers.length === 1 ? '' : 's'} · offer lifecycle`} action={!isTerminal && !currentAssignment && <Button size="small" onClick={() => open(`/admin/deliveries/${delivery.id}/assign`)}><Icon name="plus" size={14} />Create an offer</Button>} />
          {offers.length ? <div className="offer-list">{offers.map((offer) => {
            const offerPartner = data.partners.find((partner) => partner.id === offer.partnerId)
            const isActive = offer.status === 'Awaiting Response'
            return <div className="offer-row" key={offer.id}>
              <div className="offer-main"><span className="offer-avatar">{offerPartner?.name.split(' ').map((part) => part[0]).join('').replace('.', '') ?? 'DP'}</span><div><strong>{offer.id} <StatusBadge status={offer.status} /></strong><small>{delivery.id} · {offerPartner?.id} {offerPartner?.name ?? 'Partner unavailable'} · attempt {offer.attempt}</small><div className="offer-states">{offer.stateHistory.map((step, index) => <span className={step.status === offer.status ? 'offer-state-current' : ''} key={`${step.status}-${index}`} title={formatDate(step.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}>{step.status}{index < offer.stateHistory.length - 1 && <i />}</span>)}</div>{offer.note && <small className="offer-note">{offer.note}</small>}</div></div>
              <div className="offer-time"><small>{isActive ? 'Time remaining · simulated' : 'Created'}</small><strong className={isActive && new Date(offer.expiresAt).getTime() - now < 60_000 ? 'text-danger' : ''}>{isActive ? timeLeft(offer.expiresAt, now) : formatDate(offer.respondedAt ?? offer.createdAt, { hour: 'numeric', minute: '2-digit' })}</strong></div>
              <div className="offer-actions">
                {offer.status === 'Created' && <Button size="small" variant="primary" disabled={!canOperate} onClick={() => dispatch({ type: 'offer.send', offerId: offer.id })}>Send offer</Button>}
                {isActive && <><Button size="small" variant="primary" disabled={!canOperate} onClick={() => dispatch({ type: 'offer.accept', offerId: offer.id })}>Accept</Button><Button size="small" variant="quiet" disabled={!canOperate} onClick={() => setDialog(offer.id)}>Reject</Button><Button size="small" variant="quiet" disabled={!canManage} onClick={() => dispatch({ type: 'offer.expire', offerId: offer.id })}>Simulate timeout</Button></>}
              </div>
            </div>
          })}</div> : <div className="inline-empty"><Icon name="clock" size={18} /><span><strong>No offers recorded</strong><small>Partner offers you create will appear here with their response and timeout history.</small></span></div>}
        </Panel>
      </div>

      <div className="detail-right-column">
        <Panel className="current-assignment-panel">
          <PanelHeading title="Current assignment" detail={currentAssignment ? 'Active assignment' : 'No active assignment'} />
          {currentAssignment && assignedPartner ? <>
            <button className="profile-summary-link" onClick={() => open(`/admin/partners/${assignedPartner.id}`)}><span className="profile-large-avatar">{assignedPartner.name.split(' ').map((part) => part[0]).join('').replace('.', '')}</span><span><strong>{assignedPartner.name}</strong><small>{assignedPartner.id}</small></span><Icon name="external" size={15} /></button>
            <div className="assignment-facts"><div><span>Vehicle</span><strong>{assignedPartner.vehicle}</strong></div><div><span>Service area</span><strong>{assignedPartner.serviceAreas.join(', ')}</strong></div><div><span>Assignment status</span><strong><StatusBadge status={currentAssignment.status} /></strong></div><div><span>Assigned at</span><strong>{formatDate(currentAssignment.assignedAt)}</strong></div><div><span>Offer expires</span><strong>{delivery.offerExpiresAt ? formatDate(delivery.offerExpiresAt) : '—'}</strong></div><div><span>Operator</span><strong>{currentAssignment.assignedBy}</strong></div><div><span>Attempt</span><strong>#{currentAssignment.attempt}</strong></div><div><span>Handover code</span><strong>{legacyBuyerCode ? `${legacyBuyerCode} · legacy code` : liveDelivery?.buyerOtp ? 'Buyer code issued' : legacyDropCode ? `${legacyDropCode} · legacy code` : 'Backend issues on acceptance'}</strong></div></div>
            <p className="muted-copy">{legacyBuyerCode ? 'This legacy console-issued code is retained read-only. New codes are minted by the DELIVERY backend when the partner accepts.' : liveDelivery?.buyerOtp ? 'A buyer code is present on the live record. The Admin console never displays or stores the backend plaintext code.' : legacyDropCode ? 'This is a legacy admin-issued code retained for older offers.' : 'The DELIVERY backend mints the four-digit handover code when the partner accepts and reveals it to the buyer in their app.'}</p>
          </> : <div className="no-assignment"><span className="empty-icon"><Icon name="route" /></span><strong>Waiting for an eligible partner</strong><p>Assignment will be recorded with history and a local audit event.</p><Button variant="primary" onClick={() => open(`/admin/deliveries/${delivery.id}/assign`)} disabled={!canOperate || isTerminal}>Open assignment engine</Button></div>}
        </Panel>

        <Panel>
          <PanelHeading title="Assignment history" detail="Previous partner records are retained" />
          {history.length ? <div className="history-list">{history.map((assignment) => {
            const partner = data.partners.find((item) => item.id === assignment.partnerId)
            return <div className="history-row" key={assignment.id}><span className={`history-dot ${assignment.status === 'Active' ? 'history-dot-active' : ''}`} /><div><strong>{partner?.name ?? assignment.partnerId}<small>{partner?.id}</small></strong><span>{assignment.status} · assigned {formatDate(assignment.assignedAt)}</span>{assignment.releasedAt && <span>{assignment.status === 'Completed' ? 'Completed' : `Released ${formatDate(assignment.releasedAt)}`} · {assignment.releaseReason}</span>}<small>Operator: {assignment.assignedBy}</small></div></div>
          })}</div> : <p className="muted-copy">No assignment history yet.</p>}
        </Panel>

        <Panel className="record-meta-panel"><PanelHeading title="Record metadata" /><div className="record-meta-row"><span>Delivery ID</span><strong>{delivery.id}</strong></div><div className="record-meta-row"><span>Created</span><strong>{formatDate(delivery.createdAt)}</strong></div><div className="record-meta-row"><span>DELIVERY backend</span><strong>{gateway.status === 'disabled' ? 'Not configured' : gateway.status === 'checking' ? 'Checking session…' : gateway.live ? backendJobState === 'loading' ? 'Reading job…' : backendJob ? `${backendJob.displayId} · ${backendJob.status}` : 'No matching job · direct path' : 'Gateway unavailable · direct path'}</strong></div><div className="record-meta-row"><span>Record environment</span><strong>Local browser record</strong></div><div className="record-meta-row"><span>GPS / maps</span><strong>OpenStreetMap preview · live GPS not connected</strong></div></Panel>
      </div>
    </div>

    {dialog === 'cancel' && <ConfirmDialog title="Cancel this delivery?" detail="Cancellation is recorded with a required reason. Assignment and offer history are kept; partners are not silently removed." confirmLabel="Cancel delivery" danger onCancel={() => setDialog(null)} onConfirm={(reason) => { dispatch({ type: 'delivery.cancel', deliveryId: delivery.id, reason }); setDialog(null) }} />}
    {dialog === 'delay' && <ConfirmDialog title="Mark delivery delayed" detail="The current milestone will be preserved. A delay exception and operational notification are recorded." confirmLabel="Mark delayed" onCancel={() => setDialog(null)} onConfirm={(reason) => { dispatch({ type: 'delivery.delay', deliveryId: delivery.id, reason }); setDialog(null) }} />}
    {dialog === 'resolve' && <ConfirmDialog title="Resolve delivery delay" detail="Add an operational note to clear the delay flag. The delivery returns to its prior status and milestone." reasonLabel="Resolution note" confirmLabel="Resolve delay" onCancel={() => setDialog(null)} onConfirm={(reason) => { dispatch({ type: 'delivery.clear-delay', deliveryId: delivery.id, reason }); setDialog(null) }} />}
    {dialog === 'remove' && currentAssignment && <ConfirmDialog title={`Remove ${assignedPartner?.name ?? 'the partner'} from ${delivery.id}?`} detail="The partner is removed before acceptance, the delivery returns to Unassigned, and the offer is withdrawn from delivery_app. The assignment remains in history." reasonLabel="Removal reason" confirmLabel="Remove partner" danger onCancel={() => setDialog(null)} onConfirm={(reason) => { dispatch({ type: 'delivery.unassign', deliveryId: delivery.id, reason: reason.trim() || 'Removed by administrator before partner acceptance.' }); setDialog(null) }} />}
    {dialog && !['cancel', 'delay', 'resolve', 'remove'].includes(dialog) && <ConfirmDialog title="Record partner rejection" detail="This simulated response is saved to offer history and the audit log." reasonLabel="Rejection reason" confirmLabel="Record rejection" onCancel={() => setDialog(null)} onConfirm={(reason) => { dispatch({ type: 'offer.reject', offerId: dialog, reason }); setDialog(null) }} />}
  </div>
}
