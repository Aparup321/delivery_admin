import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { AdminSession, CreateJobRequest, DeliveryBackendClient, DeliveryJob, DeliverySourceType, OperatorVerificationMethod } from '../services/deliveryBackend'
import { DeliveryBackendError, deliveryBackend, isDeliveryBackendConfigured } from '../services/deliveryBackend'
import { Button, Icon, Panel, PanelHeading, StatusBadge, formatDate } from '../components/ui'
import { useOperations } from '../state/OperationsProvider'
import { hasFirebaseAdminSession } from '../services/firebaseAuth'

interface Props {
  open: (path: string) => void
}

type Step = 'details' | 'verify'

function toPaise(value: string) {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null
}

function toIso(value: string) {
  if (!value) return null
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function localInputValue(date: Date) {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return shifted.toISOString().slice(0, 16)
}

function candidateText(error: DeliveryBackendError) {
  if (error.code !== 'DUPLICATE_JOB_CANDIDATE') return ''
  const details = error.details
  if (!details || typeof details !== 'object' || !('candidates' in details)) return ''
  const candidates = (details as { candidates?: unknown }).candidates
  if (!Array.isArray(candidates)) return ''
  return candidates.map((candidate) => {
    if (!candidate || typeof candidate !== 'object') return ''
    const record = candidate as Record<string, unknown>
    const displayId = typeof record.displayId === 'string' ? record.displayId : 'Job'
    const status = typeof record.status === 'string' ? record.status : ''
    return `${displayId}${status ? ` · ${status}` : ''}`
  }).filter(Boolean).join(', ')
}

export function BackendIntakePage({ open }: Props) {
  const { frame } = useOperations()
  const client: DeliveryBackendClient | null = deliveryBackend()
  const canWrite = hasFirebaseAdminSession()
  const idempotencyKey = useRef('')
  const [step, setStep] = useState<Step>('details')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [candidates, setCandidates] = useState('')
  const [busy, setBusy] = useState(false)
  const [session, setSession] = useState<AdminSession | null>(null)
  const [jobs, setJobs] = useState<DeliveryJob[]>([])
  const [createdJob, setCreatedJob] = useState<DeliveryJob | null>(null)
  const [overrideReason, setOverrideReason] = useState('')

  const [sourceType, setSourceType] = useState<DeliverySourceType>('grocery')
  const [externalRef, setExternalRef] = useState('')
  const [externalNote, setExternalNote] = useState('')
  const [sellerName, setSellerName] = useState('')
  const [sellerPhone, setSellerPhone] = useState('')
  const [sellerAddress, setSellerAddress] = useState('')
  const [sellerLatitude, setSellerLatitude] = useState('')
  const [sellerLongitude, setSellerLongitude] = useState('')
  const [buyerName, setBuyerName] = useState('')
  const [buyerPhone, setBuyerPhone] = useState('')
  const [buyerAddress, setBuyerAddress] = useState('')
  const [buyerLatitude, setBuyerLatitude] = useState('')
  const [buyerLongitude, setBuyerLongitude] = useState('')
  const [buyerInstructions, setBuyerInstructions] = useState('')
  const [itemCount, setItemCount] = useState('1')
  const [weightKg, setWeightKg] = useState('')
  const [itemDescription, setItemDescription] = useState('')
  const [paymentMode, setPaymentMode] = useState<'prepaid' | 'cod' | 'upi'>('prepaid')
  const [orderValue, setOrderValue] = useState('')
  const [collectAmount, setCollectAmount] = useState('')
  const [pickupAfter, setPickupAfter] = useState(() => localInputValue(new Date(Date.now() + 60 * 60_000)))
  const [deliverBy, setDeliverBy] = useState(() => localInputValue(new Date(Date.now() + 3 * 60 * 60_000)))
  const [verificationMethod, setVerificationMethod] = useState<OperatorVerificationMethod>('callback_seller')
  const [verificationRef, setVerificationRef] = useState('')

  useEffect(() => {
    if (!client || !canWrite) return
    let active = true
    void Promise.allSettled([client.session(), client.listJobs({ limit: 10 })])
      .then(([sessionResult, jobsResult]) => {
        if (!active) return
        if (sessionResult.status === 'fulfilled') setSession(sessionResult.value)
        if (jobsResult.status === 'fulfilled') setJobs(jobsResult.value.items)
      })
    return () => { active = false }
  }, [client, canWrite])

  function validateDetails() {
    setError('')
    if (!externalRef.trim()) { setError('Add the Seller order or ticket reference. It is stored as untrusted.'); return false }
    if (!sellerName.trim() || !sellerPhone.trim() || !sellerAddress.trim()) { setError('Seller name, phone and pickup address are required.'); return false }
    if (!buyerName.trim() || !buyerPhone.trim() || !buyerAddress.trim()) { setError('Buyer name, phone and drop address are required.'); return false }
    if (!Number.isFinite(Number(sellerLatitude)) || !Number.isFinite(Number(sellerLongitude)) || !sellerLatitude || !sellerLongitude) { setError('Enter the pickup latitude and longitude.'); return false }
    if (!Number.isFinite(Number(buyerLatitude)) || !Number.isFinite(Number(buyerLongitude)) || !buyerLatitude || !buyerLongitude) { setError('Enter the drop latitude and longitude.'); return false }
    if (!Number.isInteger(Number(itemCount)) || Number(itemCount) < 1) { setError('Item count must be a whole number of at least 1.'); return false }
    if (paymentMode !== 'prepaid' && !toPaise(orderValue)) { setError('Enter the order value for COD or UPI.'); return false }
    if (paymentMode === 'cod' && !toPaise(collectAmount)) { setError('Enter the COD amount to collect.'); return false }
    return true
  }

  function buildRequest(override: CreateJobRequest['duplicateOverride'] = null): CreateJobRequest {
    return {
      sourceType,
      externalReference: { system: 'manual', displayId: externalRef.trim(), note: externalNote.trim() || null },
      seller: {
        name: sellerName.trim(),
        phone: sellerPhone.replace(/\D/g, ''),
        address: sellerAddress.trim(),
        latitude: Number(sellerLatitude),
        longitude: Number(sellerLongitude),
      },
      buyer: {
        name: buyerName.trim(),
        phone: buyerPhone.replace(/\D/g, ''),
        address: buyerAddress.trim(),
        latitude: Number(buyerLatitude),
        longitude: Number(buyerLongitude),
        instructions: buyerInstructions.trim() || null,
      },
      package: {
        itemCount: Number(itemCount),
        weightKg: weightKg.trim() ? Number(weightKg) : null,
        description: itemDescription.trim() || null,
      },
      payment: {
        mode: paymentMode,
        orderValuePaise: paymentMode === 'prepaid' ? null : toPaise(orderValue),
        collectAmountPaise: paymentMode === 'cod' ? toPaise(collectAmount) : null,
      },
      schedule: { pickupAfter: toIso(pickupAfter), deliverBy: toIso(deliverBy) },
      operatorVerification: {
        method: verificationMethod,
        verifiedAt: new Date().toISOString(),
        evidenceRef: verificationRef.trim(),
      },
      duplicateOverride: override,
    }
  }

  async function createJob(event?: FormEvent, override = false) {
    event?.preventDefault()
    if (!client) { setError('Set VITE_DELIVERY_API_BASE_URL to the deployed DELIVERY backend.'); return }
    if (!canWrite) { setError('Sign in with a Firebase administrator account to use the backend.'); return }
    if (!verificationRef.trim() || verificationRef.trim().length < 4) { setError('Record how the operator verified this order before creating the job.'); return }
    setBusy(true)
    setError('')
    setCandidates('')
    setNotice('')
    try {
      if (!idempotencyKey.current) idempotencyKey.current = `intake_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
      const body = buildRequest(override && overrideReason.trim()
        ? { reason: overrideReason.trim(), confirmedBy: session?.adminId ?? frame.data.user.id }
        : null)
      const job = await client.createJob(body, idempotencyKey.current)
      setCreatedJob(job)
      setNotice(`Job ${job.displayId} created in DELIVERY. The backend mints the buyer code when a partner accepts.`)
      setJobs((current) => [job, ...current].slice(0, 10))
      idempotencyKey.current = ''
      setStep('details')
    } catch (createError) {
      if (createError instanceof DeliveryBackendError) {
        setError(createError.message)
        setCandidates(candidateText(createError))
      } else {
        setError(createError instanceof Error ? createError.message : 'The job could not be created.')
      }
    } finally {
      setBusy(false)
    }
  }

  if (!isDeliveryBackendConfigured()) {
    return <div className="page-stack"><Panel><PanelHeading title="DELIVERY backend intake" detail="Client ready · backend not configured" /><div className="dialog-form">
      <div className="soft-notice error-notice"><Icon name="alert" size={15} /><span><strong>VITE_DELIVERY_API_BASE_URL is not set.</strong> The approved backend contract is implemented in the client, but no live endpoint is available. No order data is fetched and no job is created.</span></div>
      <p className="dialog-description">The current gateway does not expose a `/v1` eligible-order retrieval endpoint. Automated NOMAD order retrieval is not part of this phase; manual operator intake uses <code>POST /v1/admin/delivery-jobs</code>.</p>
      <div className="dialog-actions"><Button onClick={() => open('/admin/deliveries')}>Back to deliveries</Button></div>
    </div></Panel></div>
  }

  return <div className="page-stack">
    <Panel>
      <PanelHeading title="Backend order intake" detail="Manual operator verification · DELIVERY-owned jobs" action={<span className="row-action-group"><span className="source-tag source-live"><i />{session ? `${session.permissions.length} backend permissions` : 'Backend session'}</span><Button size="small" variant="quiet" onClick={() => open('/admin/deliveries')}>Existing deliveries</Button></span>} />
      <div className="dialog-form">
        <div className="soft-notice"><Icon name="info" size={15} /><span><strong>Operator-verified · not buyer-verified or platform-verified.</strong> Order information is supplied by an authorized operator. It is never treated as trusted because it looks like a NOMAD order. This phase's gateway does not expose eligible-order retrieval, so intake is manual; it never queries NOMAD from the browser.</span></div>
        {error && <div className="soft-notice error-notice" role="alert"><Icon name="alert" size={15} /><span>{error}</span></div>}
        {candidates && <div className="soft-notice error-notice"><Icon name="alert" size={15} /><span><strong>Possible duplicate job:</strong> {candidates}. Review the existing job before creating another. You can confirm an override below.</span></div>}
        {notice && <div className="soft-notice"><Icon name="check-circle" size={15} /><span>{notice}</span></div>}

        {createdJob && <div className="soft-notice"><Icon name="deliveries" size={15} /><span><strong>{createdJob.displayId}</strong> · {createdJob.status} · {createdJob.sourceType}. The job exists only in DELIVERY. The backend mints the four-digit buyer code on partner acceptance and reveals it to the buyer in their app; the console never issues or displays it.</span></div>}

        <div className="row-action-group"><Button size="small" variant={step === 'details' ? 'primary' : 'quiet'} onClick={() => setStep('details')}>1 · Order details</Button><Button size="small" variant={step === 'verify' ? 'primary' : 'quiet'} onClick={() => { if (validateDetails()) setStep('verify') }}>2 · Verify & create</Button></div>

        {step === 'details' ? <form className="form-grid two-columns" onSubmit={(event) => { event.preventDefault(); if (validateDetails()) setStep('verify') }}>
          <label className="field-label">Source<select value={sourceType} onChange={(event) => setSourceType(event.target.value as DeliverySourceType)}><option value="grocery">Grocery</option><option value="restaurant">Restaurant</option></select></label>
          <label className="field-label">Seller order / ticket reference<input value={externalRef} maxLength={80} onChange={(event) => setExternalRef(event.target.value)} placeholder="Untrusted external reference" /></label>
          <label className="field-label span-two">Reference note<input value={externalNote} maxLength={200} onChange={(event) => setExternalNote(event.target.value)} placeholder="Optional note for the operator record" /></label>
          <label className="field-label">Seller / shop name<input value={sellerName} maxLength={120} onChange={(event) => setSellerName(event.target.value)} /></label>
          <label className="field-label">Seller phone<input inputMode="tel" value={sellerPhone} onChange={(event) => setSellerPhone(event.target.value.replace(/\D/g, ''))} /></label>
          <label className="field-label span-two">Pickup address<input value={sellerAddress} maxLength={300} onChange={(event) => setSellerAddress(event.target.value)} /></label>
          <label className="field-label">Pickup latitude<input inputMode="decimal" value={sellerLatitude} onChange={(event) => setSellerLatitude(event.target.value)} placeholder="22.58" /></label>
          <label className="field-label">Pickup longitude<input inputMode="decimal" value={sellerLongitude} onChange={(event) => setSellerLongitude(event.target.value)} placeholder="88.46" /></label>
          <label className="field-label">Buyer name<input value={buyerName} maxLength={120} onChange={(event) => setBuyerName(event.target.value)} /></label>
          <label className="field-label">Buyer phone<input inputMode="tel" value={buyerPhone} onChange={(event) => setBuyerPhone(event.target.value.replace(/\D/g, ''))} /></label>
          <label className="field-label span-two">Drop address<input value={buyerAddress} maxLength={300} onChange={(event) => setBuyerAddress(event.target.value)} /></label>
          <label className="field-label">Drop latitude<input inputMode="decimal" value={buyerLatitude} onChange={(event) => setBuyerLatitude(event.target.value)} placeholder="22.57" /></label>
          <label className="field-label">Drop longitude<input inputMode="decimal" value={buyerLongitude} onChange={(event) => setBuyerLongitude(event.target.value)} placeholder="88.41" /></label>
          <label className="field-label span-two">Buyer instructions<input value={buyerInstructions} maxLength={200} onChange={(event) => setBuyerInstructions(event.target.value)} placeholder="Optional gate, landmark or handover note" /></label>
          <label className="field-label">Item count<input type="number" min="1" value={itemCount} onChange={(event) => setItemCount(event.target.value)} /></label>
          <label className="field-label">Weight (kg, optional)<input type="number" min="0" step="0.1" value={weightKg} onChange={(event) => setWeightKg(event.target.value)} /></label>
          <label className="field-label span-two">Package description<input value={itemDescription} maxLength={200} onChange={(event) => setItemDescription(event.target.value)} placeholder="Groceries, restaurant order, etc." /></label>
          <label className="field-label">Payment mode<select value={paymentMode} onChange={(event) => setPaymentMode(event.target.value as 'prepaid' | 'cod' | 'upi')}><option value="prepaid">Prepaid</option><option value="cod">Cash on delivery</option><option value="upi">UPI</option></select></label>
          {paymentMode !== 'prepaid' && <label className="field-label">Order value (₹)<input type="number" min="0" step="1" value={orderValue} onChange={(event) => setOrderValue(event.target.value)} /></label>}
          {paymentMode === 'cod' && <label className="field-label">COD amount (₹)<input type="number" min="0" step="1" value={collectAmount} onChange={(event) => setCollectAmount(event.target.value)} /></label>}
          <label className="field-label">Pickup after<input type="datetime-local" value={pickupAfter} onChange={(event) => setPickupAfter(event.target.value)} /></label>
          <label className="field-label">Deliver by<input type="datetime-local" value={deliverBy} onChange={(event) => setDeliverBy(event.target.value)} /></label>
          <div className="dialog-actions span-two"><Button type="submit" variant="primary">Continue to verification</Button></div>
        </form> : <form className="dialog-form" onSubmit={(event) => { void createJob(event) }}>
          <div className="soft-notice"><Icon name="shield" size={15} /><span><strong>Manual verification required.</strong> Use an independent channel (Seller callback, Buyer callback, in-person confirmation or a Seller ticket). Do not treat the external reference as proof.</span></div>
          <div className="form-grid two-columns">
            <label className="field-label">Verification method<select value={verificationMethod} onChange={(event) => setVerificationMethod(event.target.value as OperatorVerificationMethod)}><option value="callback_seller">Seller callback</option><option value="callback_buyer">Buyer callback</option><option value="in_person">In person</option><option value="seller_ticket">Seller ticket</option></select></label>
            <label className="field-label">Evidence reference<input value={verificationRef} maxLength={160} onChange={(event) => setVerificationRef(event.target.value)} placeholder="Ticket ID, callback note, etc." required /></label>
          </div>
          <p className="dialog-description">Creating this job sends operator-entered data to <code>POST /v1/admin/delivery-jobs</code>. The backend stores it only in DELIVERY and records the authenticated operator as the verifier.</p>
          {candidates && <div className="form-grid two-columns"><label className="field-label span-two">Duplicate override reason<input value={overrideReason} maxLength={240} onChange={(event) => setOverrideReason(event.target.value)} placeholder="Required only if this is a different order" /></label><div className="dialog-actions span-two"><Button type="button" variant="secondary" disabled={busy || overrideReason.trim().length < 4} onClick={() => { void createJob(undefined, true) }}>Confirm different order & create</Button></div></div>}
          <div className="dialog-actions"><Button type="button" onClick={() => setStep('details')}>Back</Button><Button type="submit" variant="primary" disabled={busy || !canWrite}>{busy ? 'Creating…' : 'Verify & create DELIVERY job'}</Button></div>
        </form>}
      </div>
    </Panel>

    <Panel>
      <PanelHeading title="Recent backend jobs" detail="Only jobs returned by the DELIVERY backend" action={<Button size="small" variant="quiet" disabled={!client} onClick={() => { if (!client) return; void client.listJobs({ limit: 10 }).then((result) => setJobs(result.items)).catch((loadError) => setError(loadError instanceof Error ? loadError.message : 'Backend jobs could not be loaded.')) }}>Refresh</Button>} />
      <div className="table-scroll"><table className="data-table"><thead><tr><th>Job</th><th>Source</th><th>Status</th><th>Code</th><th>Updated</th></tr></thead><tbody>
        {jobs.map((job) => <tr key={job.id}><td><strong>{job.displayId}</strong><small className="cell-subtext">{job.externalReference?.displayId ?? 'No external reference'}</small></td><td>{job.sourceType}</td><td><StatusBadge status={job.status} /></td><td>{job.deliveryCode.issued ? 'Issued' : 'Not issued'}</td><td>{formatDate(job.updatedAt)}</td></tr>)}
      </tbody></table>{jobs.length === 0 && <div className="empty-inline">No backend jobs have been returned. This page does not substitute demo or NOMAD data.</div>}</div>
    </Panel>
  </div>
}
