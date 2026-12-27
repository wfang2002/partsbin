import { expect, it } from 'vitest'
import { labelJobs } from './labelJobs'

it('tracks overlapping photos and retains totals between shots until the batch drains', () => {
  labelJobs.setPhotographing(true)
  labelJobs.start('a', true)
  labelJobs.finish('a')
  labelJobs.start('b', false)
  labelJobs.start('c', true)
  expect(labelJobs.isAuto('b')).toBe(false)
  expect(labelJobs.isAuto('c')).toBe(true)
  expect(labelJobs.snapshot()).toEqual({ done: 1, total: 3 })
  labelJobs.setPhotographing(false)
  labelJobs.finish('c')
  expect(labelJobs.snapshot()).toEqual({ done: 2, total: 3 })
  labelJobs.finish('b')
  expect(labelJobs.snapshot()).toEqual({ done: 0, total: 0 })
})
