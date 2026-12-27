/** Start the next queued task only when a slot is free, even after a rejection. */
export function taskQueue(limit: number) {
  const waiting: Array<() => void> = []
  let active = 0
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active < limit) active++
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
      return await task()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}

/** Bound a read, never a database write: a late result must have no effect. */
export async function timedRead<T>(read: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${name} timed out.`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
