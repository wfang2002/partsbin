import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Store } from '../db/store'
import { newInboxItem } from '../domain/inbox'
import { autoConfirmLabel } from './autoConfirm'
import { KEYS, loadAi, loadGemini, lookupOnline } from './services'

vi.mock('./services', async importOriginal => ({
  ...await importOriginal<typeof import('./services')>(),
  loadGemini: vi.fn(),
  loadAi: vi.fn(),
  lookupOnline: vi.fn(),
}))

let store: Store
const jpeg = new Uint8Array([1, 2])
const item = { ...newInboxItem('a', 'box', 'photo'), qty: 8, ocrText: 'qty 8' }
const info = { source: 'lcsc' as const, mpn: 'ABC-123', exact: true, specs: { Size: '0603' } }
const completeJson = vi.fn()

beforeEach(async () => {
  vi.resetAllMocks()
  store = await Store.open('auto-confirm-test')
  await store.setMeta(KEYS.autoConfirmParts, true)
  await store.put('locations', 'box', { name: 'Box', kind: 'box', parentId: null })
  await store.saveInbox(item)
  vi.mocked(loadGemini).mockResolvedValue({ completeJson })
  completeJson.mockResolvedValue({ mpn: 'abc-123', quantity: 10 })
  vi.mocked(lookupOnline).mockResolvedValue({ info, errors: [] })
})
afterEach(async () => { await store.db.delete() })

it.each([1, 100])('saves an exact match and the AI count %i with the original label', async quantity => {
  completeJson.mockResolvedValue({ mpn: 'abc-123', quantity })
  await autoConfirmLabel(store, item, jpeg)
  expect(completeJson).toHaveBeenCalledWith(expect.objectContaining({ imageJpeg: jpeg }))
  expect(lookupOnline).toHaveBeenCalledWith('abc-123')
  expect(await store.listInbox()).toEqual([])
  expect(await store.db.stock.get('a')).toMatchObject({ qty: quantity, locationId: 'box', labelPhotoBlob: 'photo' })
  expect(await store.db.parts.get('a')).toMatchObject({ mpn: info.mpn, specs: info.specs, source: 'lcsc' })
})

it.each([null, 0, -1, 1.5, 101])('does not substitute OCR for invalid AI quantity %s', async quantity => {
  completeJson.mockResolvedValue({ mpn: info.mpn, quantity })
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.db.stock.count()).toBe(0)
  expect(await store.getInbox('a')).toMatchObject({ state: 'ready', mpn: info.mpn })
})

it.each([null, { ...info, exact: false }, { ...info, mpn: 'ABC-123A' }, { ...info, mpn: 'ABC123' },
  { ...info, source: 'ai' as const }])('requires a full distributor match (%j)', async hit => {
  vi.mocked(lookupOnline).mockResolvedValue({ info: hit, errors: [] })
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.db.stock.count()).toBe(0)
  expect(await store.getInbox('a')).toMatchObject({ state: 'ready', qty: 10 })
})

it('does not send a photo when disabled', async () => {
  await store.setMeta(KEYS.autoConfirmParts, false)
  await autoConfirmLabel(store, item, jpeg)
  expect(loadGemini).not.toHaveBeenCalled()
  expect(lookupOnline).not.toHaveBeenCalled()
})

it('retains the original reading on a provider failure', async () => {
  vi.mocked(loadGemini).mockResolvedValue(null)
  vi.mocked(loadAi).mockResolvedValue({ completeJson })
  completeJson.mockRejectedValue(new Error('Offline'))
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.getInbox('a')).toMatchObject({ state: 'ready', qty: 8, warnings: [expect.stringContaining('Offline')] })
})

it('adds concurrent bags to one part', async () => {
  const second = { ...item, id: 'b' }
  await store.saveInbox(second)
  await Promise.all([item, second].map(row => autoConfirmLabel(store, row, jpeg)))
  expect(await store.db.parts.count()).toBe(1)
  expect(await store.db.stock.count()).toBe(2)
  expect(await store.listInbox()).toEqual([])
})

it('keeps the label pending if the distributor is offline', async () => {
  vi.mocked(lookupOnline).mockRejectedValue(new Error('Offline'))
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.getInbox('a')).toMatchObject({ state: 'ready', photoHash: 'photo' })
  expect(await store.db.stock.count()).toBe(0)
})

it('does not save into a deleted location', async () => {
  await store.remove('locations', 'box')
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.getInbox('a')).toMatchObject({ state: 'ready' })
  expect(await store.db.stock.count()).toBe(0)
})

it('does not recreate a discarded label when the lookup finishes', async () => {
  vi.mocked(lookupOnline).mockImplementation(async () => {
    await store.removeInbox(item.id)
    return { info, errors: [] }
  })
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.listInbox()).toEqual([])
  expect(await store.db.stock.count()).toBe(0)
})

it('keeps a label for review if auto confirmation is turned off during lookup', async () => {
  vi.mocked(lookupOnline).mockImplementation(async () => {
    await store.setMeta(KEYS.autoConfirmParts, false)
    return { info, errors: [] }
  })
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.getInbox('a')).toMatchObject({ state: 'ready' })
  expect(await store.db.stock.count()).toBe(0)
})

it('leaves a timed-out photo for review and ignores a late AI response', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    let finish!: (value: unknown) => void
    let started!: () => void
    const pending = new Promise<void>(resolve => { started = resolve })
    completeJson.mockImplementation(() => new Promise(resolve => {
      finish = resolve
      started()
    }))
    const task = autoConfirmLabel(store, item, jpeg)
    await pending
    await vi.advanceTimersByTimeAsync(45_000)
    await task
    finish({ mpn: info.mpn, quantity: 10 })
    expect(await store.getInbox('a')).toMatchObject({
      state: 'ready', qty: 8, warnings: [expect.stringContaining('timed out')],
    })
    expect(lookupOnline).not.toHaveBeenCalled()
    expect(await store.db.stock.count()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

const interrupted = 'UnknownError: Attempt to get a record from database without an in-progress transaction'

it('retries a lost transaction after the part write without repeating AI or creating duplicate stock', async () => {
  let attempts = 0
  store.db.stock.hook('creating', () => {
    if (++attempts === 1) throw new Error(interrupted)
  })
  const saved = await autoConfirmLabel(store, item, jpeg)
  expect(attempts).toBe(2)
  expect(saved?.partId).toBe('a')
  expect(completeJson).toHaveBeenCalledOnce()
  expect(lookupOnline).toHaveBeenCalledOnce()
  expect(await store.db.parts.count()).toBe(1)
  expect(await store.db.stock.count()).toBe(1)
  expect(await store.db.ops.filter(op => op.t === 'parts').count()).toBe(1)
  expect(await store.listInbox()).toEqual([])
})

it('preserves the AI reading for manual review after persistent transaction failures', async () => {
  store.db.stock.hook('creating', () => { throw new Error(interrupted) })
  await autoConfirmLabel(store, item, jpeg)
  expect(await store.db.parts.count()).toBe(0)
  expect(await store.db.stock.count()).toBe(0)
  expect(await store.getInbox('a')).toMatchObject({ state: 'ready', mpn: 'abc-123', qty: 10 })
  expect(completeJson).toHaveBeenCalledOnce()
})
