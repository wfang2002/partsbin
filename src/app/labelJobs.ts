import { useSyncExternalStore } from 'react'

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
    jobs.set(id, auto ? 'auto' : 'scan')
    total++
    publish()
  },
  finish(id: string) {
    jobs.delete(id)
    publish()
  },
  has: (id: string) => jobs.has(id),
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
