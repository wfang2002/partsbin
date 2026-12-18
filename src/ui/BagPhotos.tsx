import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { clipboardImages } from '../platform/clipboard'
import { appendBagPhotos, type BagPhoto, type BagPhotos } from '../domain/bagPhotos'
import { pickFiles } from '../platform/files'
import { toJpeg } from '../platform/image'
import { scanner } from '../scan'
import { toBase64 } from '../util/crypto'
import { Photo } from './Photo'
import { Button, errorText, useToast } from './kit'

export function BagPreview({ photo, alt }: { photo: BagPhoto; alt: string }) {
  const style = 'size-16 rounded-lg object-contain bg-raised'
  return typeof photo === 'string'
    ? <Photo hash={photo} alt={alt} fit="contain" className={style} />
    : <img src={'data:image/jpeg;base64,' + toBase64(photo)} alt={alt} className={style} />
}

export function BagPhotoEditor({ value, onChange, busy, onBusy }: {
  value: BagPhotos
  onChange: (value: BagPhotos) => void
  busy: boolean
  onBusy: (busy: boolean) => void
}) {
  const toast = useToast()
  const [closeUp, setCloseUp] = useState(false)
  const editor = useRef<HTMLFieldSetElement>(null)
  const [working, setWorking] = useState<'camera' | 'files' | 'clipboard'>()
  const [manualPaste, setManualPaste] = useState(false)
  const add = async (source: 'camera' | 'files' | 'clipboard' | Blob[]) => {
    if (busy) return
    setWorking(typeof source === 'string' ? source : 'clipboard')
    onBusy(true)
    try {
      let files: (Blob | undefined)[]
      if (source === 'camera') files = [(await scanner.capturePhoto())?.blob]
      else if (source === 'files') files = await pickFiles('image/*')
      else if (source === 'clipboard') {
        try {
          files = await clipboardImages(navigator.clipboard)
        } catch {
          // Some webviews only provide clipboard files via a user-initiated paste.
          setManualPaste(true)
          return
        }
        if (!files.length) {
          toast('Copy an image first, then paste it here.', 'error')
          return
        }
      } else files = source
      const items = []
      for (const file of files) if (file) items.push(await toJpeg(file))
      const key = closeUp ? 'closeUpPhotoBlobs' : 'bagPhotoBlobs'
      if (items.length) {
        setManualPaste(false)
        onChange(appendBagPhotos(value, key, items))
      }
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      setWorking(undefined)
      onBusy(false)
    }
  }
  const paste = useEffectEvent((event: ClipboardEvent) => {
    const field = editor.current
    if (!field || busy || event.defaultPrevented) return
    const sheets = document.querySelectorAll('[data-sheet]')
    const sheet = field.closest('[data-sheet]')
    if (sheet !== (sheets[sheets.length - 1] ?? null)) return
    // Only listen outside the photo controls when editing a bag in a sheet.
    const inside = event.target instanceof Node && field.contains(event.target)
    if (!inside && !sheet) return
    const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
    if (!files.length) {
      if (inside && event.target instanceof HTMLInputElement) {
        event.preventDefault()
        toast('Copy an image first, then paste it here.', 'error')
      }
      return
    }
    event.preventDefault()
    void add(files)
  })
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => paste(event)
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  return (
    <fieldset ref={editor} disabled={busy} className="space-y-2">
      <legend className="text-sm font-medium">Bag photos</legend>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select aria-label="Photo type" className="rounded-lg bg-raised p-2"
          value={closeUp ? 'part' : 'bag'} onChange={e => setCloseUp(e.target.value === 'part')}>
          <option value="bag">Whole bag</option>
          <option value="part">Close-up</option>
        </select>
        <Button small icon="camera" busy={working === 'camera'} onClick={() => add('camera')}>Camera</Button>
        <Button small busy={working === 'files'} onClick={() => add('files')}>Add photos</Button>
        <Button small busy={working === 'clipboard'} onClick={() => add('clipboard')}>Paste image</Button>
      </div>
      {manualPaste && (
        <div className="space-y-1 text-sm">
          <p>Press ⌘V or Ctrl+V, or touch and hold the field and choose Paste.</p>
          <input aria-label="Paste image here" placeholder="Paste image here" autoComplete="off"
            className="w-full rounded-lg border border-line bg-raised p-2" />
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        {(['bagPhotoBlobs', 'closeUpPhotoBlobs'] as const).map(key =>
          value[key]?.map((photo, i) => {
            const label = (key === 'bagPhotoBlobs' ? 'Bag ' : 'Close-up ') + (i + 1)
            return <div key={label} className="text-xs">
              <BagPreview photo={photo} alt={label} />
              <p>{label}</p>
              <button type="button" className="py-2 text-accent" aria-label={'Remove ' + label}
                onClick={() => onChange({ ...value, [key]: value[key]?.filter(item => item !== photo) })}>
                Remove
              </button>
            </div>
          }))}
      </div>
    </fieldset>
  )
}
