import { expect, it } from 'vitest'
import { Store } from '../db/store'
import { createPart, recordBag } from '../domain/actions'
import { buildInventory } from '../domain/inventory'
import { buildIndex, search } from '../search'
import { exportZip, importZip } from '../sync/zip'
import { autoMatchPendingOrders, groupOrders, matchesOrder, parseOrderTable, pendingMatches, planImport, readOrderBatch, readPurchases, saveOrders } from './orders'

async function inventory(store: Store) {
  return buildInventory([], await store.db.parts.toArray(), await store.db.stock.toArray(),
    [], await store.db.orders.toArray())
}

const csv = [
  'Order #,Order Date,LCSC Part Number,MPN,Description,Qty,Unit Price,Extended Price',
  'A101,2026-01-01,C1234,NE-555,Timer,20,0.25,5',
  'A102,2026-01-02,C1234,NE-555,Timer,40,0.25,10',
  'A103,2026-01-03,C9876,LED12,Amber diode,30,0.10,3',
  'A104,2026-01-04,C9876,LED12,Amber diode,10,0.10,1',
].join('\n')

it('keeps history separate from stock, links only confirmed lines and restores both states', async () => {
  const store = await Store.open('intake')
  const timer = await createPart(store, { mpn: 'ne555' })
  const { lines, sources } = await readOrderBatch([{ name: 'orders.csv', text: async () => csv }])
  const entries = planImport(await inventory(store), lines)
  await store.write(entries.map(({ id, ...fields }) => ({ table: 'orders', id, fields })))
  const inv = await inventory(store)
  expect(inv.parts).toHaveLength(1)
  expect(inv.stock).toHaveLength(0)
  expect(inv.ordersByPart.get(timer)?.map((o) => o.orderNumber).sort()).toEqual(['A101', 'A102'])
  expect(inv.pendingOrders).toHaveLength(2)
  expect(planImport(inv, await readPurchases(csv, 'copy.csv')).map((o) => o.id))
    .toEqual(lines.map((o) => o.id))
  expect(pendingMatches(inv, 'LED-12')).toHaveLength(2)
  expect(pendingMatches(inv, undefined, 'c9876')).toHaveLength(2)
  const index = buildIndex(inv)
  for (const query of ['A103', 'amber', 'C9876', 'LED12']) {
    expect(search(index, query)).toContainEqual(expect.objectContaining({ kind: 'pending', id: lines[2].id }))
  }
  const bag = { part: { mpn: 'LED12' }, locationId: 'box', qty: 6 }
  const { partId } = await recordBag(store, inv, bag)
  const unchecked = await inventory(store)
  expect(unchecked.pendingOrders).toHaveLength(2)
  await recordBag(store, unchecked, { ...bag, confirmedOrderIds: [lines[2].id] })
  const restored = await Store.open('intake-restore')
  await importZip(restored, (await exportZip(store)).zip)
  const after = await inventory(restored)
  expect(after.pendingOrders.map((o) => o.orderNumber)).toEqual(['A104'])
  expect(after.ordersByPart.get(partId)).toMatchObject([{
    orderNumber: 'A103', qty: 30, supplier: 'LCSC', orderDate: '2026-01-03', unitPrice: '0.10', total: '3',
  }])
  expect(after.stock.map((s) => s.qty)).toEqual([6, 6])
  expect(search(buildIndex(after), 'A103')).toContainEqual(expect.objectContaining({ kind: 'part', id: partId }))
  const refresh = planImport(after, lines)
  expect(refresh[2].partId).toBe(partId)
  expect(refresh[3].partId).toBeUndefined()
  await saveOrders(restored, refresh, sources)
  expect((await inventory(restored)).pendingOrders).toHaveLength(1)
})

it('preserves identical rows, supports distributor-only lines and links multiple lines to a new part', async () => {
  const store = await Store.open('intake-new')
  const lines = await readPurchases('Mouser #,Qty\nABC123,4\nABC123,4', 'new.csv')
  expect(lines[0].id).not.toBe(lines[1].id)
  for (const { id, ...fields } of lines) await store.put('orders', id, fields)
  const inv = await inventory(store)
  const { partId } = await recordBag(store, inv, {
    part: { mpn: 'TMR' }, locationId: 'box',
    confirmedOrderIds: pendingMatches(inv, 'TMR', 'ABC123').map((o) => o.id),
  })
  const after = await inventory(store)
  expect(after.pendingOrders).toEqual([])
  expect(after.ordersByPart.get(partId)).toHaveLength(2)
  expect(after.stock).toHaveLength(1)
})

it('saves and refreshes a fully stocked order with every CSV field and no extra bags', async () => {
  const store = await Store.open('all-stocked')
  const source = [
    'Order Number,MPN,Qty,Custom lot code',
    'P42,ABC-10,50,lotA',
    'P42,DEF-20,100,lotB',
    ',,,Shipping and fees',
  ].join('\n')
  for (const mpn of ['ABC10', 'DEF20']) {
    await recordBag(store, await inventory(store), {
      part: { mpn, description: 'Precision sensor' }, locationId: 'box', qty: 3,
    })
  }
  const { lines, sources } = await readOrderBatch([{ name: 'stocked.csv', text: async () => source }])
  for (let i = 0; i < 2; i++) {
    const entries = planImport(await inventory(store), lines)
    expect(entries).toHaveLength(2)
    expect(entries.every((o) => o.partId)).toBe(true)
    await saveOrders(store, entries, sources)
  }
  const copy = await Store.open('stocked-copy')
  await importZip(copy, (await exportZip(store)).zip)
  const inv = await inventory(copy)
  expect(inv.pendingOrders).toHaveLength(0)
  expect(inv.stock.map((s) => s.qty)).toEqual([3, 3])
  expect(inv.orders).toHaveLength(2)
  const groups = groupOrders(inv.orders)
  expect(groups).toHaveLength(1)
  const [first, second] = groups[0].items
  expect(matchesOrder(inv, first, 'ABC10 sensor')).toBe(true)
  expect(matchesOrder(inv, second, 'ABC10')).toBe(false)
  expect(await copy.db.orderFiles.count()).toBe(1)
  const saved = await copy.db.orderFiles.get(first.fileId!)
  expect(saved?.csv).toEqual(source)
  expect(parseOrderTable(saved!.csv)[second.lineIndex!].values[3]).toBe('lotB')
})

