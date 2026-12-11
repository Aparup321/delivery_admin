import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Button, BrandMark, Icon, PageHeading, initials, type IconName } from './components/ui'
import { AdminAccountDialog } from './components/AdminAccountDialog'
import { clearAdminSession, readAdminSession, type AdminSession } from './auth/adminSession'
import { isMainAdministrator, userCan, userCanReadNotification, userHasSection } from './domain/admin'
import type { AdminSection, Permission } from './domain/model'
import { useOperations } from './state/OperationsProvider'
import { AdminLoginPage } from './pages/LoginPage'
import { useAutoPartnerSync } from './hooks/useAutoPartnerSync'

const OverviewPage = lazy(() => import('./pages/OverviewPage').then((module) => ({ default: module.OverviewPage })))
const DeliveriesPage = lazy(() => import('./pages/DeliveriesPage').then((module) => ({ default: module.DeliveriesPage })))
const BackendIntakePage = lazy(() => import('./pages/BackendIntakePage').then((module) => ({ default: module.BackendIntakePage })))
const BatchesPage = lazy(() => import('./pages/BatchesPage').then((module) => ({ default: module.BatchesPage })))
const BatchComposerPage = lazy(() => import('./pages/BatchComposerPage').then((module) => ({ default: module.BatchComposerPage })))
const BatchDetailPage = lazy(() => import('./pages/BatchDetailPage').then((module) => ({ default: module.BatchDetailPage })))
const TrackingPage = lazy(() => import('./pages/TrackingPage').then((module) => ({ default: module.TrackingPage })))
const DeliveryDetailPage = lazy(() => import('./pages/DeliveryDetailPage').then((module) => ({ default: module.DeliveryDetailPage })))
const AssignmentPage = lazy(() => import('./pages/AssignmentPage').then((module) => ({ default: module.AssignmentPage })))
const PartnersPage = lazy(() => import('./pages/PartnersPage').then((module) => ({ default: module.PartnersPage })))
const PartnerProfilePage = lazy(() => import('./pages/PartnersPage').then((module) => ({ default: module.PartnerProfilePage })))
const KycReviewPage = lazy(() => import('./pages/KycReviewPage').then((module) => ({ default: module.KycReviewPage })))
const NotificationsPage = lazy(() => import('./pages/NotificationsPage').then((module) => ({ default: module.NotificationsPage })))
const SupportTicketsPage = lazy(() => import('./pages/SupportTicketsPage').then((module) => ({ default: module.SupportTicketsPage })))
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage').then((module) => ({ default: module.AuditLogsPage })))
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })))
const AdministratorsPage = lazy(() => import('./pages/AdministratorsPage').then((module) => ({ default: module.AdministratorsPage })))

interface RouteState {
  pathname: string
  search: string
}

function currentRoute(): RouteState {
  return { pathname: window.location.pathname.replace(/\/$/, '') || '/admin', search: window.location.search }
}

function RouteLoading() {
  return <div className="route-loading" role="status"><span className="route-loading-bar" /><span>Loading workspace…</span></div>
}

function routeLabel(pathname: string) {
  if (pathname === '/admin' || pathname === '') return 'Overview'
  if (pathname.startsWith('/admin/deliveries/')) return 'Deliveries'
  if (pathname.startsWith('/admin/partners/')) return 'Partners'
  if (pathname === '/admin/deliveries') return 'Deliveries'
  if (pathname === '/admin/backend-intake') return 'Order intake'
  if (pathname === '/admin/batches' || pathname.startsWith('/admin/batches/')) return 'Batches'
  if (pathname === '/admin/tracking') return 'Live Tracking'
  if (pathname === '/admin/partners') return 'Partners'
  if (pathname === '/admin/kyc') return 'KYC Review'
  if (pathname === '/admin/notifications') return 'Notifications'
  if (pathname === '/admin/support') return 'Support'
  if (pathname === '/admin/audit-logs') return 'Audit Logs'
  if (pathname === '/admin/settings') return 'Settings'
  if (pathname === '/admin/administrators') return 'Administrators'
  return 'Overview'
}

