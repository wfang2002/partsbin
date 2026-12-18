import { describe, expect, it, vi } from 'vitest'
import { loadAi, partFieldsFromInfo, savePartImage } from '../app/services'
import { Store } from '../db/store'
import { secrets } from '../platform/secrets'
import { EMPTY_DRAFT, mergeIntoDraft } from '../ui/PartForm'
import { researchParts, withThumbnail } from './part'

vi.mock('../platform/secrets', () => ({ secrets: { get: vi.fn() } }))

const answer = {
  mpn: 'NE555P', manufacturer: 'TI', description: 'Single timer', category: 'Timer',
  specs: { Package: 'PDIP-8', Pins: 8, ignored: null },
  datasheetUrl: 'https://www.ti.com/lit/ds/symlink/ne555.pdf',
  imageUrl: 'https://www.ti.com/photo.jpg',
}
const ai = { completeJson: async () => answer }
const jpeg = new Uint8Array([255, 216, 255])

describe('AI Search', () => {
  it('requires both a saved model and key', async () => {
    const store = await Store.open('ai-config-check')
    vi.mocked(secrets.get).mockResolvedValue('test')
    expect(await loadAi(store)).toBeNull()
    await store.setMeta('ai.model', 'test-model')
    expect(await loadAi(store)).toBeTruthy()
    vi.mocked(secrets.get).mockResolvedValue(' ')
    expect(await loadAi(store)).toBeNull()
  })

  it('fills blank fields, preserves edits, and saves the preview from the exact catalog match', async () => {
    const photo = vi.fn(async () => jpeg)
    const found = await withThumbnail((await researchParts(ai, 'ne555p'))[0], false, async () => ({
      info: { source: 'lcsc', mpn: 'NE555P', exact: true, specs: {}, imageUrl: 'https://lcsc.com/part.jpg' },
    }), photo)
    expect(photo).toHaveBeenCalledWith('https://lcsc.com/part.jpg')
    const draft = mergeIntoDraft({ ...EMPTY_DRAFT, description: 'My timer' }, partFieldsFromInfo(found))
    expect(draft).toMatchObject({
      mpn: 'ne555p', description: 'My timer', manufacturer: 'TI', category: 'Timer',
      specs: [['Package', 'PDIP-8'], ['Pins', '8']], datasheetUrl: answer.datasheetUrl,
    })
    const store = await Store.open('ai-photo-check')
    const hash = await savePartImage(store, found)
    expect(await store.getBlob(hash!)).toEqual(jpeg)
  })

  it('skips similar products and tries the model image without losing text on failure', async () => {
    const photo = vi.fn(async () => { throw new Error('offline') })
    const found = await withThumbnail((await researchParts(ai, 'NE555P'))[0], false, async () => ({
      info: { source: 'mouser', mpn: 'NE555D', exact: false, specs: {}, imageUrl: 'https://mouser.com/d.jpg' },
    }), photo)
    expect(photo).toHaveBeenCalledTimes(1)
    expect(photo).toHaveBeenCalledWith(answer.imageUrl)
    expect(found.thumbnail).toBeUndefined()
    expect(found.description).toBe('Single timer')
  })

  it('leaves existing thumbnails alone', async () => {
    const lookup = vi.fn()
    const photo = vi.fn()
    await withThumbnail((await researchParts(ai, 'NE555P'))[0], true, lookup, photo)
    expect(lookup).not.toHaveBeenCalled()
    expect(photo).not.toHaveBeenCalled()
  })

  it('ignores unsafe image and datasheet links and rejects unrelated or empty responses', async () => {
    const badLinks = { ...answer, imageUrl: 'https://ti.com.evil.test/x', datasheetUrl: 'javascript:void(0)' }
    const [found] = await researchParts({ completeJson: async () => badLinks }, 'NE555P')
    expect(found.imageUrl).toBeUndefined()
    expect(found.datasheetUrl).toBeUndefined()
    await expect(researchParts(ai, 'NE555D')).rejects.toThrow(/exact part/)
    await expect(researchParts({ completeJson: async () => ({ mpn: 'X1' }) }, 'X1')).rejects.toThrow(/no usable/)
  })
})
