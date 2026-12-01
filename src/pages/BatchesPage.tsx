import { useMemo, useState } from 'react'
import { userCan } from '../domain/admin'
import { batchStatusFor } from '../domain/batches'
import type { BatchStatus, DeliveryBatch, OperationsState } from '../domain/model'
import { Button, EmptyState, Icon, Panel, StatusBadge, formatDate } from '../components/ui'
import { useOperations } from '../state/OperationsProvider'

const filters: Array<BatchStatus | 'All'> = [
  'All',
  'Pending assignment',
  'Assigned',
  'Accepted',
  'In progress',
  'Partially completed',
  'Completed',
  'Cancelled',
]

function ordersFor(data: OperationsState, batch: DeliveryBatch) {
  return batch.orderIds
    .map((id) => data.deliveries.find((delivery) => delivery.id === id))
    .filter((delivery): delivery is NonNullable<typeof delivery> => Boolean(delivery))
}

export function BatchesPage({ data, open }: { data: OperationsState; open: (path: string) => void }) {
  const { frame } = useOperations()
  const [status, setStatus] = useState<BatchStatus | 'All'>('All')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const pageSize = 10
  const canCreate = userCan(frame.data.user, 'delivery-management')

  const rows = useMemo(() => data.batches.map((batch) => {
    const orders = ordersFor(data, batch)
    const partner = batch.partnerId ? data.partners.find((item) => item.id === batch.partnerId) : undefined
    return {
      batch,
      orders,
      partner,
      status: batchStatusFor(batch, data.deliveries),
      first: orders[0],
      last: orders[orders.length - 1],
    }
  }).filter((row) => {
    const query = search.trim().toLowerCase()
    const text = [row.batch.id, row.partner?.name ?? '', row.partner?.id ?? '', ...row.orders.map((order) => `${order.id} ${order.pickup} ${order.drop}`)].join(' ').toLowerCase()
    return (status === 'All' || row.status === status) && (!query || text.includes(query))
  }).sort((left, right) => right.batch.createdAt.localeCompare(left.batch.createdAt)), [data, search, status])

  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const visible = rows.slice((page - 1) * pageSize, page * pageSize)
  const pendingCount = data.batches.filter((batch) => batchStatusFor(batch, data.deliveries) === 'Pending assignment').length

  return <div className="page-stack">
    <Panel className="records-panel">
      <div className="records-topline">
        <div className="records-count"><strong>{rows.length}</strong><span>delivery batches</span><span className="dot-separator" />{pendingCount} pending assignment</div>
        <div className="records-actions"><Button size="small" variant="primary" disabled={!canCreate} title={canCreate ? undefined : 'Delivery management access required'} onClick={() => open('/admin/batches/new')}><Icon name="plus" size={15} />Create batch</Button></div>
      </div>
      <div className="filter-toolbar">
        <label className="search-control"><Icon name="search" size={16} /><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} placeholder="Search batch, order, partner, or area" aria-label="Search batches" /></label>
        <label className="filter-control"><span>Status</span><select value={status} onChange={(event) => { setStatus(event.target.value as BatchStatus | 'All'); setPage(1) }}>{filters.map((value) => <option key={value}>{value}</option>)}</select></label>
      </div>
      <div className="table-scroll">
        <table className="data-table batch-table">
          <thead><tr><th>Batch</th><th>Orders</th><th>Partner</th><th>Route</th><th>Created</th><th>Status</th><th aria-label="Actions" /></tr></thead>
          <tbody>{visible.map(({ batch, orders, partner, status: batchStatus, first, last }) => <tr key={batch.id}>
            <td><button className="record-id" onClick={() => open(`/admin/batches/${batch.id}`)}>{batch.id}</button><small className="cell-subtext">{batch.createdBy}</small></td>
            <td><strong>{orders.length}</strong><small className="cell-subtext">{orders.filter((order) => order.status === 'Completed').length} delivered · {orders.filter((order) => order.status === 'Cancelled').length} cancelled</small></td>
            <td>{partner ? <span className="partner-cell"><span className="mini-avatar">{partner.name.split(' ').map((part) => part[0]).join('').replace('.', '')}</span><span><b>{partner.name}</b><small>{partner.id}</small></span></span> : <span className="unassigned-cell">Unassigned</span>}</td>
            <td><span className="route-cell">{first?.pickup ?? '—'}<Icon name="arrow" size={13} />{last?.drop ?? '—'}</span><small className="cell-subtext">{batch.route ? `${batch.route.totalDistanceKm} km · ${batch.route.totalDurationMinutes} min` : 'Route not calculated'}</small></td>
            <td>{formatDate(batch.createdAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
            <td><StatusBadge status={batchStatus} /></td>
            <td><button className="row-open-button" onClick={() => open(`/admin/batches/${batch.id}`)} aria-label={`Open ${batch.id}`}><Icon name="arrow" size={15} /></button></td>
          </tr>)}</tbody>
        </table>
        {visible.length === 0 && <EmptyState title="No batches match" detail={data.batches.length ? 'Change the status filter or search to see other batches.' : 'Select two or more eligible deliveries to create the first batch.'} action={!data.batches.length && canCreate ? <Button variant="primary" onClick={() => open('/admin/batches/new')}><Icon name="plus" size={15} />Create batch</Button> : undefined} />}
      </div>
      <div className="table-footer"><span>Showing {rows.length ? (page - 1) * pageSize + 1 : 0}–{Math.min(page * pageSize, rows.length)} of {rows.length}</span><div className="pagination"><Button size="small" variant="quiet" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</Button><span>Page {page} of {pageCount}</span><Button size="small" variant="quiet" disabled={page >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>Next</Button></div></div>
    </Panel>
  </div>
}
