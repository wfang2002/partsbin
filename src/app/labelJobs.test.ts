import { expect, it } from 'vitest'
import { labelJobs, readingStatus } from './labelJobs'

it('tracks overlapping photos and retains totals between shots until the batch drains', () => {
  labelJobs.setPhotographing(true)
  labelJobs.start('a', true)
  labelJobs.finish('a')
  labelJobs.start('b', false)
  labelJobs.start('c', true)
  expect(labelJobs.start('c', true)).toBe(false)
  expect(labelJobs.isAuto('b')).toBe(false)
  expect(labelJobs.isAuto('c')).toBe(true)
  expect(labelJobs.snapshot()).toEqual({ done: 1, total: 3 })
  labelJobs.setPhotographing(false)
  labelJobs.finish('c')
  expect(labelJobs.snapshot()).toEqual({ done: 2, total: 3 })
  labelJobs.finish('b')
  expect(labelJobs.snapshot()).toEqual({ done: 0, total: 0 })
})

it('only shows reading while this device has a live job for the unfinished photo', () => {
  const photo = { id: 'phone', state: 'reading' as const }
  expect(readingStatus(photo)).toBeUndefined()
  labelJobs.start(photo.id, false)
  expect(readingStatus(photo)).toBe('Reading the label…')
  expect(readingStatus({ ...photo, state: 'ready' })).toBeUndefined()
  expect(readingStatus({ ...photo, id: 'synced' })).toBeUndefined()
  labelJobs.finish(photo.id)
  expect(readingStatus(photo)).toBeUndefined()
})
