import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useApp } from '../../app/context'
import { formatQty, partTitle, pathLabel, totalQty } from '../../domain/inventory'
import type { Purchase } from '../../domain/types'
import { autoMatchPendingOrders, groupOrders, matchesOrder, parseOrderTable } from '../../import/orders'
import { saveFile } from '../../platform/files'
import { OrderDetails } from '../OrderDetails'
import { Button, Card, EmptyState, Icon, Input, PageHeader, count, errorText, useToast } from '../kit'
import { ImportOrdersButton } from './settings/DataSection'

function title(o: Purchase) {
  return o.orderNumber ? `Order #${o.orderNumber}` : o.fileName
}

function PartSearch() {
  const [params, setParams] = useSearchParams()
  return (
    <Input type="search" aria-label="Search parts and orders"
      placeholder="Part number, description, supplier or order"
      value={params.get('q') ?? ''}
      onChange={(e) => setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })} />
  )
}

export function OrdersPage() {
  const { inv, store } = useApp()
  const toast = useToast()
  const [matching, setMatching] = useState(false)
  const matchPending = async () => {
    setMatching(true)
    try {
      const { matched, remaining } = await autoMatchPendingOrders(store)
      toast(`Linked ${count(matched, 'order line')}. ${remaining} still pending.`)
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      setMatching(false)
    }
  }
  const [params] = useSearchParams()
  const query = params.get('q')?.trim() ?? ''
  const groups = useMemo(() => groupOrders(inv.orders), [inv.orders])
  const results = groups.map(({ items }) => ({
    items, hits: query ? items.filter((o) => matchesOrder(inv, o, query)) : items,
  })).filter(({ hits }) => hits.length)

  return (
    <>
      <PageHeader title="Orders" actions={<ImportOrdersButton />} />
      <div className="space-y-3 p-3">
        <PartSearch />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted">{count(results.length, 'order')} {query && 'found'}</p>
          {inv.pendingOrders.length > 0 && (
            <Button small busy={matching} onClick={matchPending}>Auto-match pending intake</Button>
          )}
        </div>
        {results.length === 0 && (
          <EmptyState title={query ? 'No matching orders' : 'No orders yet'}>
            {query ? 'Try another part number or description.' : 'Import a CSV to see purchases and current stock here.'}
          </EmptyState>
        )}
        {results.map(({ items, hits }) => {
          const first = items[0]
          const pending = items.filter((o) => !o.partId || !inv.partById.has(o.partId)).length
          return (
            <Link key={first.id} to={`/orders/${hits[0].id}`}
              className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4 hover:border-accent">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <h2 className="font-semibold break-all">{title(first)}</h2>
                  <span className="text-sm text-muted">{first.orderDate}</span>
                </div>
                <p className="text-sm">{[first.supplier, count(items.length, 'line'),
                  pending ? `${pending} pending intake` : 'All matched'].filter(Boolean).join(' · ')}</p>
                <p className="truncate text-sm text-muted">
                  {query && `${count(hits.length, 'match', 'matches')} · `}
                  {hits.slice(0, 4).map((o) => o.mpn || o.distributorPn).join(', ')}
                  {hits.length > 4 && ' …'}
                </p>
              </div>
              <Icon name="chevron" className="text-accent" />
            </Link>
          )
        })}
      </div>
    </>
  )
}

function StockSummary({ order }: { order: Purchase }) {
  const { inv } = useApp()
  const part = order.partId && inv.partById.get(order.partId)
  if (!part) return <p className="text-sm font-medium text-accent">Pending intake</p>
  const stock = inv.stockByPart.get(part.id) ?? []
  const { counted, uncounted } = totalQty(inv, part.id)
  return (
    <div className="space-y-1 text-sm">
      <div className="flex flex-wrap justify-between gap-2 font-medium">
        <Link className="break-all text-accent" to={`/part/${part.id}`}>{partTitle(part)}</Link>
        <span>{uncounted ? `${counted} counted · ${count(uncounted, 'uncounted bag')}` : `${counted} in stock`}</span>
      </div>
      {stock.map((bag) => (
        <div key={bag.id} className="flex justify-between gap-2">
          <Link className="break-words text-accent" to={`/locations/${bag.locationId}`}>
            {pathLabel(inv, bag.locationId)}
          </Link>
          <span className="shrink-0">{formatQty(bag) || 'Not counted'}</span>
        </div>
      ))}
    </div>
  )
}

export function OrderPage() {
  const { inv, store } = useApp()
  const { lineId } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const [params] = useSearchParams()
  const query = params.get('q')?.trim() ?? ''
  const items = useMemo(() => groupOrders(inv.orders)
    .find((g) => g.items.some((o) => o.id === lineId))?.items ?? [], [inv.orders, lineId])
  const files = useLiveQuery(async () => {
    const ids = [...new Set(items.flatMap((o) => o.fileId ? [o.fileId] : []))]
    const rows = await store.db.orderFiles.bulkGet(ids)
    return rows.flatMap((r) => r?.csv ? [{ ...r, lines: parseOrderTable(r.csv) }] : [])
  }, [store, items])
  const first = items[0]
  const visible = items.filter((o) => matchesOrder(inv, o, query))
  const selected = visible.find((o) => o.id === lineId)
  const sorted = selected ? [selected, ...visible.filter((o) => o !== selected)] : visible
  return (
    <>
      <PageHeader title={first ? title(first) : 'Order'} onBack={() => navigate(-1)}
        actions={<Link className="text-sm text-accent" to="/orders">All orders</Link>} />
      {first ? (
        <div className="space-y-3 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">{[first.supplier, first.orderDate, count(items.length, 'line')].filter(Boolean).join(' · ')}</p>
            {files?.map((file) => {
              const name = items.find((o) => o.fileId === file.id)?.fileName
              if (!name) return null
              return <Button small key={file.id} icon="download" onClick={() =>
                saveFile(name.replace(/[/\\]/g, '_'), new TextEncoder().encode(file.csv), 'text/csv')
                  .catch((e) => toast(errorText(e), 'error'))}>Full CSV · {name}</Button>
            })}
          </div>
          <PartSearch />
          {query && <p className="text-sm text-muted">{count(visible.length, 'matching line')}</p>}
          {sorted.map((o) => {
            const row = o.lineIndex === undefined ? undefined :
              files?.find((f) => f.id === o.fileId)?.lines[o.lineIndex]
            return (
              <Card key={o.id} className="space-y-3 p-4">
                <OrderDetails order={o} />
                <div className="border-t border-line pt-3"><StockSummary order={o} /></div>
                {row && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted">All CSV fields</summary>
                    <dl className="mt-2 grid grid-cols-2 gap-2 break-words">
                      {row.headers.map((label, i) => (
                        <div key={i}>
                          <dt className="text-xs text-muted">{label || `Column ${i + 1}`}</dt>
                          <dd>{row.values[i] || '—'}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
              </Card>
            )
          })}
        </div>
      ) : <EmptyState title="Order unavailable">Return to All orders to find a purchase.</EmptyState>}
    </>
  )
}
