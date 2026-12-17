import { expect, it } from 'vitest'
import { Store } from '../db/store'
import { createPart, recordBag } from '../domain/actions'
import { buildInventory } from '../domain/inventory'
import { buildIndex, search } from '../search'
import { exportZip, importZip } from '../sync/zip'
import { groupOrders, matchesOrder, parseOrderTable, pendingMatches, planImport, readPurchases, saveOrders } from './orders'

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
  const lines = await readPurchases(csv, 'orders.csv')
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
  await saveOrders(restored, refresh, csv)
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
  const lines = await readPurchases(source, 'stocked.csv')
  for (let i = 0; i < 2; i++) {
    const entries = planImport(await inventory(store), lines)
    expect(entries).toHaveLength(2)
    expect(entries.every((o) => o.partId)).toBe(true)
    await saveOrders(store, entries, source)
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