const navItems: Array<{ label: string; path: string; icon: IconName; section?: AdminSection; permission?: Permission; mainOnly?: boolean }> = [
  { label: 'Overview', path: '/admin', icon: 'overview' },
  { label: 'Deliveries', path: '/admin/deliveries', icon: 'deliveries', section: 'deliveries' },
  { label: 'Order intake', path: '/admin/backend-intake', icon: 'plus', section: 'deliveries' },
  { label: 'Batches', path: '/admin/batches', icon: 'route', section: 'deliveries' },
  { label: 'Live Tracking', path: '/admin/tracking', icon: 'pin', section: 'deliveries' },
  { label: 'Partners', path: '/admin/partners', icon: 'partners', section: 'partners' },
  { label: 'KYC Review', path: '/admin/kyc', icon: 'kyc', mainOnly: true },
  { label: 'Notifications', path: '/admin/notifications', icon: 'notifications' },
  { label: 'Support', path: '/admin/support', icon: 'file', permission: 'partner-management' },
  { label: 'Audit Logs', path: '/admin/audit-logs', icon: 'audit', section: 'audit-logs' },
  { label: 'Settings', path: '/admin/settings', icon: 'settings', section: 'settings' },
  { label: 'Administrators', path: '/admin/administrators', icon: 'shield', mainOnly: true },
]

function isActive(pathname: string, path: string) {
  if (path === '/admin') return pathname === '/admin'
  return pathname === path || pathname.startsWith(`${path}/`)
}

export default function App() {
  const { dispatch } = useOperations()
  const [session, setSession] = useState<AdminSession | null>(() => readAdminSession())
  // Firebase authentication is required for production data access.
  const forceLogin = new URLSearchParams(window.location.search).get('signin') === 'firebase'

  // Resolve directory-backed access before paint so a restricted account never
  // briefly renders the full-access shell from persisted local state.
  useLayoutEffect(() => {
    if (!session) return
    dispatch({ type: 'user.identify', id: session.userId, name: session.name, email: session.email })
  }, [session, dispatch])

  function handleSignedIn(nextSession: AdminSession) {
    window.history.replaceState({}, '', '/admin')
    // Resolve the authenticated identity before rendering the operations workspace.
    dispatch({ type: 'user.identify', id: nextSession.userId, name: nextSession.name, email: nextSession.email })
    if (nextSession.mode === 'Demo access') dispatch({ type: 'demo.reset' })
    setSession(nextSession)
  }

  if (!session || forceLogin) return <AdminLoginPage onSignedIn={handleSignedIn} />
  return <AdminWorkspace session={session} onSignedOut={() => setSession(null)} />
}

