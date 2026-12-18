import type { Store } from '../db/store'
import type { Inventory } from '../domain/inventory'
import { buildInventory, mpnKey } from '../domain/inventory'
import type { OrderLine, Purchase } from '../domain/types'
import { sha256Hex } from '../util/crypto'
import { findColumns, normalizeHeader, parseCount, parseCsv } from './csv'

type OrderField = keyof OrderLine

// Header names as exported by Digi-Key, Mouser and LCSC order history.
const ALIASES: Record<OrderField, string[]> = {
  orderNumber: ['ordernumber', 'orderno', 'order#', 'orderid', 'salesorder', 'salesorder#', 'salesordernumber'],
  orderDate: ['orderdate', 'dateordered', 'date', 'purchasedate'],
  supplier: ['supplier', 'distributor', 'vendor'],
  unitPrice: ['unitprice', 'price', 'priceusd', 'unitpriceusd'],
  total: ['extendedprice', 'orderprice', 'extusd', 'totalprice', 'linetotal'],
  currency: ['currency', 'currencycode'],
  reference: ['customerreference', 'customer#', 'customerno', 'po#', 'ponumber'],
  mpn: [
    'manufacturerpartnumber',
    'manufacturepartnumber',
    'mfrpartnumber',
    'mfr#',
    'mfrno',
    'mfrpart#',
    'mpn',
  ],
  distributorPn: [
    'digikeypartnumber',
    'digikeypart#',
    'mouser#',
    'mouserno',
    'mouserpartnumber',
    'lcscpartnumber',
    'lcsc#',
    'lcscpart#',
    'distributorpartnumber',
    'supplierpartnumber',
    'partnumber',
  ],
  qty: ['quantity', 'orderqty', 'qty', 'quantityordered', 'orderedqty'],
  description: ['description', 'desc', 'productdescription'],
  manufacturer: ['manufacturer', 'manufacturername', 'mfr', 'brand'],
  package: ['package', 'packagecase'],
}

/** Read an order-history CSV exported from a distributor's website. */
export function parseOrderCsv(csv: string): OrderLine[] {
  return parseOrderTable(csv).map(({ line }) => line)
}

export function parseOrderTable(csv: string) {
  const rows = parseCsv(csv)
  const found = findColumns<OrderField>(rows, ALIASES, [['mpn', 'distributorPn'], ['qty', 'description']])
  if (!found) {
    throw new Error(
      'Could not find the order columns. The file needs a header row with a ' +
        'part number column and a quantity or description column.',
    )
  }
  const { headerRow, columns } = found
  // Single-order exports sometimes place the order number/date above the table.
  const preamble = new Map<string, string>()
  for (const row of rows.slice(0, headerRow)) {
    const [name, ...inline] = row[0].split(':')
    const value = inline.join(':').trim() || row[1]
    if (value) preamble.set(normalizeHeader(name), value)
  }
  const metadata = (field: OrderField) =>
    ALIASES[field].map((key) => preamble.get(key)).find(Boolean)
  const header = rows.slice(0, headerRow + 1).flat().join(' ')
  const vendor = /mouser/i.test(header) ? 'Mouser'
    : /lcsc/i.test(header) ? 'LCSC'
    : /digi[- ]?key/i.test(header) ? 'Digi-Key' : undefined
  const lines: { line: OrderLine; headers: string[]; values: string[] }[] = []
  for (const row of rows.slice(headerRow + 1)) {
    const get = (field: OrderField) => {
      const index = columns[field]
      const value = index === undefined ? '' : (row[index] ?? '')
      return value || undefined
    }
    const line: OrderLine = {
      orderNumber: get('orderNumber') ?? metadata('orderNumber'),
      orderDate: get('orderDate') ?? metadata('orderDate'),
      supplier: get('supplier') ?? metadata('supplier') ?? vendor ??
        (/-ND$/i.test(get('distributorPn') ?? '') ? 'Digi-Key' : undefined),
      unitPrice: get('unitPrice'),
      total: get('total'),
      currency: get('currency'),
      reference: get('reference'),
      mpn: get('mpn'),
      qty: parseCount(get('qty')),
      description: get('description'),
      manufacturer: get('manufacturer'),
      distributorPn: get('distributorPn'),
      package: get('package'),
    }
    // Skip totals and blank lines.
    if (!line.mpn && !line.distributorPn) continue
    if (!line.mpn && !line.description && !line.qty) continue
    lines.push({ line, headers: rows[headerRow], values: row })
  }
  if (lines.length === 0) throw new Error('The file has no order lines.')
  return lines
}

// Preserve repeated identical rows within a file while making re-imports idempotent.
export async function readPurchases(csv: string, fileName: string): Promise<Purchase[]> {
  const seen = new Map<string, number>()
  return Promise.all(parseOrderCsv(csv).map(async (line, lineIndex) => {
    const key = JSON.stringify([line.orderNumber ? undefined : fileName, line])
    const occurrence = seen.get(key) ?? 0
    seen.set(key, occurrence + 1)
    const id = await sha256Hex(new TextEncoder().encode(`${key}/${occurrence}`))
    return { ...line, fileName, id, lineIndex }
  }))
}

