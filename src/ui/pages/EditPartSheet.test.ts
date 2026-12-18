import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { useAiSearch } from '../../app/useAiSearch'
import type { Stock } from '../../domain/types'
import { buildInventory } from '../../domain/inventory'
import { EditPartSheet } from './PartPage'

vi.mock('../../app/useAiSearch', () => ({ useAiSearch: vi.fn() }))
vi.mock('../../app/context', () => ({
  useBlobUrl: (hash: string) => hash ? '/photo/' + hash : undefined,
  useApp: () => ({ inv: buildInventory([], [], bags, []) }),
}))

const bags: Stock[] = []

function render(client: ReturnType<typeof useAiSearch>['client']) {
  vi.mocked(useAiSearch).mockReturnValue({ client, reload: vi.fn() })
  return renderToStaticMarkup(createElement(EditPartSheet, {
    part: { id: 'p', mpn: 'NE555P', imageBlob: 'existing', specs: {}, tags: [] },
    onClose: vi.fn(),
  }))
}

it('shows AI Search next to Search Distributor when editing a configured part with a photo', () => {
  const html = render({ openai: { completeJson: vi.fn() } })
  expect(html).toContain('aria-label="Edit part"')
  expect(html).toMatch(/Search Distributor<\/button><button[^>]*>.*AI Search<\/button>/)
  expect(html).not.toContain('Set up AI Search')
})

it('offers all three search inputs when only Gemini is configured', () => {
  const html = render({ gemini: { completeJson: vi.fn() } })
  expect(html).toContain('Include in AI Search')
  expect(html).toContain('Close-up photo')
  expect(html).toContain('Add a close-up to a bag')
  expect(html).not.toContain('Set up AI Search')
})

it('offers setup for incomplete settings and retry for a secret store error', () => {
  expect(render(null)).toContain('Set up AI Search')
  expect(render('unavailable')).toContain('Retry')
})

it('offers distinct close-ups from all bags alongside the original thumbnail without AI', () => {
  const bag = { partId: 'p', locationId: 'box', lastSeenAt: 1 }
  bags.push(
    { ...bag, id: 'a', closeUpPhotoBlobs: ['first'], bagPhotoBlobs: ['whole'] },
    { ...bag, id: 'b', closeUpPhotoBlobs: ['first', 'second'], labelPhotoBlob: 'label' },
  )
  try {
    const html = render(null)
    expect(html).toContain('Part thumbnail')
    expect(html.match(/name="part-thumbnail"/g)).toHaveLength(3)
    for (const hash of ['existing', 'first', 'second']) expect(html).toContain('/photo/' + hash)
    expect(html).not.toContain('/photo/whole')
    expect(html).not.toContain('/photo/label')
  } finally {
    bags.length = 0
  }
})