function AdminWorkspace({ session, onSignedOut }: { session: AdminSession; onSignedOut: () => void }) {
  const { frame, storageAvailable, refreshSharedState } = useOperations()
  const user = frame.data.user
  const mainAdmin = isMainAdministrator(user)
  useEffect(() => { void refreshSharedState() }, [session.userId, refreshSharedState])
  useAutoPartnerSync(session, user.provisioned, {
    includeTickets: userCan(user, 'partner-management'),
    includeDocuments: userCan(user, 'document-review'),
  })
  const [route, setRoute] = useState<RouteState>(() => currentRoute())
  const [collapsed, setCollapsed] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [toast, setToast] = useState<{ message: string; kind: string } | null>(null)
  const legacyKycRoute = route.pathname === '/admin/applications'
    || (route.pathname === '/admin/partners' && ['kyc', 'applications'].includes(new URLSearchParams(route.search).get('view') ?? ''))
  const routePath = legacyKycRoute ? '/admin/kyc' : route.pathname
  const activeLabel = routeLabel(routePath)
  const unreadCount = frame.data.notifications.filter((notification) => !notification.readAt && userCanReadNotification(user, notification.category)).length
  const visibleNavItems = navItems.filter((item) => item.mainOnly
    ? mainAdmin
    : item.permission
      ? userCan(user, item.permission)
      : !item.section || userHasSection(user, item.section))

  useEffect(() => {
    const onPopState = () => {
      const dirty = window.sessionStorage.getItem('picdrop-demo-settings-dirty') === '1'
      const previous = `${route.pathname}${route.search}`
      if (dirty && !window.confirm('You have unsaved settings. Leave this page and discard those edits?')) {
        window.history.pushState({}, '', previous)
        return
      }
      window.sessionStorage.removeItem('picdrop-demo-settings-dirty')
      setRoute(currentRoute())
      setMobileNavOpen(false)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [route])

  useEffect(() => {
    if (!frame.feedback) return
    setToast({ message: frame.feedback.message, kind: frame.feedback.kind })
    const timer = window.setTimeout(() => setToast(null), frame.feedback?.kind === 'error' ? 5200 : 3400)
    return () => window.clearTimeout(timer)
  }, [frame.feedback])

  useEffect(() => {
    if (!toast) return
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setToast(null) }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toast])

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        document.querySelector<HTMLInputElement>('.global-search input')?.focus()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  function open(path: string) {
    const dirty = window.sessionStorage.getItem('picdrop-demo-settings-dirty') === '1'
    const target = new URL(path, window.location.origin)
    const current = `${route.pathname}${route.search}`
    const next = `${target.pathname}${target.search}`
    if (next === current) return
    if (dirty && route.pathname === '/admin/settings' && !window.confirm('You have unsaved settings. Leave this page and discard those edits?')) return
    if (dirty) window.sessionStorage.removeItem('picdrop-demo-settings-dirty')
    window.history.pushState({}, '', next)
    setRoute({ pathname: target.pathname.replace(/\/$/, '') || '/admin', search: target.search })
    setMobileNavOpen(false)
    setAccountOpen(false)
    setSearch('')
    window.scrollTo({ top: 0, behavior: 'auto' })
  }

  const matches = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return []
    const deliveries = userHasSection(user, 'deliveries')
      ? frame.data.deliveries.filter((delivery) => `${delivery.id} ${delivery.pickup} ${delivery.drop}`.toLowerCase().includes(query)).slice(0, 5).map((delivery) => ({ label: delivery.id, detail: `${delivery.pickup} → ${delivery.drop}`, path: `/admin/deliveries/${delivery.id}`, type: 'Delivery' }))
      : []
    const partners = userHasSection(user, 'partners')
      ? frame.data.partners.filter((partner) => `${partner.id} ${partner.name} ${partner.serviceAreas.join(' ')}`.toLowerCase().includes(query)).slice(0, 4).map((partner) => ({ label: partner.name, detail: `${partner.id} · ${partner.availability}`, path: `/admin/partners/${partner.id}`, type: 'Partner' }))
      : []
    return [...deliveries, ...partners].slice(0, 7)
  }, [frame.data.deliveries, frame.data.partners, search, user])

  function submitSearch() {
    if (matches.length) open(matches[0].path)
    else if (search.trim()) open(`/admin/deliveries?q=${encodeURIComponent(search.trim())}`)
  }

  const query = new URLSearchParams(route.search)
  const partnersView = query.get('view')
  const batchOrderIds = (query.get('orders') ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  const deliveryMatch = route.pathname.match(/^\/admin\/deliveries\/([^/]+)(?:\/(assign))?$/)
  const partnerMatch = route.pathname.match(/^\/admin\/partners\/([^/]+)$/)
  const isAssignmentRoute = Boolean(deliveryMatch?.[2])
  const isDeliveryDetail = Boolean(deliveryMatch && !deliveryMatch[2])
  const selectedDelivery = deliveryMatch ? frame.data.deliveries.find((delivery) => delivery.id === decodeURIComponent(deliveryMatch[1])) : undefined
  const selectedPartnerId = partnerMatch ? decodeURIComponent(partnerMatch[1]) : ''
  const isBatchComposer = route.pathname === '/admin/batches/new'
  const batchMatch = route.pathname.match(/^\/admin\/batches\/([^/]+)$/)
  const isBatchDetail = Boolean(batchMatch && !isBatchComposer)
  const selectedBatchId = isBatchDetail && batchMatch ? decodeURIComponent(batchMatch[1]) : ''
  const selectedBatch = selectedBatchId ? frame.data.batches.find((batch) => batch.id === selectedBatchId) : undefined

  function canOpenRoute(pathname: string) {
    if (mainAdmin) return true
    if (pathname === '/admin' || pathname === '/admin/notifications') return true
    if (pathname === '/admin/support') return userCan(user, 'partner-management')
    if (pathname === '/admin/kyc' || pathname === '/admin/administrators') return false
    if (pathname === '/admin/settings') return userHasSection(user, 'settings')
    if (pathname === '/admin/audit-logs') return userHasSection(user, 'audit-logs')
    if (pathname === '/admin/tracking') return userHasSection(user, 'deliveries')
    if (pathname === '/admin/deliveries' || pathname.startsWith('/admin/deliveries/')) return userHasSection(user, 'deliveries')
    if (pathname === '/admin/backend-intake') return userHasSection(user, 'deliveries')
    if (pathname === '/admin/batches' || pathname.startsWith('/admin/batches/')) return userHasSection(user, 'deliveries')
    if (pathname === '/admin/partners' || pathname.startsWith('/admin/partners/')) return userHasSection(user, 'partners')
    return false
  }

  const pageTitle = activeLabel === 'Overview' ? 'Operations Overview'
    : activeLabel === 'Order intake' ? 'Backend order intake'
      : activeLabel === 'Deliveries' ? isAssignmentRoute ? `Assign partner · ${selectedDelivery?.id ?? ''}` : isDeliveryDetail ? `Delivery ${selectedDelivery?.id ?? ''}` : 'Deliveries'
      : activeLabel === 'Batches' ? isBatchComposer ? 'Create batch' : isBatchDetail ? `Batch ${selectedBatchId}` : 'Batches'
        : activeLabel === 'Partners' ? partnerMatch ? `Partner · ${selectedPartnerId}` : partnersView === 'new' ? 'Create partner' : partnersView === 'app' ? 'Partner app data' : partnersView === 'activity' ? 'Partner activity' : 'All partners'
          : activeLabel === 'Live Tracking' ? 'Live Tracking'
            : activeLabel === 'Administrators' ? 'Administrators'
              : activeLabel === 'KYC Review' ? 'KYC Review'
                : activeLabel
  const pageSubtitle = activeLabel === 'Overview' ? 'A clear view of the delivery queue, partner availability, and operational exceptions.'
    : activeLabel === 'Order intake' ? 'Manually verify Seller order information and create jobs through the trusted DELIVERY backend.'
      : activeLabel === 'Deliveries' ? isAssignmentRoute ? '' : isDeliveryDetail ? 'Operational record, assignment history, and delivery milestones.' : 'Search, filter, assign, and review delivery jobs.'
      : activeLabel === 'Batches' ? isBatchComposer ? 'Select eligible orders, review the route, and assign one partner.' : isBatchDetail ? 'Planned stop sequence, individual order progress, and batch activity.' : 'Group eligible orders, assign one partner, and monitor every order independently.'
        : activeLabel === 'Partners' ? partnerMatch ? 'Verification, eligibility, availability, and delivery history.' : partnersView === 'new' ? 'Create a partner directory record. Mandatory KYC documents are queued as missing.' : partnersView === 'app' ? 'Read-only delivery_app records synced from the partner backend.' : partnersView === 'activity' ? 'Audit partner activity and suspend or restore a partner when required.' : 'Review all delivery partners, availability, verification, and assignment eligibility.'
          : activeLabel === 'Live Tracking' ? 'Monitor accepted and in-progress deliveries published by delivery_app.'
            : activeLabel === 'Administrators' ? 'Main administrators have full access. Restricted administrators only receive the sections and actions selected here.'
              : activeLabel === 'KYC Review' ? 'Review onboarding KYC applications from this console and delivery_app. Main administrator approval only.'
                : activeLabel === 'Notifications' ? 'Event-driven operational notifications.'
                  : activeLabel === 'Support' ? 'Partner support tickets raised from delivery_app.'
                    : activeLabel === 'Audit Logs' ? 'Append-only history of administrative operations.'
                      : 'Operational configuration and live partner synchronization.'

  const routeKnown = ['/admin', '/admin/deliveries', '/admin/backend-intake', '/admin/batches', '/admin/tracking', '/admin/partners', '/admin/kyc', '/admin/notifications', '/admin/support', '/admin/audit-logs', '/admin/settings', '/admin/administrators'].includes(routePath) || Boolean(deliveryMatch || partnerMatch || batchMatch)
  const accessDenied = routeKnown && !canOpenRoute(routePath)
  const showHeading = routeKnown && !isAssignmentRoute && !accessDenied
  const partnerViewLabel = partnersView === 'new' ? 'Create partner' : partnersView === 'app' ? 'Partner app data' : partnersView === 'activity' ? 'Partner activity' : ''
  const breadcrumbs = isDeliveryDetail && selectedDelivery ? [{ label: 'Overview', path: '/admin' }, { label: 'Deliveries', path: '/admin/deliveries' }, { label: selectedDelivery.id }] : isBatchDetail ? [{ label: 'Overview', path: '/admin' }, { label: 'Batches', path: '/admin/batches' }, { label: selectedBatchId }] : isBatchComposer ? [{ label: 'Overview', path: '/admin' }, { label: 'Batches', path: '/admin/batches' }, { label: 'Create batch' }] : partnerMatch ? [{ label: 'Overview', path: '/admin' }, { label: 'Partners', path: '/admin/partners' }, { label: selectedPartnerId }] : activeLabel === 'Overview' ? undefined : activeLabel === 'Partners' && partnerViewLabel ? [{ label: 'Overview', path: '/admin' }, { label: 'Partners', path: '/admin/partners' }, { label: partnerViewLabel }] : [{ label: 'Overview', path: '/admin' }, { label: activeLabel }]

  function signOut() {
    clearAdminSession()
    setAccountOpen(false)
    setMobileNavOpen(false)
    setSearch('')
    onSignedOut()
  }

  if (!user.provisioned) {
    return <div className="access-denied-shell">
      <section className="access-denied-card">
        <BrandMark />
        <span className="eyebrow">ADMINISTRATOR ACCESS</span>
        <h1>Access not provisioned</h1>
        <p><strong>{user.email}</strong> does not have an active administrator record in this console. Ask a main administrator to add your email and choose your sections and actions, then sign in again.</p>
        <div className="access-denied-note"><Icon name="shield" size={15} /><span>Firebase Authentication proves who you are. The main administrator controls what this console allows.</span></div>
        <Button variant="primary" onClick={signOut}><Icon name="logout" size={15} />Sign out</Button>
      </section>
    </div>
  }

  return <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''} ${mobileNavOpen ? 'mobile-nav-open' : ''}`}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar">
      <div className="brand-lockup"><BrandMark /><div><strong>PicDrop <span>+</span> HopNgo</strong><small>Delivery Operations</small></div></div>
      <div className="sidebar-environment"><span className="environment-dot" />INTERNAL CONSOLE</div>
      <nav className="side-nav" id="primary-navigation" aria-label="Main navigation">
        <span className="side-nav-label">OPERATIONS</span>
        {visibleNavItems.map((item) => <button key={item.path} className={`nav-item ${isActive(routePath, item.path) ? 'active' : ''}`} onClick={() => open(item.path)} data-label={item.label} aria-label={item.label} aria-current={isActive(routePath, item.path) ? 'page' : undefined}><Icon name={item.icon} size={18} /><span>{item.label}</span>{item.label === 'Notifications' && unreadCount > 0 && <b className="nav-count">{unreadCount}</b>}</button>)}
      </nav>
      <div className="sidebar-bottom"><div className="side-support-note"><Icon name="shield" size={15} /><span>Firebase secured<br />Authorized operators</span></div><button className="profile-card" onClick={() => setAccountOpen(true)} aria-haspopup="dialog" title="Open account details"><span className="avatar">{initials(frame.data.user.name)}</span><span className="profile-copy"><strong>{frame.data.user.name}</strong><small>{frame.data.user.role}</small></span><Icon name="more" size={16} /></button></div>
    </aside>

    <div className="main-area">
      <header className="topbar">
        <button className="sidebar-toggle" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!collapsed} aria-controls="primary-navigation" title={collapsed ? 'Expand navigation' : 'Collapse navigation'} onClick={() => setCollapsed((value) => !value)}><Icon name="menu" size={18} /></button>
        <button className="mobile-menu-button" aria-label={mobileNavOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={mobileNavOpen} aria-controls="primary-navigation" onClick={() => setMobileNavOpen((value) => !value)}><Icon name="menu" size={19} /></button>
        <div className="topbar-breadcrumb"><span>Delivery Operations</span><Icon name="chevron" size={13} /><strong>{isDeliveryDetail ? selectedDelivery?.id ?? 'Delivery' : isAssignmentRoute ? 'Assignment' : isBatchDetail ? selectedBatchId : isBatchComposer ? 'Create batch' : partnerMatch ? selectedPartnerId : activeLabel}</strong></div>
        <div className="topbar-spacer" />
        <div className="global-search-wrap"><label className="global-search"><Icon name="search" size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') submitSearch(); if (event.key === 'Escape') setSearch('') }} placeholder="Search deliveries, partners…" aria-label="Search deliveries and partners" /><kbd>⌘ K</kbd></label>
          {search.trim() && <div className="global-search-results">{matches.length ? matches.map((item) => <button key={item.path} onClick={() => open(item.path)}><span className="search-result-icon"><Icon name={item.type === 'Delivery' ? 'deliveries' : 'partners'} size={15} /></span><span><strong>{item.label}</strong><small>{item.detail}</small></span><small>{item.type}</small></button>) : <button onClick={submitSearch}><span className="search-result-icon"><Icon name="search" size={15} /></span><span><strong>Search deliveries for “{search}”</strong><small>Open filtered delivery list</small></span><Icon name="arrow" size={14} /></button>}</div>}
        </div>
        <button className={`topbar-notification ${activeLabel === 'Notifications' ? 'topbar-selected' : ''}`} onClick={() => open('/admin/notifications')} aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}><Icon name="notifications" size={18} />{unreadCount > 0 && <span>{unreadCount > 9 ? '9+' : unreadCount}</span>}</button>
        <button className="topbar-user" onClick={() => setAccountOpen(true)} aria-label={`${initials(frame.data.user.name)} ${frame.data.user.name} ${frame.data.user.role} — open account details`} aria-haspopup="dialog" title="Administrator account"><span className="avatar avatar-small">{initials(frame.data.user.name)}</span><Icon name="chevron" size={14} /></button>
      </header>

      {mobileNavOpen && <button className="mobile-nav-backdrop" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}

      <main className="page-content" id="main-content">
        {!storageAvailable && <div className="storage-warning"><Icon name="alert" size={16} /><span>Browser storage is unavailable. Changes may not persist after refresh.</span></div>}
        {showHeading && <PageHeading title={pageTitle} subtitle={pageSubtitle} breadcrumbs={breadcrumbs} onNavigate={open} />}
        {accessDenied && <div className="route-not-found"><Icon name="lock" size={22} /><h2>Administrator access required</h2><p>Your account does not have access to this section. Ask a main administrator to update your sections and actions.</p><Button variant="primary" onClick={() => open('/admin')}>Back to overview</Button></div>}
        {!accessDenied && <Suspense fallback={<RouteLoading />}>
          <>{routePath === '/admin' && <OverviewPage data={frame.data} open={open} />}
          {routePath === '/admin/deliveries' && <DeliveriesPage data={frame.data} open={open} statusFromUrl={query.get('status') ?? undefined} initialSearch={query.get('q') ?? ''} dateFromUrl={query.get('date') ?? undefined} endDateFromUrl={query.get('to') ?? undefined} scopeFromUrl={query.get('scope') ?? undefined} />}
          {routePath === '/admin/backend-intake' && <BackendIntakePage open={open} />}
          {routePath === '/admin/batches' && <BatchesPage data={frame.data} open={open} />}
          {isBatchComposer && <BatchComposerPage data={frame.data} open={open} initialOrderIds={batchOrderIds} />}
          {isBatchDetail && selectedBatch && <BatchDetailPage data={frame.data} open={open} batchId={selectedBatchId} />}
          {isBatchDetail && !selectedBatch && <div className="route-not-found"><Icon name="alert" size={22} /><h2>Batch not found</h2><p>The requested batch is not in the shared workflow state.</p><Button onClick={() => open('/admin/batches')}>Back to batches</Button></div>}
          {routePath === '/admin/tracking' && <TrackingPage data={frame.data} open={open} />}
          {isDeliveryDetail && selectedDelivery && <DeliveryDetailPage data={frame.data} delivery={selectedDelivery} open={open} />}
          {isAssignmentRoute && selectedDelivery && <AssignmentPage data={frame.data} delivery={selectedDelivery} open={open} />}
          {deliveryMatch && !selectedDelivery && <div className="route-not-found"><Icon name="alert" size={22} /><h2>Delivery not found</h2><p>The requested record is not available.</p><Button onClick={() => open('/admin/deliveries')}>Back to deliveries</Button></div>}
          {routePath === '/admin/partners' && <PartnersPage data={frame.data} open={open} viewFromUrl={partnersView ?? undefined} />}
          {routePath === '/admin/kyc' && <KycReviewPage data={frame.data} open={open} />}
          {partnerMatch && <PartnerProfilePage data={frame.data} open={open} partnerId={selectedPartnerId} initialDocumentId={query.get('document')} initialEdit={query.get('edit') === 'details'} />}
          {routePath === '/admin/notifications' && <NotificationsPage data={frame.data} open={open} />}
          {routePath === '/admin/support' && <SupportTicketsPage data={frame.data} open={open} ticketFromUrl={query.get('ticket') ?? undefined} />}
          {routePath === '/admin/audit-logs' && <AuditLogsPage data={frame.data} />}
          {routePath === '/admin/settings' && <SettingsPage data={frame.data} initialTab={query.get('tab') ?? undefined} />}
          {routePath === '/admin/administrators' && <AdministratorsPage data={frame.data} />}
        </></Suspense>}
        {!routeKnown && <div className="route-not-found"><Icon name="search" size={22} /><h2>Page not found</h2><p>This route is not part of the Delivery Operations console.</p><Button variant="primary" onClick={() => open('/admin')}>Go to overview</Button></div>}
      </main>
    </div>
    {toast && <div className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}><span className="toast-icon"><Icon name={toast.kind === 'error' ? 'alert' : toast.kind === 'info' ? 'info' : 'check'} size={15} /></span>{toast.message}<button aria-label="Dismiss notification" onClick={() => setToast(null)}><Icon name="close" size={14} /></button></div>}
    {accountOpen && <AdminAccountDialog user={frame.data.user} session={session} onClose={() => setAccountOpen(false)} onSignOut={signOut} />}
  </div>
}
