import { afterEach, beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(0)
})
afterEach(() => { vi.useRealTimers() })

const ok = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"qty":1}' }] } }] })

it('paces concurrent requests across newly created clients', async () => {
  const { GeminiClient } = await import('./gemini')
  const starts: number[] = []
  const request = async () => { starts.push(Date.now()); return ok() }
  const jobs = Array.from({ length: 13 }, () => new GeminiClient(request, 'key').completeJson({ prompt: 'label' }))
  await vi.runAllTimersAsync()
  await Promise.all(jobs)
  expect(starts).toEqual(Array.from({ length: 13 }, (_, i) => i * 5000))
})

it('honors Gemini retry delays and Retry-After before resuming the queue', async () => {
  const { GeminiClient } = await import('./gemini')
  const starts: number[] = []
  const client = new GeminiClient(async () => {
    starts.push(Date.now())
    if (starts.length === 1) return Response.json({ error: { details: [{ retryDelay: '7s' }] } }, { status: 429 })
    if (starts.length === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '12' } })
    return ok()
  }, 'key')
  const jobs = [client.completeJson({ prompt: 'a' }), client.completeJson({ prompt: 'b' })]
  await vi.runAllTimersAsync()
  expect(await Promise.all(jobs)).toEqual([{ qty: 1 }, { qty: 1 }])
  expect(starts).toEqual([0, 7000, 19000, 24000])
})

it('stops after two retries with exponential backoff', async () => {
  const { GeminiClient } = await import('./gemini')
  const starts: number[] = []
  const client = new GeminiClient(async () => {
    starts.push(Date.now())
    return new Response(null, { status: 429 })
  }, 'key')
  const failure = expect(client.completeJson({ prompt: 'a' })).rejects.toThrow('quota')
  await vi.runAllTimersAsync()
  await failure
  expect(starts).toEqual([0, 5000, 15000])
})
