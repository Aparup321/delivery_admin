import { useMemo, useState } from 'react'
import type { NotificationCategory, OperationsState } from '../domain/model'
import { userCanReadNotification } from '../domain/admin'
import { Button, EmptyState, Icon, Panel, relativeTime } from '../components/ui'
import { useOperations } from '../state/OperationsProvider'

const categories: Array<NotificationCategory | 'All'> = ['All', 'Delivery Assigned', 'Delivery Delayed', 'Unassigned Delivery', 'Assignment Offer Expired', 'Partner Rejected Offer', 'Delivery Completed', 'Partner Restricted', 'Partner Suspended', 'Partner Support Ticket', 'Document Expired', 'Verification Required', 'Partner Application Approved', 'Partner Application Rejected']

function categoryIcon(category: NotificationCategory) {
  if (category.includes('Delivery')) return category === 'Delivery Completed' ? 'check-circle' : category === 'Delivery Delayed' ? 'alert' : 'deliveries'
  if (category.includes('Offer')) return 'clock'
  if (category.includes('Partner')) return 'partners'
  return 'file'
}

export function NotificationsPage({ data, open }: { data: OperationsState; open: (path: string) => void }) {
  const { frame, dispatch } = useOperations()
  const [category, setCategory] = useState<NotificationCategory | 'All'>('All')
  const [readFilter, setReadFilter] = useState<'All' | 'Unread' | 'Read'>('All')
  const [search, setSearch] = useState('')
  const visible = useMemo(() => data.notifications.filter((notification) => userCanReadNotification(frame.data.user, notification.category)), [data.notifications, frame.data.user])
  const unread = visible.filter((notification) => !notification.readAt).length
  const filtered = useMemo(() => visible.filter((notification) => {
    const query = search.trim().toLowerCase()
    return (category === 'All' || notification.category === category)
      && (readFilter === 'All' || (readFilter === 'Unread' ? !notification.readAt : Boolean(notification.readAt)))
      && (!query || `${notification.title} ${notification.message} ${notification.relatedRecordId} ${notification.category}`.toLowerCase().includes(query))
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [visible, category, readFilter, search])

  function follow(notificationId: string, path: string) {
    dispatch({ type: 'notification.read', notificationId })
    open(path)
  }

  function destination(notification: OperationsState['notifications'][number]) {
    return notification.category === 'Partner Support Ticket' && notification.relatedRecordId
      ? `/admin/support?ticket=${encodeURIComponent(notification.relatedRecordId)}`
      : notification.relatedPath
  }

  return <div className="page-stack">
    <Panel className="notifications-panel">
      <div className="notification-toolbar"><div><span className="unread-count">{unread}</span><span>unread notification{unread === 1 ? '' : 's'}</span></div><div className="notification-actions"><Button size="small" variant="quiet" onClick={() => dispatch({ type: 'notification.read-all' })} disabled={!unread}><Icon name="check" size={14} />Mark all as read</Button></div></div>
      <div className="filter-toolbar notification-filters"><label className="search-control"><Icon name="search" size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search notifications" aria-label="Search notifications" /></label><label className="filter-control"><span>Category</span><select value={category} onChange={(event) => setCategory(event.target.value as NotificationCategory | 'All')}>{categories.map((value) => <option key={value}>{value}</option>)}</select></label><label className="filter-control"><span>Read state</span><select value={readFilter} onChange={(event) => setReadFilter(event.target.value as typeof readFilter)}><option>All</option><option>Unread</option><option>Read</option></select></label></div>
      <div className="notification-list">{filtered.map((notification) => <article key={notification.id} className={`notification-row ${notification.readAt ? 'is-read' : 'is-unread'}`}>
        <span className={`notification-type-icon notification-type-${notification.category.toLowerCase().replace(/\s+/g, '-')}`}><Icon name={categoryIcon(notification.category)} size={17} /></span>
        <div className="notification-copy"><div className="notification-title-line"><strong>{notification.title}</strong>{!notification.readAt && <span className="unread-pill">Unread</span>}</div><p>{notification.message}</p><div className="notification-meta"><span>{notification.category}</span><i />{relativeTime(notification.createdAt)}<i />Ref {notification.relatedRecordId}</div></div>
        <div className="notification-row-actions">{!notification.readAt && <Button size="small" variant="quiet" onClick={() => dispatch({ type: 'notification.read', notificationId: notification.id })}>Mark read</Button>}<Button size="small" onClick={() => follow(notification.id, destination(notification))}>{notification.category === 'Partner Support Ticket' ? 'View ticket' : 'Open record'} <Icon name="arrow" size={14} /></Button></div>
      </article>)}{filtered.length === 0 && <EmptyState title="No notifications found" detail={visible.length ? 'Try another category, read state, or search.' : 'Notifications are generated by delivery and partner operations in this console.'} />}</div>
      <div className="notification-history-note"><Icon name="info" size={14} />Notification history is generated by recorded events. No email, SMS, push provider, or external service is connected.</div>
    </Panel>
  </div>
}
