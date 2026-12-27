import { taskQueue, timedRead } from '../util/tasks'
import type { Fetch } from '../sync/oauth'
import { toBase64 } from '../util/crypto'
import { parseJsonAnswer, type AiClient, type AiRequest } from './client'

export const GEMINI_MODEL = 'gemini-3.5-flash-lite'

// Clients are recreated for each label. Share the schedule across the app.
const schedule = taskQueue(1)
let nextStart = 0
const interval = 5000
const quotaMessage = 'Gemini quota reached. Try again later.'

async function retryDelay(response: Response) {
  const header = response.headers.get('Retry-After')
  if (header) {
    const ms = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now()
    if (Number.isFinite(ms)) return Math.max(0, ms)
  }
  const data = await response.json().catch(() => null)
  const delay = data?.error?.details?.find((detail: { retryDelay?: string }) => detail.retryDelay)?.retryDelay
  return typeof delay === 'string' && /^\d+(\.\d+)?s$/.test(delay) ? Number.parseFloat(delay) * 1000 : 0
}

export class GeminiClient implements AiClient {
  private request: Fetch
  private key: string

  constructor(request: Fetch, key: string) {
    this.request = request
    this.key = key
  }

  completeJson(input: AiRequest) {
    return schedule(async () => {
      for (let attempt = 0; ; attempt++) {
        const wait = nextStart - Date.now()
        if (wait > 60_000) throw new Error(quotaMessage)
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
        nextStart = Date.now() + interval
        const result = await timedRead(this.send(input), 45_000, 'Gemini request')
        if ('answer' in result) return result.answer
        nextStart = Date.now() + Math.max(result.delay, interval * 2 ** attempt)
        if (attempt >= 2) throw new Error(quotaMessage)
      }
    })
  }

  private async send({ prompt, imageJpeg }: AiRequest) {
    const parts: unknown[] = [{ text: prompt }]
    if (imageJpeg) parts.push({ inlineData: { mimeType: 'image/jpeg', data: toBase64(imageJpeg) } })
    const response = await this.request(
      'https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      },
    )
    if (response.status === 429) return { delay: await retryDelay(response) }
    if (!response.ok) throw new Error('Gemini request failed (' + response.status + '). Check your key and model access.')
    const data = await response.json()
    const text = data.candidates?.[0]?.content?.parts
      ?.filter((p: { thought?: boolean }) => !p.thought)
      .map((p: { text?: string }) => p.text).join('')
    if (!text) throw new Error('Gemini returned no identification.')
    return { answer: parseJsonAnswer(text) }
  }
}
