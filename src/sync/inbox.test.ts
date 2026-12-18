import { expect, it } from 'vitest'
import { PartsDb } from '../db/db'
import { Store } from '../db/store'
import { recordBag } from '../domain/actions'
import { applyReading, newInboxItem } from '../domain/inbox'
import { buildInventory } from '../domain/inventory'
import { syncOnce } from './engine'
import { MemoryProvider } from './provider'
import { exportZip, importZip } from './zip'

let n = 0
const device = () => Store.open('labels-' + n++)
const photo = new Uint8Array([255, 216, 17, 255, 217])
const inv = buildInventory([], [], [], [])
const bag = { inboxId: 'label1', part: { mpn: 'LM358' }, locationId: 'drawer', qty: 15 }

async function capture(store: Store) {
  const item = newInboxItem('label1', 'drawer', await store.putBlob(photo), 123)
  await store.saveInbox(item)
  return applyReading(item, {
    ocrText: 'LM358 x15', warnings: [],
    label: { source: 'ocr', confidence: 'high', mpn: 'LM358', qty: 15,
      specs: { Package: 'DIP-8' }, mpnCandidates: ['LM358', 'LM358N'] },
  })
}

it('syncs the photo and later OCR to a computer, then confirms the bag back to the phone', async () => {
  const cloud = new MemoryProvider()
  const phone = await device()
  const desktop = await device()
  await phone.put('locations', 'drawer', { name: 'Drawer', parentId: null, kind: 'box' })
  await syncOnce(phone, cloud)
  await syncOnce(desktop, cloud)
  const ready = await capture(phone)
  expect((await syncOnce(phone, cloud)).blobsUploaded).toBe(1)
  expect((await syncOnce(desktop, cloud)).blobsDownloaded).toBe(1)
  expect(await desktop.getBlob(ready.photoHash)).toEqual(photo)
  expect(await desktop.getInbox(ready.id)).toMatchObject({ state: 'reading', locationId: 'drawer' })
  await phone.saveInbox(ready)
  await syncOnce(phone, cloud)
  await syncOnce(desktop, cloud)
  expect(await desktop.listInbox()).toEqual([ready])

  const { stockId } = await recordBag(desktop, inv, bag)
  expect(await desktop.listInbox()).toEqual([])
  await expect(recordBag(desktop, inv, bag)).rejects.toThrow(/already/)
  expect((await syncOnce(desktop, cloud)).blobsUploaded).toBe(0)
  await syncOnce(phone, cloud)
  expect(await phone.getInbox(ready.id)).toBeUndefined()
  expect(await phone.listInbox()).toEqual([])
  expect(await phone.db.stock.get(stockId)).toMatchObject({
    labelPhotoBlob: ready.photoHash, qty: 15, locationId: 'drawer',
  })
  expect(await phone.getBlob(ready.photoHash)).toEqual(photo)
})

it('publishes legacy device-only labels once and restores the queue from a backup', async () => {
  const name = 'legacy-queue'
  const old = new PartsDb(name)
  const ready = { ...newInboxItem('old', 'drawer', 'legacy', 1), state: 'ready' as const, mpn: 'LM358' }
  await old.table('inbox').put(ready)
  old.close()
  const upgraded = await Store.open(name)
  expect(await upgraded.db.ops.count()).toBe(1)
  upgraded.db.close()
  const phone = await Store.open(name)
  expect(await phone.db.ops.count()).toBe(1)
  const cloud = new MemoryProvider()
  await syncOnce(phone, cloud)
  const desktop = await device()
  await syncOnce(desktop, cloud)
  expect(await desktop.listInbox()).toEqual([ready])
  const item = await capture(desktop)
  const restored = await device()
  await importZip(restored, (await exportZip(desktop)).zip)
  expect((await restored.listInbox()).map(row => row.id)).toEqual(['old', 'label1'])
  expect(await restored.getBlob(item.photoHash)).toEqual(photo)
})

it('does not revive a discarded label when recognition finishes late or logs are compacted', async () => {
  const cloud = new MemoryProvider()
  const phone = await device()
  const desktop = await device()
  const ready = await capture(phone)
  await syncOnce(phone, cloud)
  await syncOnce(desktop, cloud)
  await desktop.removeInbox(ready.id)
  await syncOnce(desktop, cloud)
  await phone.saveInbox(ready)
  await syncOnce(phone, cloud, { compactAfter: 0 })
  await syncOnce(desktop, cloud)
  const fresh = await device()
  await syncOnce(fresh, cloud)
  for (const store of [desktop, phone, fresh]) {
    expect(await store.listInbox()).toEqual([])
    expect(await store.referencedBlobs()).not.toContain(ready.photoHash)
  }
  await expect(recordBag(phone, inv, bag)).rejects.toThrow(/discarded/)
  expect(await phone.db.stock.count()).toBe(0)
})

it('merges simultaneous offline confirmations of one label into one bag', async () => {
  const cloud = new MemoryProvider()
  const phone = await device()
  const desktop = await device()
  await capture(phone)
  await syncOnce(phone, cloud)
  await syncOnce(desktop, cloud)
  await recordBag(phone, inv, bag)
  await recordBag(desktop, inv, bag)
  await syncOnce(phone, cloud)
  await syncOnce(desktop, cloud)
  await syncOnce(phone, cloud)
  for (const store of [desktop, phone]) {
    expect(await store.db.stock.count()).toBe(1)
    expect(await store.db.parts.count()).toBe(1)
    expect(await store.listInbox()).toEqual([])
  }
})