it('groups all lines with no order number by file and splits mixed order histories', async () => {
  const lines = await readPurchases(csv, 'orders.csv')
  expect(groupOrders(lines)).toHaveLength(4)
  expect(groupOrders(lines.map((o) => ({ ...o, orderNumber: undefined })))).toHaveLength(1)
})

it('imports overlapping exports together and keeps the correct source row for each purchase', async () => {
  const store = await Store.open('multi-csv')
  const partId = await createPart(store, { mpn: 'AA1' })
  const header = 'Order #,MPN,Qty,Lot\n'
  const first = header + '10,AA1,8,red'
  const second = header + '10,AA1,8,red\n11,BB2,6,blue'
  const batch = await readOrderBatch([
    { name: 'one.csv', text: async () => first },
    { name: 'bad.csv', text: async () => 'unrecognized' },
    { name: 'two.csv', text: async () => second },
    { name: 'duplicate.csv', text: async () => first },
  ])
  expect(batch.reports.map((r) => r.added)).toEqual([1, 0, 1, 0])
  expect(batch.reports[1].error).toMatch(/order columns/)
  expect(batch.reports[2].skipped).toBe(1)
  expect(batch.reports[3].skipped).toBe(1)
  const entries = planImport(await inventory(store), batch.lines)
  await saveOrders(store, entries, batch.sources)
  const inv = await inventory(store)
  expect(groupOrders(inv.orders)).toHaveLength(2)
  expect(inv.stock).toHaveLength(0)
  expect(inv.ordersByPart.get(partId)).toMatchObject([{ fileName: 'one.csv', lineIndex: 0 }])
  expect(inv.pendingOrders).toMatchObject([{ fileName: 'two.csv', lineIndex: 1 }])
  expect(await store.db.orderFiles.count()).toBe(2)
  for (const o of inv.orders) {
    const file = await store.db.orderFiles.get(o.fileId!)
    expect(parseOrderTable(file!.csv)[o.lineIndex!].line.mpn).toBe(o.mpn)
  }
})

it('reports unreadable and invalid files without preparing any writes', async () => {
  const batch = await readOrderBatch([
    { name: 'empty.csv', text: async () => '' },
    { name: 'missing.csv', text: async () => { throw new Error('Cannot read') } },
  ])
  expect(batch.lines).toEqual([])
  expect(batch.sources.size).toBe(0)
  expect(batch.reports.every((r) => r.error)).toBe(true)
})

it('links exact pending matches without changing inventory or resolving conflicting identifiers', async () => {
  const store = await Store.open('auto-match-pending')
  const a = await createPart(store, { mpn: 'ABC-10', specs: { LCSC: 'C100' } })
  const b = await createPart(store, { mpn: 'DEF20' })
  await createPart(store, { mpn: 'DUP' })
  await createPart(store, { mpn: 'DUP' })
  await store.put('stock', 'bag', { partId: a, locationId: 'box', qty: 7, lastSeenAt: 1 })
  const fileName = 'test.csv'
  await store.write([
    { table: 'orders', id: 'linked', fields: { fileName, partId: b, supplier: 'Mouser', distributorPn: 'M20' } },
    { table: 'orders', id: 'mpn', fields: { fileName, mpn: 'abc10', qty: 30, importedAt: 1 } },
    { table: 'orders', id: 'lcsc', fields: { fileName, supplier: 'LCSC', distributorPn: 'C100' } },
    { table: 'orders', id: 'history', fields: { fileName, supplier: 'Mouser', distributorPn: 'M20' } },
    { table: 'orders', id: 'conflict', fields: { fileName, mpn: 'ABC10', supplier: 'Mouser', distributorPn: 'M20' } },
    { table: 'orders', id: 'duplicate', fields: { fileName, mpn: 'DUP' } },
    { table: 'orders', id: 'unknown', fields: { fileName, supplier: 'Digi-Key', distributorPn: 'M20' } },
  ])

  expect(await autoMatchPendingOrders(store)).toEqual({ matched: 3, remaining: 3 })
  expect(await autoMatchPendingOrders(store)).toEqual({ matched: 0, remaining: 3 })
  const after = await inventory(store)
  expect(after.ordersByPart.get(a)?.map(line => line.id).sort()).toEqual(['lcsc', 'mpn'])
  expect(after.ordersByPart.get(b)?.map(line => line.id).sort()).toEqual(['history', 'linked'])
  expect(after.pendingOrders.map(line => line.id).sort()).toEqual(['conflict', 'duplicate', 'unknown'])
  expect(after.stock).toMatchObject([{ id: 'bag', qty: 7, locationId: 'box' }])
  expect(await store.db.orders.get('mpn')).toMatchObject({ qty: 30, importedAt: 1 })
})
