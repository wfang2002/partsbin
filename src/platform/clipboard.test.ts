import { expect, it, vi } from 'vitest'
import { clipboardImages } from './clipboard'

function item(...types: string[]) {
  return {
    presentationStyle: 'unspecified' as const, types,
    getType: vi.fn(async (type: string) => new Blob(['sample'], { type })),
  }
}

it('pastes one image per item in order and skips unrelated formats', async () => {
  const first = item('text/html', 'image/jpeg', 'image/png')
  const text = item('text/plain')
  const last = item('image/jpeg')
  const images = await clipboardImages({ read: async () => [first, text, last] })
  expect(images.map(image => image.type)).toEqual(['image/png', 'image/jpeg'])
  expect(first.getType).toHaveBeenCalledTimes(1)
  expect(text.getType).not.toHaveBeenCalled()
})

it('returns no photos for an empty clipboard and reports blocked reads to the editor', async () => {
  expect(await clipboardImages({ read: async () => [] })).toEqual([])
  await expect(clipboardImages({ read: async () => { throw new Error('Denied') } })).rejects.toThrow('Denied')
})
