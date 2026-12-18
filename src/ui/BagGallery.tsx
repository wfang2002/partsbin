import { useState } from 'react'
import { useApp, useBlobUrl } from '../app/context'
import { bagGallery } from '../domain/bagPhotos'
import type { Stock } from '../domain/types'
import { Photo, ZoomablePhoto } from './Photo'
import { Button, Sheet, cx, errorText, useToast } from './kit'

function showThumbnail(button: HTMLButtonElement | null) {
  button?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export function BagGallery({ stock, where }: { stock: Stock; where: string }) {
  const { photos, cover } = bagGallery(stock)
  const [selected, setSelected] = useState<string>()
  if (!cover) return null
  const alt = 'Bag in ' + where
  if (photos.length === 1) {
    return <Photo hash={cover} alt={alt} zoomable className="size-16 shrink-0 rounded-lg" />
  }
  const current = selected && photos.includes(selected) ? selected : cover
  const index = photos.indexOf(current)
  const label = (hash: string) => hash === stock.labelPhotoBlob ? 'Label'
    : stock.closeUpPhotoBlobs?.includes(hash) ? 'Close-up' : 'Whole bag'
  return (
    <>
      <button type="button" className="relative size-16 shrink-0 self-center"
        aria-label={'View ' + photos.length + ' photos of the bag in ' + where}
        onClick={() => setSelected(cover)}>
        <Photo hash={cover} alt={alt} className="size-16 rounded-lg" />
        <span className="absolute right-1 bottom-1 rounded-md bg-black/75 px-1.5 text-xs text-white">
          {photos.length}
        </span>
      </button>
      {selected && (
        <Sheet title={alt} onClose={() => setSelected(undefined)} wide>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <Button small aria-label="Previous photo"
                onClick={() => setSelected(photos[(index + photos.length - 1) % photos.length])}>←</Button>
              <div className="flex min-w-0 gap-2 overflow-x-auto p-1">
                {photos.map((hash, i) => (
                  <button key={hash} type="button" aria-pressed={current === hash}
                    ref={current === hash ? showThumbnail : undefined}
                    aria-label={label(hash) + ' ' + (i + 1) + (hash === cover ? ', cover' : '')}
                    className={cx('relative shrink-0 rounded-lg', current === hash && 'ring-2 ring-accent')}
                    onClick={() => setSelected(hash)}>
                    <Photo hash={hash} alt="" className="size-14 rounded-lg" />
                    {hash === cover && <span className="absolute inset-x-0 bottom-0 rounded-b-lg bg-black/75 text-xs text-white">Cover</span>}
                  </button>
                ))}
              </div>
              <Button small aria-label="Next photo"
                onClick={() => setSelected(photos[(index + 1) % photos.length])}>→</Button>
            </div>
            <GalleryPhoto key={current} hash={current} alt={label(current) + ' in ' + where}
              stockId={stock.id} isCover={current === cover} />
          </div>
        </Sheet>
      )}
    </>
  )
}

function GalleryPhoto({ hash, alt, stockId, isCover }: {
  hash: string
  alt: string
  stockId: string
  isCover: boolean
}) {
  const { store } = useApp()
  const toast = useToast()
  const url = useBlobUrl(hash)
  const [saving, setSaving] = useState(false)
  const setCover = async () => {
    setSaving(true)
    try {
      // A display preference should not change the bag's last inventory check.
      await store.put('stock', stockId, { coverPhotoHash: hash })
      toast('Bag cover updated')
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      setSaving(false)
    }
  }
  if (!url) {
    return (
      <div className="grid h-[42dvh] place-items-center rounded-lg bg-raised text-sm text-muted">
        Photo unavailable. Sync to download it.
      </div>
    )
  }
  return (
    <ZoomablePhoto src={url} alt={alt} frameClassName="h-[42dvh]"
      hint="Pinch or double-tap to zoom."
      controls={
        <Button small className="shrink-0" variant={isCover ? 'secondary' : 'primary'}
          disabled={isCover} busy={saving} onClick={setCover}>
          {isCover ? 'Current cover' : 'Set as cover'}
        </Button>
      }
    />
  )
}
