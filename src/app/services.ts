import { GeminiClient } from '../ai/gemini'
import { OpenAiClient, type AiClient } from '../ai/client'
import type { Store } from '../db/store'
import type { PartFields } from '../domain/actions'
import {
  DigiKeyClient,
  lookupLcscLabel,
  lookupPart,
  type LookupKeys,
  type PartInfo,
} from '../enrich/lookup'
import { platformFetch } from '../platform/http'
import { toJpeg } from '../platform/image'
import { secrets } from '../platform/secrets'

/** Names of the secrets and device-local settings used by online features. */
export const KEYS = {
  digikeyClientId: 'digikey.clientId',
  digikeyClientSecret: 'digikey.clientSecret',
  mouserApiKey: 'mouser.apiKey',
  geminiApiKey: 'gemini.apiKey',
  openaiApiKey: 'openai.apiKey',
  aiModel: 'ai.model',
  aiBaseUrl: 'ai.baseUrl',
  aiAuto: 'ai.auto',
  autoConfirmParts: 'ai.autoConfirmParts',
} as const

export async function loadLookupKeys(): Promise<LookupKeys> {
  const [clientId, clientSecret, apiKey] = await Promise.all([
    secrets.get(KEYS.digikeyClientId),
    secrets.get(KEYS.digikeyClientSecret),
    secrets.get(KEYS.mouserApiKey),
  ])
  return {
    digikey: clientId && clientSecret ? { clientId, clientSecret } : undefined,
    mouser: apiKey ? { apiKey } : undefined,
  }
}

// Keeps the Digi-Key access token between lookups.
const lookupCache: { digikey?: DigiKeyClient; forClientId?: string } = {}

export async function lookupOnline(mpn: string) {
  const keys = await loadLookupKeys()
  if (lookupCache.forClientId !== keys.digikey?.clientId) {
    lookupCache.digikey = undefined
    lookupCache.forClientId = keys.digikey?.clientId
  }
  return lookupPart(platformFetch, keys, mpn, lookupCache)
}

/** LCSC label: C-code first, then the manufacturer part number. */
export function lookupLcscOnline(code: string | undefined, mpn: string | undefined) {
  return lookupLcscLabel(platformFetch, code, mpn)
}

/** The configured AI client, or null when no key or model is set. */
export async function loadAi(store: Store): Promise<AiClient | null> {
  const [apiKey, model, baseUrl] = await Promise.all([
    secrets.get(KEYS.openaiApiKey),
    store.getMeta<string>(KEYS.aiModel),
    store.getMeta<string>(KEYS.aiBaseUrl),
  ])
  if (!apiKey?.trim() || !model?.trim()) return null
  return new OpenAiClient(platformFetch, { apiKey, model, baseUrl })
}

export async function loadGemini(): Promise<AiClient | null> {
  const key = (await secrets.get(KEYS.geminiApiKey))?.trim()
  return key ? new GeminiClient(platformFetch, key) : null
}

/** Download a product image and keep a small copy. Failure is not an error. */
export async function downloadThumbnail(url: string): Promise<Uint8Array | undefined> {
  try {
    const response = await platformFetch(url)
    if (!response.ok || Number(response.headers.get('content-length')) > 8_000_000) return
    const blob = await response.blob()
    if (blob.size > 8_000_000) return
    return await toJpeg(blob, 480, 0.8)
  } catch {
    return undefined
  }
}

export async function savePartImage(store: Store, info: PartInfo | undefined) {
  if (!info) return
  const bytes = info.thumbnail ?? (info.imageUrl ? await downloadThumbnail(info.imageUrl) : undefined)
  return bytes ? store.putBlob(bytes) : undefined
}

/** Lookup data as part fields. */
export function partFieldsFromInfo(info: PartInfo): PartFields {
  return {
    mpn: info.mpn || undefined,
    manufacturer: info.manufacturer,
    description: info.description,
    category: info.category,
    specs: info.specs,
    datasheetUrl: info.datasheetUrl,
    source: info.source,
  }
}
