import type { Part, Stock } from './types'
import type { Store } from '../db/store'

export type BagPhoto = string | Uint8Array
export interface BagPhotos {
  bagPhotoBlobs?: BagPhoto[]
  closeUpPhotoBlobs?: BagPhoto[]
  photoOrder?: BagPhoto[]
}

// Only order current attachments. Older devices may add or remove photos without updating metadata.
function ordered<T>(whole: T[] = [], close: T[] = [], order: T[] = []) {
  const members = new Set([...whole, ...close])
  return [...new Set([...order.filter(item => members.has(item)), ...members])]
}

export function bagGallery(stock: Pick<Stock, 'labelPhotoBlob' | 'bagPhotoBlobs' | 'closeUpPhotoBlobs' | 'photoOrder' | 'coverPhotoHash'>) {
  const attachments = ordered(stock.bagPhotoBlobs, stock.closeUpPhotoBlobs, stock.photoOrder)
  const photos = stock.labelPhotoBlob ? [...new Set([stock.labelPhotoBlob, ...attachments])] : attachments
  const cover = stock.coverPhotoHash && photos.includes(stock.coverPhotoHash) ? stock.coverPhotoHash : photos[0]
  return { photos, cover }
}

export function appendBagPhotos(value: BagPhotos, key: 'bagPhotoBlobs' | 'closeUpPhotoBlobs', items: Uint8Array[]): BagPhotos {
  return {
    ...value,
    [key]: [...(value[key] ?? []), ...items],
    photoOrder: [...ordered(value.bagPhotoBlobs, value.closeUpPhotoBlobs, value.photoOrder), ...items],
  }
}

// Keep new JPEGs in memory until Save. Existing references need no download.
export async function saveBagPhotos(store: Store, photos: BagPhotos, previous?: Stock) {
  const { bagPhotoBlobs, closeUpPhotoBlobs, photoOrder } = photos
  const wholeChanged = bagPhotoBlobs !== previous?.bagPhotoBlobs
  const closeChanged = closeUpPhotoBlobs !== previous?.closeUpPhotoBlobs
  const hashes = new Map<BagPhoto, string>()
  const items = ordered(bagPhotoBlobs, closeUpPhotoBlobs, photoOrder)
  for (const item of items) hashes.set(item, typeof item === 'string' ? item : await store.putBlob(item))
  const refs = (list: BagPhoto[]) => [...new Set(list.map(item => hashes.get(item)!))]
  const order = refs(items)
  const clearCover = previous?.coverPhotoHash && previous.coverPhotoHash !== previous.labelPhotoBlob &&
    !order.includes(previous.coverPhotoHash)
  return {
    ...(wholeChanged && bagPhotoBlobs && { bagPhotoBlobs: refs(bagPhotoBlobs) }),
    ...(closeChanged && closeUpPhotoBlobs && { closeUpPhotoBlobs: refs(closeUpPhotoBlobs) }),
    ...((wholeChanged || closeChanged) && { photoOrder: order }),
    ...(clearCover && { coverPhotoHash: undefined }),
  }
}

type Thumbnail = Pick<Part, 'thumbnailBlob' | 'thumbnailSourceHash'>

export function cropSource(part: Thumbnail, selected: string) {
  return selected === part.thumbnailBlob ? part.thumbnailSourceHash ?? selected : selected
}

/** Display and send the same bytes. A saved crop can outlive its source bag. */
export function searchCloseUps(
  part: Thumbnail, originals: string[], selected: string, draft?: Uint8Array,
): BagPhoto[] {
  if (!selected) return originals
  const source = cropSource(part, selected)
  return [draft ?? selected, ...originals.filter(hash => hash !== selected && hash !== source)]
}