export function planImport(inv: Inventory, purchases: Purchase[]) {
  const pending = new Set(inv.pendingOrders.map((o) => o.id))
  const linked = new Map<string, string>()
  const parts = new Map<string, string | null>()
  function remember(number: string | undefined, id: string) {
    const key = mpnKey(number)
    if (key) parts.set(key, parts.has(key) && parts.get(key) !== id ? null : id)
  }
  for (const p of inv.parts) remember(p.mpn, p.id)
  for (const [partId, history] of inv.ordersByPart) {
    for (const o of history) {
      linked.set(o.id, partId)
      remember(o.distributorPn, partId)
    }
  }
  return purchases.map((o) => {
    // Re-importing must not silently accept a line left unchecked at intake.
    if (pending.has(o.id)) return o
    const key = mpnKey(o.mpn)
    const partId = linked.get(o.id) ?? parts.get(key || mpnKey(o.distributorPn))
    return partId ? { ...o, partId } : o
  })
}

/** Link unambiguous pending lines to existing inventory without recording new stock. */
export async function autoMatchPendingOrders(store: Store) {
  const { db } = store
  return db.transaction('rw', db.tables, async () => {
    const [parts, orders] = await Promise.all([db.parts.toArray(), db.orders.toArray()])
    const inv = buildInventory([], parts.filter(p => !p.deleted), [], [], orders.filter(o => !o.deleted))
    const candidates = new Map<string, Set<string>>()
    const add = (key: string | undefined, partId: string) => {
      if (!key) return
      const ids = candidates.get(key) ?? new Set<string>()
      ids.add(partId)
      candidates.set(key, ids)
    }
    const supplierKey = (supplier?: string, number?: string) => {
      const name = supplier?.trim().toLowerCase()
      const pn = mpnKey(number)
      return name && pn ? `${name}:${pn}` : undefined
    }
    for (const part of inv.parts) {
      add(mpnKey(part.mpn), part.id)
      add(supplierKey('LCSC', part.specs.LCSC), part.id)
      for (const line of inv.ordersByPart.get(part.id) ?? []) {
        add(supplierKey(line.supplier, line.distributorPn), part.id)
      }
    }

    const changes = inv.pendingOrders.flatMap(line => {
      const keys = [
        mpnKey(line.mpn || line.distributorPn),
        supplierKey(line.supplier, line.distributorPn),
      ]
      const matches = new Set(keys.flatMap(key => key ? [...(candidates.get(key) ?? [])] : []))
      const [partId] = matches
      return matches.size === 1 ? [{ table: 'orders' as const, id: line.id, fields: { partId } }] : []
    })
    await store.write(changes)
    return { matched: changes.length, remaining: inv.pendingOrders.length - changes.length }
  })
}

export function pendingMatches(inv: Inventory, mpn?: string, distributorPn?: string) {
  const keys = new Set([mpnKey(mpn), mpnKey(distributorPn)].filter(Boolean))
  return inv.pendingOrders.filter((o) =>
    keys.has(mpnKey(o.mpn)) || keys.has(mpnKey(o.distributorPn)))
}

export interface OrderBatch {
  lines: Purchase[]
  sources: Map<string, string>
  reports: { name: string; added: number; skipped: number; error?: string }[]
}

export async function readOrderBatch(files: Pick<File, 'name' | 'text'>[]): Promise<OrderBatch> {
  const batch: OrderBatch = { lines: [], sources: new Map(), reports: [] }
  const seen = new Set<string>()
  // Parse one export at a time. The first occurrence of an overlapping line
  // owns its CSV reference, including the row index within that file.
  for (const file of files) {
    const name = file.name
    try {
      const csv = await file.text()
      const fileId = await sha256Hex(new TextEncoder().encode(csv))
      const lines = await readPurchases(csv, name)
      let added = 0
      for (const line of lines) {
        if (seen.has(line.id)) continue
        seen.add(line.id)
        batch.lines.push({ ...line, fileId })
        added++
      }
      if (added) batch.sources.set(fileId, csv)
      batch.reports.push({ name, added, skipped: lines.length - added })
    } catch (e) {
      batch.reports.push({ name, added: 0, skipped: 0, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return batch
}

// Commit the entire selection in one transaction, including the original CSVs.
export async function saveOrders(store: Store, entries: Purchase[], sources: Map<string, string>) {
  const importedAt = Date.now()
  await store.write([
    ...Array.from(sources, ([id, csv]) => ({
      table: 'orderFiles' as const, id, fields: { csv },
    })),
    ...entries.map(({ id, ...fields }) => ({
      table: 'orders' as const, id, fields: { ...fields, importedAt },
    })),
  ])
}

export function groupOrders(lines: Purchase[]) {
  const groups = new Map<string, Purchase[]>()
  for (const line of lines) {
    const key = line.orderNumber
      ? JSON.stringify([line.supplier?.toLowerCase(), line.orderNumber])
      : JSON.stringify([line.fileName])
    const group = groups.get(key)
    if (group) group.push(line)
    else groups.set(key, [line])
  }
  return [...groups.values()].map((items) => {
    items.sort((a, b) => (a.lineIndex ?? 0) - (b.lineIndex ?? 0))
    return {
      items,
      importedAt: items.reduce((t, o) => Math.max(t, o.importedAt ?? 0), 0),
    }
  }).sort((a, b) => b.importedAt - a.importedAt)
}

export function matchesOrder(inv: Inventory, o: Purchase, query: string) {
  const part = o.partId && inv.partById.get(o.partId)
  const text = [
    o.mpn, o.distributorPn, o.manufacturer, o.description, o.package, o.reference,
    o.supplier, o.orderNumber, o.fileName, o.orderDate,
    ...(part ? [part.mpn, part.description, part.manufacturer, part.category, ...part.tags] : []),
  ].join(' ').toLowerCase().replace(/[-_.]/g, '')
  return query.toLowerCase().trim().split(/\s+/).every((q) => text.includes(q.replace(/[-_.]/g, '')))
}
