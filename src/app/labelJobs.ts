import { useSyncExternalStore } from 'react'
import type { InboxItem } from '../domain/inbox'

// Keep the batch alive across camera dialogs and navigation away from Add.
const jobs = new Map<string, 'auto' | 'scan'>()
const listeners = new Set<() => void>()
let photographing = false
let total = 0
let progress = { done: 0, total: 0 }

function publish() {
  if (!photographing && !jobs.size) total = 0
  progress = { done: total - jobs.size, total }
  for (const listener of listeners) listener()
}

export const labelJobs = {
  setPhotographing(active: boolean) {
    photographing = active
    publish()
  },
  start(id: string, auto: boolean) {
    if (jobs.has(id)) return false
    jobs.set(id, auto ? 'auto' : 'scan')
    total++
    publish()
    return true
  },
  finish(id: string) {
    jobs.delete(id)
    publish()
  },
  isAuto: (id: string) => jobs.get(id) === 'auto',
  snapshot: () => progress,
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useLabelProgress() {
  return useSyncExternalStore(subscribe, labelJobs.snapshot)
}

// A synced or interrupted row can say "reading" without a live job on this device.
export function readingStatus(item: Pick<InboxItem, 'id' | 'state'> | undefined) {
  return item?.state === 'reading' && jobs.has(item.id) ? 'Reading the label…' : undefined
}

export function useReadingStatus(item: InboxItem | undefined) {
  return useSyncExternalStore(subscribe, () => readingStatus(item))
}

export function usePendingLabels(items: InboxItem[]) {
  // A resumed label stays durable and reviewable after a crash. Hide it only while active.
  useLabelProgress()
  return items.filter(item => !labelJobs.isAuto(item.id))
}
