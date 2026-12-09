import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { OperationsState, PartnerAppTicket } from '../domain/model'
import { Button, Dialog, EmptyState, formatDate, Icon, Panel, StatusBadge } from '../components/ui'
import { userCan } from '../domain/admin'
import { demoWritesBlocked } from '../config/firebase'
import { readDemoAdminSession } from '../auth/adminSession'
import { isWithdrawalSupportTicket, readPartnerAppToken, syncPartnerAppTickets, updateSupportTicketStatus, updateWithdrawalPaymentStatus } from '../services/partnerApp'
import { hasFirebaseAdminSession } from '../services/firebaseAuth'
import { activeQuotaMessage, clearQuotaBlock, describeSyncError, readQuotaBlockedUntil } from '../services/firestoreQuota'
import { useOperations } from '../state/OperationsProvider'

function statusLabel(value: string | null | undefined) {
  return (value ?? '').trim().toLowerCase() === 'resolved' ? 'Resolved' : 'Open'
}

function isHighPriority(ticket: PartnerAppTicket) {
  return ticket.priority === 'High'
}

export function SupportTicketsPage({ data, open, ticketFromUrl }: { data: OperationsState; open: (path: string) => void; ticketFromUrl?: string }) {
  const { frame, dispatch } = useOperations()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<'All' | 'Open' | 'Resolved'>('All')
  const [selectedId, setSelectedId] = useState<string | null>(ticketFromUrl ?? null)
  const selectedSnapshotRef = useRef<PartnerAppTicket | null>(ticketFromUrl
    ? data.partnerAppTickets.find((ticket) => ticket.id === ticketFromUrl) ?? null
    : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [payoutAction, setPayoutAction] = useState<'processing' | 'rejected' | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const canManage = userCan(frame.data.user, 'partner-management')
  const firebaseConnected = hasFirebaseAdminSession()
  const demoReadOnly = demoWritesBlocked && Boolean(readDemoAdminSession())
  const canWriteLive = firebaseConnected && !demoReadOnly
  const [refreshing, setRefreshing] = useState(false)
  const [syncError, setSyncError] = useState('')
  const inFlight = useRef(false)
  const selectedRef = useRef<string | null>(selectedId)
  const initialLoadRef = useRef(true)

  useEffect(() => {
    selectedRef.current = selectedId
  }, [selectedId])

  useEffect(() => {
    setPayoutAction(null)
    setRejectReason('')
    setNotice('')
  }, [selectedId])

  const refreshTickets = useCallback(async (force = false) => {
    if (!firebaseConnected || data.partnerApp.mode !== 'firestore' || !data.partnerApp.projectId.trim()) return
    if (inFlight.current) return
    if (force) clearQuotaBlock(data.partnerApp.projectId)
    const paused = activeQuotaMessage(data.partnerApp.projectId)
    if (readQuotaBlockedUntil(data.partnerApp.projectId)) {
      setSyncError(paused ?? '')
      return
    }
    inFlight.current = true
    setRefreshing(true)
    try {
      const tickets = await syncPartnerAppTickets(data.partnerApp, readPartnerAppToken())
      dispatch({ type: 'partnerApp.tickets', tickets, at: new Date().toISOString() })
      setSyncError('')
    } catch (refreshError) {
      setSyncError(describeSyncError(refreshError, 'Support tickets could not be synced from delivery_app.', data.partnerApp.projectId))
    } finally {
      inFlight.current = false
      setRefreshing(false)
    }
  }, [
    data.partnerApp.mode,
    data.partnerApp.projectId,
    data.partnerApp.apiKey,
    data.partnerApp.databaseId,
    data.partnerApp.partnersCollection,
    data.partnerApp.endpointUrl,
    dispatch,
    firebaseConnected,
  ])

  useEffect(() => {
    if (ticketFromUrl) setSelectedId(ticketFromUrl)
  }, [ticketFromUrl])

  useEffect(() => {
    if (!firebaseConnected || data.partnerApp.mode !== 'firestore' || !data.partnerApp.projectId.trim()) return
    let active = true
    const load = () => {
      if (!active || document.visibilityState === 'hidden') return
      // Keep the detail dialog stable while it is open. The first load still
      // runs so a deep-linked ticket can be fetched.
      if (!initialLoadRef.current && selectedRef.current) return
      initialLoadRef.current = false
      void refreshTickets()
    }
    load()
    const timer = window.setInterval(load, 30_000)
    const onFocus = () => load()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') load()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [firebaseConnected, data.partnerApp.mode, data.partnerApp.projectId, refreshTickets])

  const tickets = useMemo(() => data.partnerAppTickets.filter((ticket) => {
    const query = search.trim().toLowerCase()
    return (!query || [ticket.id, ticket.subject, ticket.message, ticket.partnerUid].join(' ').toLowerCase().includes(query))
      && (status === 'All' || statusLabel(ticket.status) === status)
  }).sort((left, right) => Number(isHighPriority(right)) - Number(isHighPriority(left))
    || (right.createdAt ?? '').localeCompare(left.createdAt ?? '')), [data.partnerAppTickets, search, status])

  const freshSelectedTicket = selectedId ? data.partnerAppTickets.find((ticket) => ticket.id === selectedId) : undefined
  if (freshSelectedTicket) selectedSnapshotRef.current = freshSelectedTicket
  const selectedTicket = freshSelectedTicket ?? (selectedId ? selectedSnapshotRef.current : undefined)
  const selectedPartner = selectedTicket ? partnerFor(selectedTicket) : undefined
  const payoutUpi = selectedTicket
    ? selectedPartner?.upiId?.trim()
      || data.partnerAppRecords.find((record) => record.id === selectedTicket.partnerUid)?.upiId?.trim()
      || data.partnerAppRecords.find((record) => record.id === selectedTicket.partnerUid)?.fields.upiId?.trim()
      || ''
    : ''
  const openCount = data.partnerAppTickets.filter((ticket) => statusLabel(ticket.status) === 'Open').length

  function partnerFor(ticket: PartnerAppTicket) {
    return data.partners.find((partner) => partner.partnerAppUid === ticket.partnerUid)
  }

  function closeTicket() {
    selectedSnapshotRef.current = null
    setSelectedId(null)
    setPayoutAction(null)
    setRejectReason('')
    setNotice('')
    setError('')
  }

  async function updatePayout(ticket: PartnerAppTicket, status: 'processing' | 'rejected' | 'paid', reason = '') {
    if (!canManage || !canWriteLive) return
    if (status === 'rejected' && reason.trim().length < 4) {
      setError('Enter a short payout rejection reason (at least 4 characters).')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const token = readPartnerAppToken()
      const note = reason.trim()
      const updated = await updateWithdrawalPaymentStatus(
        data.partnerApp,
        token,
        ticket.id,
        status,
        status === 'rejected' ? note : undefined,
      )
      if (!updated) {
        throw new Error('No linked withdrawal payment record was found. The ticket was left unchanged.')
      }
      if (status === 'processing') {
        setNotice('Payout marked processing in the partner app. The ticket remains open.')
        return
      }
      const nextMessage = status === 'rejected'
        ? `${ticket.message}\n\nPayout rejected: ${note}`
        : undefined
      await updateSupportTicketStatus(data.partnerApp, token, ticket.id, 'Resolved', nextMessage)
      dispatch({
        type: 'partnerApp.ticket-status',
        ticketId: ticket.id,
        status: 'Resolved',
        message: nextMessage,
        at: new Date().toISOString(),
      })
      setPayoutAction(null)
      setRejectReason('')
      setNotice(status === 'rejected'
        ? 'Payout rejected and the reason was added to the ticket.'
        : 'Payout marked paid and the ticket was resolved.')
    } catch (payoutError) {
      setError(payoutError instanceof Error ? payoutError.message : 'Could not update the withdrawal payment.')
    } finally {
      setBusy(false)
    }
  }

  async function resolve(ticket: PartnerAppTicket) {
    if (!canManage || !canWriteLive) return
    if (isWithdrawalSupportTicket(ticket)) {
      await updatePayout(ticket, 'paid')
      return
    }
    setBusy(true)
    setError('')
    try {
      await updateSupportTicketStatus(data.partnerApp, readPartnerAppToken(), ticket.id, 'Resolved')
      dispatch({ type: 'partnerApp.ticket-status', ticketId: ticket.id, status: 'Resolved', at: new Date().toISOString() })
    } catch (resolveError) {
      setError(resolveError instanceof Error ? resolveError.message : 'Could not resolve the support ticket.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="page-stack">
    <Panel className="records-panel">
      <div className="records-topline"><div className="records-count"><strong>{tickets.length}</strong><span>support tickets</span><span className="dot-separator" />{openCount} open</div><div className="row-action-group"><span className="demo-caption">Synced from delivery_app</span>{firebaseConnected && <Button size="small" variant="quiet" disabled={refreshing} onClick={() => { void refreshTickets(true) }}><Icon name="refresh" size={14} />{refreshing ? 'Refreshing…' : 'Refresh tickets'}</Button>}</div></div>
      <div className="filter-toolbar kyc-filter-toolbar">
        <label className="search-control"><Icon name="search" size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search ticket, subject, message, or partner" aria-label="Search support tickets" /></label>
        <label className="filter-control"><span>Status</span><select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option>All</option><option>Open</option><option>Resolved</option></select></label>
      </div>
      {!firebaseConnected && <div className="notification-history-note"><Icon name="info" size={14} />Sign in with a Firebase administrator to update ticket status in delivery_app. Synced tickets are still visible here.</div>}
      {demoReadOnly && <div className="notification-history-note"><Icon name="lock" size={14} />Production demo access is read-only. Sign in with a Firebase administrator account to change ticket or payout status.</div>}
      {syncError && <div className="soft-notice error-notice"><Icon name="alert" size={15} /><span>{syncError}</span></div>}
      {error && <div className="soft-notice error-notice"><Icon name="alert" size={15} /><span>{error}</span></div>}
      <div className="table-scroll"><table className="data-table support-table"><thead><tr><th>Ticket</th><th>Partner</th><th>Status</th><th>Raised</th><th>Actions</th></tr></thead><tbody>
        {tickets.map((ticket) => {
          const partner = partnerFor(ticket)
          return <tr key={ticket.id} className={isHighPriority(ticket) ? 'support-ticket-high' : undefined}>
            <td><span className="support-ticket-cell"><span className="support-ticket-title"><strong>{ticket.subject}</strong>{isHighPriority(ticket) && <StatusBadge status="High priority" />}</span><small>{ticket.id} · {ticket.message}</small></span></td>
            <td>{partner ? <button className="partner-cell partner-profile-button" onClick={() => open(`/admin/partners/${partner.id}`)}><span className="mini-avatar">{partner.name.split(' ').map((part) => part[0]).join('').replace('.', '')}</span><span><b>{partner.name}</b><small>{partner.id}</small></span></button> : <span className="muted-text">{ticket.partnerUid}</span>}</td>
            <td><StatusBadge status={statusLabel(ticket.status)} /></td>
            <td>{formatDate(ticket.createdAt, { month: 'short', day: 'numeric', year: 'numeric' })}</td>
            <td><span className="row-action-group"><Button size="small" variant="quiet" onClick={() => { selectedSnapshotRef.current = ticket; setSelectedId(ticket.id) }}>Open</Button>{statusLabel(ticket.status) === 'Open' && <Button size="small" variant="primary" disabled={!canManage || !canWriteLive || busy} title={!canManage ? 'Partner management access required' : isWithdrawalSupportTicket(ticket) ? 'Marks the linked withdrawal as paid in the partner app' : undefined} onClick={() => { void resolve(ticket) }}>{isWithdrawalSupportTicket(ticket) ? 'Pay & resolve' : 'Resolve'}</Button>}</span></td>
          </tr>
        })}
      </tbody></table>{tickets.length === 0 && <EmptyState title="No support tickets match" detail="Tickets raised in delivery_app appear here within about 30 seconds. Use Refresh tickets to check immediately." />}</div>
    </Panel>

    {selectedTicket && <Dialog title={selectedTicket.subject} eyebrow="SUPPORT TICKET" onClose={closeTicket}>
      <div className="dialog-form">
        <div className="application-review-summary details-summary">
          <div><span>Ticket</span><strong>{selectedTicket.id}</strong></div>
          <div><span>Status</span><strong>{statusLabel(selectedTicket.status)}</strong></div>
          <div><span>Priority</span><strong>{isHighPriority(selectedTicket) ? <StatusBadge status="High priority" /> : 'Normal'}</strong></div>
          <div><span>Raised</span><strong>{formatDate(selectedTicket.createdAt)}</strong></div>
          <div><span>Partner</span><strong>{selectedPartner ? `${selectedPartner.id} · ${selectedPartner.name}` : selectedTicket.partnerUid}</strong></div>
          {isWithdrawalSupportTicket(selectedTicket) && <div><span>Payout UPI</span><strong>{payoutUpi || 'Not synced'}</strong></div>}
        </div>
        {isWithdrawalSupportTicket(selectedTicket) && <div className="notification-history-note"><Icon name="info" size={14} />This ticket is linked to a withdrawal request. Mark the payout processing, reject it with a reason, or mark it paid. Rejection adds the reason to this ticket.</div>}
        {error && <div className="soft-notice error-notice" role="alert"><Icon name="alert" size={15} /><span>{error}</span></div>}
        {notice && <div className="soft-notice"><Icon name="check-circle" size={15} /><span>{notice}</span></div>}
        <div className="audit-value-block"><span>Message</span><p>{selectedTicket.message}</p></div>
        {isWithdrawalSupportTicket(selectedTicket) && payoutAction === 'rejected' && <div className="payout-reject-inline">
          <label className="field-label">Payout rejection reason (required)<textarea rows={3} maxLength={240} value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} placeholder="Why the payout cannot be sent, e.g. UPI ID does not match the partner name" /></label>
          <div className="dialog-actions">
            <Button onClick={() => { setPayoutAction(null); setRejectReason(''); setError('') }}>Cancel rejection</Button>
            <Button variant="danger" disabled={!canManage || !canWriteLive || busy || rejectReason.trim().length < 4} onClick={() => { void updatePayout(selectedTicket, 'rejected', rejectReason) }}>Reject payout</Button>
          </div>
        </div>}
        {payoutAction !== 'rejected' && <div className="dialog-actions">
          <Button onClick={closeTicket}>Close</Button>
          {selectedPartner && <Button onClick={() => open(`/admin/partners/${selectedPartner.id}`)}><Icon name="partners" size={13} />Open partner</Button>}
          {selectedPartner && <Button onClick={() => { closeTicket(); open(`/admin/partners/${selectedPartner.id}?edit=details`) }} disabled={!canManage} title={canManage ? 'Update the details the partner asked to correct' : 'Partner management access required'}><Icon name="edit" size={13} />Edit partner details</Button>}
          {isWithdrawalSupportTicket(selectedTicket)
            ? <>
              <Button variant="quiet" disabled={!canManage || !canWriteLive || busy} onClick={() => { void updatePayout(selectedTicket, 'processing') }}>Mark processing</Button>
              <Button variant="danger" disabled={!canManage || !canWriteLive || busy} onClick={() => { setPayoutAction('rejected'); setRejectReason(''); setNotice('') }}>Reject payout</Button>
              <Button variant="primary" disabled={!canManage || !canWriteLive || busy} onClick={() => { void updatePayout(selectedTicket, 'paid') }}>{statusLabel(selectedTicket.status) === 'Open' ? 'Resolve & mark paid' : 'Mark payout paid'}</Button>
            </>
            : statusLabel(selectedTicket.status) === 'Open'
              ? <Button variant="primary" disabled={!canManage || !canWriteLive || busy} onClick={() => { void resolve(selectedTicket) }}>Mark resolved</Button>
              : null}
        </div>}
      </div>
    </Dialog>}
  </div>
}
