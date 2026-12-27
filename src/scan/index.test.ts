import { afterEach, expect, it, vi } from 'vitest'
import { readLabel, scanner } from './index'
import { resetOcr } from './webScanner'

vi.mock('./nativeScanner', () => ({ nativeScanner: {} }))
vi.mock('./webScanner', () => ({
  webScanner: { readBarcodes: vi.fn(), recognizeText: vi.fn() },
  resetOcr: vi.fn(),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('preserves photo order and releases the next scan after a stalled OCR read', async () => {
  vi.useFakeTimers()
  vi.mocked(scanner.readBarcodes).mockResolvedValue([])
  vi.mocked(scanner.recognizeText)
    .mockImplementationOnce(() => new Promise<string>(() => {}))
    .mockResolvedValueOnce('second label')
    .mockResolvedValueOnce('third label')
  const batch = [1, 2, 3].map(() => readLabel({ blob: new Blob() }))
  expect(scanner.recognizeText).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(30_000)
  const [first, second, third] = await Promise.all(batch)
  expect(first.warnings[0]).toContain('timed out')
  expect(resetOcr).toHaveBeenCalledOnce()
  expect(second.ocrText).toBe('second label')
  expect(third.ocrText).toBe('third label')
  expect(vi.getTimerCount()).toBe(0)
})

it('skips local OCR for auto-confirm photos while retaining barcode results', async () => {
  const barcode = { format: 'Code128', text: 'ABC-123' }
  vi.mocked(scanner.readBarcodes).mockResolvedValue([barcode])
  const results = await Promise.all([1, 2, 3].map(() =>
    readLabel({ blob: new Blob() }, { skipOcr: true }),
  ))
  expect(scanner.recognizeText).not.toHaveBeenCalled()
  for (const result of results) {
    expect(result).toMatchObject({ ocrText: '', barcodes: [barcode], warnings: [] })
  }
})
