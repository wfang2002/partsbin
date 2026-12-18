import { expect, it, vi } from 'vitest'
import { hybridSearch } from '../ai/hybrid'
import { appendBagPhotos, bagGallery, cropSource, searchCloseUps } from './bagPhotos'

it('sends the applied crop to Gemini before saving and keeps other close-ups selectable', async () => {
  const bytes = new Uint8Array([5, 6, 7])
  const choices = searchCloseUps({}, ['other', 'original'], 'original', bytes)
  expect(choices).toEqual([bytes, 'other'])
  const imageJpeg = choices[0]
  if (typeof imageJpeg === 'string') throw new Error('Expected the preview JPEG')
  const gemini = { completeJson: vi.fn().mockResolvedValue({ mpn: 'NE555P' }) }
  await hybridSearch({ gemini }, { imageJpeg }, async () => ({ info: null }))
  expect(gemini.completeJson.mock.calls[0][0].imageJpeg).toBe(bytes)
})

it('uses saved crops after reopening, re-cropping, or deleting the bag', () => {
  const part = { thumbnailBlob: 'crop', thumbnailSourceHash: 'original' }
  expect(searchCloseUps(part, ['other', 'original'], 'crop')).toEqual(['crop', 'other'])
  expect(searchCloseUps(part, [], 'crop')).toEqual(['crop'])
  expect(cropSource(part, 'crop')).toBe('original')
  expect(cropSource(part, 'other')).toBe('other')
  expect(searchCloseUps(part, ['other', 'original'], 'crop', new Uint8Array([4])))
    .toEqual([new Uint8Array([4]), 'other'])
})

it('prioritizes older saved thumbnails without guessing which bag photo was edited', () => {
  const part = { thumbnailBlob: 'legacy' }
  expect(searchCloseUps(part, ['a', 'b'], 'legacy')).toEqual(['legacy', 'a', 'b'])
  expect(searchCloseUps(part, ['a', 'b'], '')).toEqual(['a', 'b'])
  expect(searchCloseUps(part, ['a', 'b'], 'b')).toEqual(['b', 'a'])
})

it('preserves upload order across close-ups and whole-bag photos', () => {
  const first = new Uint8Array([1])
  const next = new Uint8Array([2])
  const last = new Uint8Array([3])
  const a = appendBagPhotos({}, 'closeUpPhotoBlobs', [first])
  const b = appendBagPhotos(a, 'bagPhotoBlobs', [next])
  expect(appendBagPhotos(b, 'closeUpPhotoBlobs', [last]).photoOrder).toEqual([first, next, last])
})

it('shows unique current photos, defaults to the initial label and ignores stale cover references', () => {
  const bag = { labelPhotoBlob: 'label', bagPhotoBlobs: ['whole'], closeUpPhotoBlobs: ['detail', 'whole'] }
  expect(bagGallery(bag)).toEqual({ photos: ['label', 'whole', 'detail'], cover: 'label' })
  expect(bagGallery({ ...bag, coverPhotoHash: 'detail' }).cover).toBe('detail')
  expect(bagGallery({ ...bag, coverPhotoHash: 'removed', photoOrder: ['removed', 'detail'] }))
    .toEqual({ photos: ['label', 'detail', 'whole'], cover: 'label' })
  expect(bagGallery({}).cover).toBeUndefined()
})
