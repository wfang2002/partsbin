import { describe, expect, it } from 'vitest'
import { applyReading, newInboxItem, nextInboxItem } from './inbox'

describe('inbox', () => {
  it('copies what was read from the label onto the waiting photo', () => {
    const item = newInboxItem('a', 'box', 'hash', 1)
    const ready = applyReading(item, {
      ocrText: 'LM358',
      warnings: [],
      label: {
        source: 'ocr',
        mpn: 'LM358',
        specs: {},
        mpnCandidates: ['LM358', 'TI'],
        confidence: 'low',
        qty: 10,
      },
    })
    expect(ready.state).toBe('ready')
    expect(ready.mpn).toBe('LM358')
    expect(ready.qty).toBe(10)
    expect(ready.mpnCandidates).toEqual(['TI'])
  })
})

describe('nextInboxItem', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => newInboxItem(id, 'box', 'hash', 1))
  const displayed = [a, b, c, d]

  it('continues from the middle using the refreshed label', () => {
    const updated = { ...c, mpn: 'LM358' }
    expect(nextInboxItem(displayed, b.id, [a, updated, d])).toBe(updated)
  })

  it('skips a successor removed during review', () => {
    expect(nextInboxItem(displayed, b.id, [a, d])).toBe(d)
  })

  it('wraps after the last label and stops when none remain', () => {
    expect(nextInboxItem(displayed, d.id, [a, b, c])).toBe(a)
    expect(nextInboxItem([a], a.id, [])).toBeUndefined()
  })
})
