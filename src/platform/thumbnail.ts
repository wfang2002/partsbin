// Pan offsets are fractions of the square preview, independent of display size.
export interface Crop {
  turns: number
  zoom: number
  x: number
  y: number
}

export const centered: Crop = { turns: 0, zoom: 1, x: 0, y: 0 }

export function rotate(crop: Crop, direction: 1 | -1): Crop {
  return {
    ...crop, turns: (crop.turns + direction + 4) % 4,
    x: -direction * crop.y, y: direction * crop.x,
  }
}

export function frame(width: number, height: number, crop: Crop) {
  const scale = crop.zoom / Math.min(width, height)
  const w = width * scale
  const h = height * scale
  const clamp = (value: number, extent: number) => {
    if (extent <= 1) return 0
    const limit = (extent - 1) / 2
    return Math.max(-limit, Math.min(limit, value))
  }
  const x = clamp(crop.x, crop.turns % 2 ? h : w)
  const y = clamp(crop.y, crop.turns % 2 ? w : h)
  return { ...crop, x, y, w, h }
}

export function drawThumbnail(canvas: HTMLCanvasElement, image: HTMLImageElement, crop: Crop) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Cannot draw the thumbnail.')
  const { x, y, w, h, turns } = frame(image.naturalWidth, image.naturalHeight, crop)
  ctx.save()
  ctx.imageSmoothingQuality = 'high'
  ctx.scale(canvas.width, canvas.height)
  ctx.translate(0.5 + x, 0.5 + y)
  ctx.rotate(turns * Math.PI / 2)
  ctx.drawImage(image, -w / 2, -h / 2, w, h)
  ctx.restore()
}
