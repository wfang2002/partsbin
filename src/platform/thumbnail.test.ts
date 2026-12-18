import { expect, it } from 'vitest'
import { centered, frame, rotate } from './thumbnail'

it('crops to a centered square and clamps drags so no blank areas are visible', () => {
  expect(frame(800, 400, { ...centered, x: 2, y: 3 })).toMatchObject({ w: 2, h: 1, x: 0.5, y: 0 })
  expect(frame(400, 800, { ...centered, x: -1, y: -1 })).toMatchObject({ x: 0, y: -0.5 })
  expect(frame(400, 400, { ...centered, zoom: 3, x: -4, y: 8 })).toMatchObject({ x: -1, y: 1 })
})

it('rotates the framed region in either direction and keeps the crop after four turns', () => {
  const initial = { ...centered, zoom: 2, x: 1.3, y: 0.25 }
  const right = rotate(initial, 1)
  expect(frame(1000, 500, right)).toMatchObject({ turns: 1, x: -0.25, y: 1.3 })
  expect(rotate(right, -1)).toEqual(initial)
  expect(rotate(initial, -1)).toMatchObject({ turns: 3, x: 0.25, y: -1.3 })
  expect(rotate(rotate(rotate(right, 1), 1), 1)).toEqual(initial)
})
