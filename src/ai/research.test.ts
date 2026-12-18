import { expect, it, vi } from 'vitest'
import { OpenAiClient } from './client'
import { pageImage, researchParts, withThumbnail } from './part'

const url = 'https://fnrf.cc/en/product/LR45A.html'
const part = {
  mpn: 'LR45A', category: 'RF receiver module', specs: { Frequency: '433 MHz' },
  confidence: 'high', productUrl: url, sources: [url, 'https://unused.example/image'],
}
function webResult(candidates: unknown[]) {
  return new Response(JSON.stringify({
    status: 'completed',
    output: [
      { type: 'web_search_call', status: 'completed', action: { sources: [{ url }] } },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ candidates }),
        annotations: [{ type: 'url_citation', url }] }] },
    ],
  }))
}
const settings = { model: 'test', apiKey: 'test' }

it.each(['LR45A', 'LR45A 433mhz', '433 MHz LR45A RF receiver'])('requires search and extracts the canonical part for %s', async (query) => {
  const client = new OpenAiClient(async (endpoint, init) => {
    expect(endpoint).toBe('https://api.openai.com/v1/responses')
    const request = JSON.parse(String(init?.body))
    expect(request).toMatchObject({ model: 'test', store: false, tools: [{ type: 'web_search' }], tool_choice: 'required' })
    expect(request.input).toContain(query)
    return webResult([part])
  }, settings)
  const [result] = await researchParts(client, query)
  expect(result).toMatchObject({ mpn: 'LR45A', exact: true, specs: part.specs, sources: [url], searched: true })
  const catalog = vi.fn(async () => ({ info: null }))
  await withThumbnail(result, false, catalog, vi.fn(), async () => undefined)
  expect(catalog).toHaveBeenCalledWith('LR45A')
})

it('keeps alternate models and uncertain matches for review', async () => {
  const client = new OpenAiClient(async () => webResult([
    { ...part, confidence: 'medium' }, { ...part, mpn: 'LR35A' },
  ]), settings)
  const results = await researchParts(client, 'LR45A 433MHz')
  expect(results.map((r) => r.exact)).toEqual([false, false])
})

it('never treats an answer without a completed search as web evidence', async () => {
  const client = new OpenAiClient(async () => new Response('{"output":[]}'), settings)
  await expect(researchParts(client, 'LR45A')).rejects.toThrow(/did not complete/)
})

it('keeps custom chat-only requests on the same endpoint and flags them for confirmation', async () => {
  const client = new OpenAiClient(async (endpoint) => {
    expect(endpoint.startsWith('https://custom.example/v1/')).toBe(true)
    if (endpoint.endsWith('/responses')) return new Response(null, { status: 404 })
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(part) } }] }))
  }, { ...settings, baseUrl: 'https://custom.example/v1' })
  const [candidate] = await researchParts(client, 'LR45A 433mhz')
  expect(candidate).toMatchObject({ exact: false, searched: false, sources: [] })
})

it('extracts a product thumbnail only for the selected module and permitted image hosts', () => {
  const html = '<title>LR35A LR45A</title><meta property="og:image" content="/images/rf.jpg?a=1&amp;b=2"/>'
  expect(pageImage(html, url, 'LR45A')).toBe('https://fnrf.cc/images/rf.jpg?a=1&b=2')
  expect(pageImage(html, url, 'LR47A')).toBeUndefined()
  expect(pageImage(html.replace('/images', 'https://127.0.0.1/images'), url, 'LR45A')).toBeUndefined()
})

it('uses a cited product photo if the distributor and direct image both fail', async () => {
  const [result] = await researchParts(new OpenAiClient(async () => webResult([part]), settings), 'LR45A 433MHz')
  const jpeg = new Uint8Array([255, 216, 255])
  const photo = vi.fn(async () => jpeg)
  const found = await withThumbnail(result, false, async () => ({ info: null }), photo,
    async (page, mpn) => pageImage('<title>LR45A</title><meta content="/rx.jpg" property="og:image">', page, mpn))
  expect(found.thumbnail).toBe(jpeg)
  expect(found.imageUrl).toBe('https://fnrf.cc/rx.jpg')
})
