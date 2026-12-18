import { useState } from 'react'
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
  const add = async (camera: boolean) => {
    onBusy(true)
    try {
      const files = camera ? [(await scanner.capturePhoto())?.blob] : await pickFiles('image/*')
      const items = []
      for (const file of files) if (file) items.push(await toJpeg(file))
      const key = closeUp ? 'closeUpPhotoBlobs' : 'bagPhotoBlobs'
      if (items.length) onChange(appendBagPhotos(value, key, items))
    } catch (error) {
      toast(errorText(error), 'error')
    } finally {
      onBusy(false)
    }
  }
  return (
    <fieldset disabled={busy} className="space-y-2">
      <legend className="text-sm font-medium">Bag photos</legend>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <select aria-label="Photo type" className="rounded-lg bg-raised p-2"
          value={closeUp ? 'part' : 'bag'} onChange={e => setCloseUp(e.target.value === 'part')}>
          <option value="bag">Whole bag</option>
          <option value="part">Close-up</option>
        </select>
        <Button small icon="camera" onClick={() => add(true)}>Camera</Button>
        <Button small busy={busy} onClick={() => add(false)}>Add photos</Button>
      </div>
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
