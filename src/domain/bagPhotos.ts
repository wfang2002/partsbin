import type { Part } from './types'
import type { Store } from '../db/store'

export type BagPhoto = string | Uint8Array
export interface BagPhotos {
  bagPhotoBlobs?: BagPhoto[]
  closeUpPhotoBlobs?: BagPhoto[]
}

// Keep new JPEGs in memory until Save. Existing references need no download.
export async function saveBagPhotos(store: Store, photos: BagPhotos) {
  const save = async (items?: BagPhoto[]) => {
    if (!items) return
    const hashes = await Promise.all(items.map(item => typeof item === 'string' ? item : store.putBlob(item)))
    return [...new Set(hashes)]
  }
  return {
    ...(photos.bagPhotoBlobs && { bagPhotoBlobs: await save(photos.bagPhotoBlobs) }),
    ...(photos.closeUpPhotoBlobs && { closeUpPhotoBlobs: await save(photos.closeUpPhotoBlobs) }),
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
