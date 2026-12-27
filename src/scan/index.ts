import { taskQueue, timedRead } from '../util/tasks'
import { platformKind } from '../platform/env'
import { parseLabel } from './labelParsers'
import { nativeScanner } from './nativeScanner'
import type { Barcode, LabelImage, ParsedLabel, Scanner } from './types'
import { resetOcr, webScanner } from './webScanner'

export const scanner: Scanner = platformKind === 'ios' ? nativeScanner : webScanner

export interface LabelReading {
  barcodes: Barcode[]
  ocrText: string
  label: ParsedLabel
  /** Problems reading barcodes or text, for display. */
  warnings: string[]
}

// One shared OCR worker. Queue time does not count against a photo's deadline.
const scan = taskQueue(1)

export function readLabel(image: LabelImage, { skipOcr = false } = {}): Promise<LabelReading> {
  return scan(() => recognize(image, skipOcr))
}

/** Read barcodes and printed text from one label photo and combine them. */
async function recognize(image: LabelImage, skipOcr: boolean): Promise<LabelReading> {
  const warnings: string[] = []
  const [barcodes, ocrText] = await Promise.all([
    timedRead(scanner.readBarcodes(image), 30_000, 'Barcode scan').catch((e) => {
      warnings.push(`Barcodes could not be read: ${message(e)}`)
      return [] as Barcode[]
    }),
    skipOcr ? '' : timedRead(scanner.recognizeText(image), 30_000, 'Text recognition').catch((e) => {
      if (scanner === webScanner) resetOcr()
      warnings.push(`Text could not be read: ${message(e)}`)
      return ''
    }),
  ])
  return { barcodes, ocrText, label: parseLabel(barcodes, ocrText), warnings }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
