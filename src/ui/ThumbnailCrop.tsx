import { useRef, useState } from 'react'
import { useBlobUrl } from '../app/context'
import { centered, drawThumbnail, frame, rotate, type Crop } from '../platform/thumbnail'
import { Button, errorText } from './kit'

export function ThumbnailCrop({ hash, initial, onApply, onCancel }: {
  hash: string
  initial?: Crop
  onApply: (image: Uint8Array, crop: Crop) => void
  onCancel: () => void
}) {
  const url = useBlobUrl(hash)
  const [image, setImage] = useState<HTMLImageElement>()
  const [crop, setCrop] = useState(initial ?? centered)
  const [error, setError] = useState('')
  const [encoding, setEncoding] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; start: Crop } | null>(null)

  const adjust = (next: Crop, source = image) => {
    if (!canvas.current || !source || encoding) return
    const { x, y } = frame(source.naturalWidth, source.naturalHeight, next)
    try {
      drawThumbnail(canvas.current, source, next)
      setCrop({ ...next, x, y })
    } catch (e) {
      setError(errorText(e))
    }
  }

  const apply = async () => {
    if (!canvas.current || !image) return
    setEncoding(true)
    try {
      const blob = await new Promise<Blob | null>(resolve =>
        canvas.current!.toBlob(resolve, 'image/jpeg', 0.9))
      if (!blob) throw new Error('Could not encode the thumbnail.')
      onApply(new Uint8Array(await blob.arrayBuffer()), crop)
    } catch (e) {
      setError(errorText(e))
      setEncoding(false)
    }
  }

  return (
    <fieldset disabled={encoding} className="mt-3 space-y-3 rounded-xl border border-line p-3">
      <legend className="px-1 text-sm font-medium">Crop and rotate</legend>
      {url && <img hidden src={url} alt="" onLoad={e => {
          setImage(e.currentTarget)
          adjust(crop, e.currentTarget)
        }}
        onError={() => setError('Could not open this close-up.')} />}
      {error ? <p role="alert">{error}</p> : !image &&
        <p className="text-sm text-muted">Waiting for the photo. Sync if it is on another device.</p>}
      <canvas ref={canvas} width={640} height={640} tabIndex={0}
        aria-label="Thumbnail preview. Drag or use arrow keys to position the photo."
        className="mx-auto block aspect-square w-full max-w-72 cursor-grab touch-none rounded-lg bg-raised active:cursor-grabbing"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: crop }
        }}
        onLostPointerCapture={() => { drag.current = null }}
        onPointerMove={e => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          const side = e.currentTarget.getBoundingClientRect().width
          adjust({ ...d.start, x: d.start.x + (e.clientX - d.x) / side, y: d.start.y + (e.clientY - d.y) / side })
        }}
        onKeyDown={e => {
          const step = e.shiftKey ? 0.1 : 0.01
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
          if (!dx && !dy) return
          e.preventDefault()
          adjust({ ...crop, x: crop.x + dx, y: crop.y + dy })
        }} />
      <p className="text-center text-xs text-muted">Drag to position. The original photo stays unchanged.</p>
      <label className="flex items-center gap-3 text-sm">
        Zoom
        <input className="min-w-0 flex-1 accent-accent" type="range" min="1" max="6" step="0.05"
          value={crop.zoom} onChange={e => {
            const zoom = Number(e.target.value)
            adjust({ ...crop, zoom, x: crop.x * zoom / crop.zoom, y: crop.y * zoom / crop.zoom })
          }} />
        <span className="w-11 text-right">{Math.round(crop.zoom * 100)}%</span>
      </label>
      <div className="flex flex-wrap justify-center gap-2">
        <Button small aria-label="Rotate left 90 degrees" onClick={() => adjust(rotate(crop, -1))}>↶ Left</Button>
        <Button small aria-label="Rotate right 90 degrees" onClick={() => adjust(rotate(crop, 1))}>↷ Right</Button>
        <Button small variant="ghost" onClick={() => adjust(centered)}>Reset</Button>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button small variant="primary" busy={encoding} disabled={!image || !!error} onClick={apply}>Apply crop</Button>
        <Button small variant="ghost" onClick={onCancel}>Cancel crop</Button>
      </div>
    </fieldset>
  )
}
