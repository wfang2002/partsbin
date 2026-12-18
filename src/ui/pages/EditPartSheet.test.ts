import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { useAiSearch } from '../../app/useAiSearch'
import { buildInventory } from '../../domain/inventory'
import { EditPartSheet } from './PartPage'

vi.mock('../../app/useAiSearch', () => ({ useAiSearch: vi.fn() }))
vi.mock('../../app/context', () => ({
  useApp: () => ({ inv: buildInventory([], [], [], []) }),
}))

function render(client: ReturnType<typeof useAiSearch>['client']) {
  vi.mocked(useAiSearch).mockReturnValue({ client, reload: vi.fn() })
  return renderToStaticMarkup(createElement(EditPartSheet, {
    part: { id: 'p', mpn: 'NE555P', imageBlob: 'existing', specs: {}, tags: [] },
    onClose: vi.fn(),
  }))
}

it('shows AI Search next to Search online when editing a configured part with a photo', () => {
  const html = render({ completeJson: vi.fn() })
  expect(html).toContain('aria-label="Edit part"')
  expect(html).toMatch(/Search online<\/button><button[^>]*>.*AI Search<\/button>/)
  expect(html).not.toContain('Set up AI Search')
})

it('offers setup for incomplete settings and retry for a secret store error', () => {
  expect(render(null)).toContain('Set up AI Search')
  expect(render('unavailable')).toContain('Retry')
})
