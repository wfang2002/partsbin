import { expect, it, vi } from 'vitest'
import { GeminiClient } from './gemini'
import { hybridSearch } from './hybrid'
import { readLabelWithAi } from './label'
import { withThumbnail } from './part'

const imageJpeg = new Uint8Array([1, 2, 3])
const timer = { source: 'lcsc' as const, mpn: 'NE555P', exact: true, specs: { Package: 'DIP-8' },
  imageUrl: 'https://www.lcsc.com/555.jpg', description: 'Timer' }
const catalog = async () => ({ info: timer })
const missing = async () => ({ info: null })
function providers() {
  const gemini = { completeJson: vi.fn().mockResolvedValue({ mpn: 'NE555P', confidence: 'high' }) }
  const openai = { completeJson: vi.fn(), searchJson: vi.fn().mockResolvedValue({
    answer: { mpn: 'LR45A', description: 'RF receiver module', confidence: 'high' },
    sources: ['https://fnrf.cc/en/product/LR45A.html'], searched: true,
  }) }
  return { gemini, openai }
}

it('reads a Gemini label with the inline JPEG and JSON response mode', async () => {
  const ai = new GeminiClient(async (url, init) => {
    expect(url).toMatch(/^https:\/\/generativelanguage.googleapis.com\/v1beta\/models\/gemini-.*:generateContent$/)
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('test-key')
    const request = JSON.parse(String(init?.body))
    expect(request.contents[0].parts[1]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'AQID' } })
    expect(request.generationConfig.responseMimeType).toBe('application/json')
    expect(request.tools).toBeUndefined()
    return Response.json({ candidates: [{ content: { parts: [
      { text: JSON.stringify({ mpn: 'NE555P', quantity: 25 }) },
    ] } }] })
  }, 'test-key')
  expect(await readLabelWithAi(ai, imageJpeg, '')).toMatchObject({ mpn: 'NE555P', qty: 25 })
})

it('uses all three inputs and authoritative LCSC data without a web call', async () => {
  const ai = providers()
  const [info] = await hybridSearch(ai, { number: 'NE555P', description: 'my timer', imageJpeg }, catalog)
  expect(ai.gemini.completeJson).toHaveBeenCalledWith({
    prompt: expect.stringContaining('{"number":"NE555P","description":"my timer"}'), imageJpeg,
  })
  expect(ai.openai.searchJson).not.toHaveBeenCalled()
  expect(info).toMatchObject({ exact: true, provider: 'Gemini + LCSC', specs: timer.specs })
  const download = vi.fn().mockResolvedValue(imageJpeg)
  expect((await withThumbnail(info, false, null, download)).thumbnail).toEqual(imageJpeg)
  expect(download).toHaveBeenCalledWith(timer.imageUrl)
})

it('keeps a close-up out of web fallback and asks for review of image-only results', async () => {
  const ai = providers()
  ai.gemini.completeJson.mockResolvedValue({ mpn: 'LR45A' })
  const [info] = await hybridSearch(ai, { imageJpeg }, missing)
  expect(ai.gemini.completeJson.mock.calls[0][0].prompt).toMatch(/\{\}$/)
  expect(ai.openai.searchJson).toHaveBeenCalledWith(expect.stringContaining('LR45A'))
  expect(ai.openai.completeJson).not.toHaveBeenCalled()
  expect(info).toMatchObject({ searched: true, description: 'RF receiver module', exact: false })
})

it('uses selected text when Gemini is over quota and LCSC misses LR45A', async () => {
  const ai = providers()
  const gemini = new GeminiClient(async () => new Response(null, { status: 429 }), 'test')
  vi.useFakeTimers()
  const pending = hybridSearch({ ...ai, gemini }, { number: 'LR45A', description: '433 MHz' }, missing)
  await vi.runAllTimersAsync()
  vi.useRealTimers()
  const [info] = await pending
  expect(ai.openai.searchJson).toHaveBeenCalledWith(expect.stringContaining('LR45A 433 MHz'))
  expect(info).toMatchObject({ searched: true, exact: true })
})

it('accepts description alone, never applies a different suffix or its photo', async () => {
  const { gemini } = providers()
  const [info] = await hybridSearch({ gemini }, { description: 'DIP timer' }, async () => ({
    info: { ...timer, mpn: 'NE555PS' },
  }))
  expect(gemini.completeJson.mock.calls[0][0]).toMatchObject({
    prompt: expect.stringContaining('{"description":"DIP timer"}'), imageJpeg: undefined,
  })
  expect(info.exact).toBe(false)
  expect(info.imageUrl).toBeUndefined()
})

it('does not invent a web query for an unreadable photo', async () => {
  const ai = providers()
  ai.gemini.completeJson.mockResolvedValue({})
  await expect(hybridSearch(ai, { imageJpeg }, missing)).rejects.toThrow(/No part/)
  expect(ai.openai.searchJson).not.toHaveBeenCalled()
})
