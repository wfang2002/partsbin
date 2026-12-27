import { taskQueue, timedRead } from '../util/tasks'
import { GeminiClient } from '../ai/gemini'
import { readLabelWithAi } from '../ai/label'
import type { Store } from '../db/store'
import { planBag } from '../domain/actions'
import type { ParsedLabel } from '../scan/types'
import { applyReading, type InboxItem } from '../domain/inbox'
import { buildInventory, findPartByMpn } from '../domain/inventory'
import { KEYS, loadAi, loadGemini, lookupOnline, partFieldsFromInfo, savePartImage } from './services'

const checkQueue = taskQueue(2)
const sameNumber = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase()

type Decision =
  | { saved: true; partId: string; title: string }
  | { saved: false; label?: ParsedLabel; warning?: string }

// Retry only database operations, outside the aborted transaction. Never replay AI requests.
const interrupted = /TransactionInactiveError|PrematureCommitError|without an in-progress transaction/i

async function retryTransaction<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      if (attempt >= 2 || !interrupted.test(String(error))) throw error
      await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt))
    }
  }
}

/** Only the vision response can supply the count. Distributor matches may also be SKU or prefix hits. */
async function checkLabel(store: Store, item: InboxItem, jpeg: Uint8Array): Promise<Decision> {
  if (!await retryTransaction(() => store.getMeta<boolean>(KEYS.autoConfirmParts))) return { saved: false }
  const ai = await timedRead(loadGemini().then(client => client ?? loadAi(store)), 10_000, 'AI settings')
  if (!ai) return { saved: false, warning: 'Configure an AI provider to confirm labels automatically.' }
  // Gemini times each attempt separately, excluding queue waits and backoff.
  const reading = readLabelWithAi(ai, jpeg, item.ocrText)
  const label = ai instanceof GeminiClient ? await reading : await timedRead(reading, 45_000, 'AI label reading')
  const { mpn, qty } = label
  if (!mpn) return { saved: false, warning: 'AI could not read a part number.' }
  const { info } = await timedRead(lookupOnline(mpn), 25_000, 'Distributor search')
  if (!info?.exact || info.source === 'ai' || !sameNumber(info.mpn, mpn)) {
    return { saved: false, label, warning: 'No exact distributor match for the AI part number.' }
  }
  if (qty === undefined || !Number.isInteger(qty) || qty < 1 || qty > 100) {
    return { saved: false, label, warning: 'Check the quantity. AI must read a whole number from 1 to 100.' }
  }

  const part = {
    ...partFieldsFromInfo(info),
    manufacturer: info.manufacturer || label.manufacturer,
    description: info.description || label.description,
    category: info.category || label.category,
    specs: { ...label.specs, ...info.specs },
    ocrText: item.ocrText.trim().slice(0, 4000) || undefined,
    imageBlob: await timedRead(savePartImage(store, info), 8000, 'Product image').catch(() => undefined),
  }
  // Serialize the inventory check and write so concurrent photos of one part share a part ID.
  const { db } = store
  try {
    return await retryTransaction(() => store.confirmInbox<Decision>(item.id, async () => {
      const [setting, location, parts] = await Promise.all([
        db.meta.get(KEYS.autoConfirmParts),
        db.locations.get(item.locationId),
        db.parts.toArray(),
      ])
      if (!setting?.value) return { result: { saved: false, label } }
      if (!location || location.deleted) {
        return { result: { saved: false, label, warning: 'Choose a location for this bag.' } }
      }
      const inv = buildInventory([location], parts.filter(row => !row.deleted), [], [])
      const known = findPartByMpn(inv, mpn)
      if (known && !sameNumber(known.mpn ?? '', mpn)) {
        return { result: { saved: false, label, warning: 'Check the similar part number already in inventory.' } }
      }
      const { changes, result } = planBag(inv, {
        inboxId: item.id, locationId: item.locationId, part, qty,
      })
      return { changes, result: { saved: true, partId: result.partId, title: info.mpn } }
    }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const warning = interrupted.test(String(error))
      ? 'The database was interrupted. Check the recognized details and save this bag manually.'
      : `Could not save this bag automatically. ${message}`
    return { saved: false, label, warning }
  }
}

/** Leave the original photo and a reviewable reading on any unsuccessful check. */
export async function autoConfirmLabel(store: Store, item: InboxItem, jpeg: Uint8Array) {
  let result: Decision
  try {
    result = await checkQueue(() => checkLabel(store, item, jpeg))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    result = { saved: false, warning: `Automatic confirmation failed: ${message}` }
  }
  if (result.saved) return result
  if (!await retryTransaction(() => store.getInbox(item.id))) return

  const { label, warning } = result
  const candidates = [...item.mpnCandidates, ...(item.mpn ? [item.mpn] : [])]
  const pending = label ? applyReading(item, {
    ocrText: item.ocrText,
    warnings: item.warnings,
    label: {
      ...label,
      distributorPn: item.distributorPn,
      mpnCandidates: [...new Set([...label.mpnCandidates, ...candidates])],
    },
  }) : item
  await retryTransaction(() => store.saveInbox({
    ...pending,
    state: 'ready',
    warnings: warning ? [...pending.warnings, warning] : pending.warnings,
  }))
}
