import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { expect, it, vi } from 'vitest'
import { useApp } from '../../app/context'
import { buildInventory } from '../../domain/inventory'
import { OrderPage, OrdersPage } from './OrdersPage'

vi.mock('../../app/context', () => ({ useApp: vi.fn() }))

function render(path: string, qty: number) {
  const inv = buildInventory(
    [{ id: 'b', name: 'Blue box', kind: 'box', parentId: null }],
    [{ id: 'p', mpn: 'ABC-10', specs: {}, tags: [] }],
    [
      { id: 's1', partId: 'p', locationId: 'b', qty, lastSeenAt: 1 },
      { id: 's2', partId: 'p', locationId: 'b', qty: 4, lastSeenAt: 1 },
    ], [],
    [
      { id: 'a', fileName: 'test.csv', orderNumber: '100', mpn: 'ABC10', partId: 'p', qty: 99 },
      { id: 'c', fileName: 'test.csv', orderNumber: '100', mpn: 'DEF20' },
      { id: 'd', fileName: 'test.csv', orderNumber: '200', mpn: 'GHI30' },
    ],
  )
  vi.mocked(useApp).mockReturnValue({ inv } as ReturnType<typeof useApp>)
  return renderToStaticMarkup(h(MemoryRouter, { initialEntries: [path] },
    h(Routes, null,
      h(Route, { path: '/orders', element: h(OrdersPage) }),
      h(Route, { path: '/orders/:lineId', element: h(OrderPage) }),
    )))
}

it('search opens the complete order, showing current bag counts and place links', () => {
  const list = render('/orders?q=abc-10', 3)
  expect(list).toContain('href="/orders/a"')
  expect(list).not.toContain('Order #200')
  const detail = render('/orders/a', 3)
  expect(detail).toContain('Pending intake')
  expect(detail).toContain('Qty 99')
  expect(detail).toContain('7 in stock')
  expect(detail).toContain('href="/locations/b"')
  expect(detail).toContain('Blue box')
  expect(detail).toContain('href="/part/p"')
  expect(render('/orders/a', 1)).toContain('5 in stock')
  expect(render('/orders/a?q=DEF20', 3)).not.toContain('Blue box')
})
