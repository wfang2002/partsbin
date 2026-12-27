import { readLabelWithAi } from '../ai/label'
import type { Store } from '../db/store'
import { recordBag } from '../domain/actions'
import type { ParsedLabel } from '../scan/types'
import { applyReading, type InboxItem } from '../domain/inbox'
import { buildInventory, findPartByMpn } from '../domain/inventory'
import { KEYS, loadAi, loadGemini, lookupOnline, partFieldsFromInfo, savePartImage } from './services'

const sameNumber = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase()

type Decision =
  | { saved: true; partId: string; title: string }
  | { saved: false; label?: ParsedLabel; warning?: string }

/** Only the vision response can supply the count. Distributor matches may also be SKU or prefix hits. */
async function checkLabel(store: Store, item: InboxItem, jpeg: Uint8Array): Promise<Decision> {
  if (!await store.getMeta<boolean>(KEYS.autoConfirmParts)) return { saved: false }
  const ai = await loadGemini() ?? await loadAi(store)
  if (!ai) return { saved: false, warning: 'Configure an AI provider to confirm labels automatically.' }
  const label = await readLabelWithAi(ai, jpeg, item.ocrText)
  const { mpn, qty } = label
  if (!mpn) return { saved: false, warning: 'AI could not read a part number.' }
  const { info } = await lookupOnline(mpn)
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
    imageBlob: await savePartImage(store, info),
  }
  // Serialize the inventory check and write so concurrent photos of one part share a part ID.
  const { db } = store
  return db.transaction('rw', db.tables, async (): Promise<Decision> => {
    if (!await store.getMeta<boolean>(KEYS.autoConfirmParts)) return { saved: false, label }
    const location = await db.locations.get(item.locationId)
    if (!location || location.deleted) return { saved: false, label, warning: 'Choose a location for this bag.' }
    const parts = await db.parts.filter(row => !row.deleted).toArray()
    const inv = buildInventory([location], parts, [], [])
    const known = findPartByMpn(inv, mpn)
    if (known && !sameNumber(known.mpn ?? '', mpn)) {
      return { saved: false, label, warning: 'Check the similar part number already in inventory.' }
    }
    const saved = await recordBag(store, inv, {
      inboxId: item.id, locationId: item.locationId, part, qty,
    })
    return { saved: true, partId: saved.partId, title: info.mpn }
  })
}

/** Leave the original photo and a reviewable reading on any unsuccessful check. */
export async function autoConfirmLabel(store: Store, item: InboxItem, jpeg: Uint8Array) {
  let result: Decision
  try {
    result = await checkLabel(store, item, jpeg)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    result = { saved: false, warning: `Automatic confirmation failed: ${message}` }
  }
  if (result.saved) return result
  if (!await store.getInbox(item.id)) return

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
  await store.saveInbox({
    ...pending,
    state: 'ready',
    warnings: warning ? [...pending.warnings, warning] : pending.warnings,
  })
}
