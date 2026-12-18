import type { Fetch } from '../sync/oauth'
import { toBase64 } from '../util/crypto'
import { parseJsonAnswer, type AiClient, type AiRequest } from './client'

export const GEMINI_MODEL = 'gemini-3.5-flash-lite'

export class GeminiClient implements AiClient {
  private request: Fetch
  private key: string

  constructor(request: Fetch, key: string) {
    this.request = request
    this.key = key
  }

  async completeJson({ prompt, imageJpeg }: AiRequest) {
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
    if (!response.ok) throw new Error(response.status === 429
      ? 'Gemini quota reached. Try again later.'
      : 'Gemini request failed (' + response.status + '). Check your key and model access.')
    const data = await response.json()
    const text = data.candidates?.[0]?.content?.parts
      ?.filter((p: { thought?: boolean }) => !p.thought)
      .map((p: { text?: string }) => p.text).join('')
    if (!text) throw new Error('Gemini returned no identification.')
    return parseJsonAnswer(text)
  }
}
