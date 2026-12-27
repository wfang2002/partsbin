import { pendingMatches } from '../../import/orders'
import { OrderDetails } from '../OrderDetails'
import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { labelJobs, readingStatus, usePendingLabels, useReadingStatus } from '../../app/labelJobs'
import { LabelProgress } from '../LabelProgress'
import { autoConfirmLabel, canResumeAutoConfirm, resumeAutoConfirm } from '../../app/autoConfirm'
import { readLabelWithAi } from '../../ai/label'
import { useApp, useSetting } from '../../app/context'
import { BagPhotoEditor } from '../BagPhotos'
import { saveBagPhotos, type BagPhotos } from '../../domain/bagPhotos'
import { KEYS, savePartImage, loadGemini, loadAi, partFieldsFromInfo } from '../../app/services'
import { recordBag, type PartFields } from '../../domain/actions'
import { applyReading, newInboxItem, nextInboxItem, type InboxItem } from '../../domain/inbox'
import {
  findPartByMpn,
  formatQty,
  partPhotoHash,
  partTitle,
  pathLabel,
} from '../../domain/inventory'
import type { Part } from '../../domain/types'
import type { PartInfo } from '../../enrich/lookup'
import { toJpeg } from '../../platform/image'
import { readLabel, scanner } from '../../scan'
import { parseLabel, parseLocationQr } from '../../scan/labelParsers'
import type { LabelImage, ParsedLabel } from '../../scan/types'
import { newId } from '../../util/crypto'
import { LocationSelect } from '../LocationSelect'
import { LookupControl } from '../LookupControl'
import {
  EMPTY_DRAFT,
  PartForm,
  draftToFields,
  mergeIntoDraft,
  type PartDraft,
} from '../PartForm'
import { PartThumb } from '../PartThumb'
import { QuantityInput, type Quantity } from '../StockEditor'
import { Photo, ZoomablePhoto } from '../Photo'
import {
  Banner,
  Button,
  Card,
  Chip,
  Field,
  PageHeader,
  SectionTitle,
  Spinner,
  errorText,
  useToast,
} from '../kit'

/** Longest side of the label photo saved with a photographed bag. */
const LABEL_THUMB_MAX = 640
const INBOX_PHOTO_MAX = 1280

const LABEL_SOURCE: Record<ParsedLabel['source'], string> = {
  digikey: 'Read from the Digi-Key barcode.',
  mouser: 'Read from the Mouser barcode.',
  lcsc: 'Read from the LCSC label.',
  barcode: 'Read from the barcode.',
  ocr: '',
  ai: 'Read by AI. Check the details.',
  none: 'Nothing on the label could be read. Type the details in, or try another photo.',
}

/** What is known about the bag being recorded. */
interface Capture {
  id: string
  awaitingReading?: boolean
  photos?: BagPhotos
  draft: PartDraft
  distributorPn?: string
  confirmed?: string[]
  quantity: Quantity
  /** Other strings on the label that could be the part number. */
  candidates: string[]
  status?: string
  warnings: string[]
  /** Label photo kept with the bag: longest side 640px. */
  photoJpeg?: Uint8Array
  /** Larger copy used only to read the label. Not stored. */
  aiJpeg?: Uint8Array
  photoUrl?: string
  ocrText: string
  /** Part number to look up automatically. */
  autoMpn?: string
  /** C-code and manufacturer part number when the label says LCSC.COM. */
  lcscLookup?: { code?: string; pn?: string }
  usedAi: boolean
  found?: PartInfo
}

function lcscLookupOf(label: ParsedLabel): { code?: string; pn?: string } | undefined {
  if (label.source !== 'lcsc') return undefined
  const code = label.distributorPn
  const pn = label.mpn && label.mpn.toUpperCase() !== code?.toUpperCase() ? label.mpn : undefined
  if (!code && !pn) return undefined
  return { code, pn }
}

const labelToFields = (label: ParsedLabel): PartFields => ({
  mpn: label.mpn,
  manufacturer: label.manufacturer,
  description: label.description,
  category: label.category,
  specs: label.specs,
})

function newCapture(): Capture {
  return { id: newId(), draft: EMPTY_DRAFT, quantity: {}, candidates: [], warnings: [], ocrText: '', usedAi: false }
}

export function CapturePage() {
  const { inv, store, sync } = useApp()
  const navigate = useNavigate()
  const toast = useToast()
  const [params] = useSearchParams()
  const fixedPart = inv.partById.get(params.get('part') ?? '')

  const [lastLocation, setLastLocation] = useSetting<string | null>('ui.lastLocation', null)
  const [chosenLocation, setChosenLocation] = useState<string | null>(params.get('loc'))
  const candidateLocation = chosenLocation ?? lastLocation
  const locationId = candidateLocation && inv.locById.has(candidateLocation) ? candidateLocation : null

  const [autoConfirm] = useSetting(KEYS.autoConfirmParts, false)
  const [aiAuto] = useSetting(KEYS.aiAuto, false)
  const [capture, setCapture] = useState<Capture | null>(null)
  /** Quantity when adding a bag of a part that is already known. */
  const [fixedPhotos, setFixedPhotos] = useState<BagPhotos>({})
  const [expandedPhotoId, setExpandedPhotoId] = useState<string>()
  const [photoBusy, setPhotoBusy] = useState(false)
  const [fixedQuantity, setFixedQuantity] = useState<Quantity>({})
  const [reading, setReading] = useState(false)
  const [shooting, setShooting] = useState(false)
  const inbox = usePendingLabels(useLiveQuery(() => store.listInbox(), [store]) ?? [])
  const interrupted = autoConfirm ? inbox.filter(canResumeAutoConfirm) : []
  const [resuming, setResuming] = useState(false)
  /** Waiting label currently open for confirmation. */
  const [reviewId, setReviewId] = useState<string | null>(null)
  const reviewIdRef = useRef<string | null>(null)
  const reviewEdited = useRef(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [session, setSession] = useState<{ partId: string; title: string; where: string }[]>([])

  // Pick up photos sent by another device when opening Add.
  useEffect(() => { sync.schedule(500) }, [sync])

  // Free the preview image when it is replaced or the page closes.
  const photoUrl = capture?.photoUrl
  useEffect(() => () => {
    if (photoUrl) URL.revokeObjectURL(photoUrl)
  }, [photoUrl])

  const applyLabel = (label: ParsedLabel, base: Capture): Capture => ({
    ...base,
    distributorPn: label.distributorPn ?? base.distributorPn,
    draft: mergeIntoDraft(base.draft, labelToFields(label), label.source === 'ai'),
    quantity: base.quantity.qty === undefined && label.qty !== undefined ? { qty: label.qty } : base.quantity,
    candidates: [...new Set([...base.candidates, ...label.mpnCandidates])].filter(
      (c) => c !== label.mpn,
    ),
    status: LABEL_SOURCE[label.source],
    lcscLookup: lcscLookupOf(label),
    autoMpn:
      label.source === 'lcsc'
        ? undefined
        : label.mpn && label.confidence === 'high'
          ? label.mpn
          : base.autoMpn,
    usedAi: base.usedAi || label.source === 'ai',
  })

  const captureFromItem = (item: InboxItem, photoJpeg: Uint8Array, photoUrl: string): Capture => {
    const next = applyLabel(
      {
        source: item.source,
        mpn: item.mpn,
        manufacturer: item.manufacturer,
        description: item.description,
        category: item.category,
        qty: item.qty,
        distributorPn: item.distributorPn,
        specs: item.specs,
        mpnCandidates: item.mpnCandidates,
        confidence: item.confidence,
      },
      {
        ...newCapture(),
        id: item.id,
        awaitingReading: item.state === 'reading',
        warnings: item.warnings,
        ocrText: item.ocrText,
        photoJpeg,
        photoUrl,
      },
    )
    return next
  }

  const readWithAi = async (target: Capture) => {
    if (!target.photoJpeg) return
    setAiBusy(true)
    try {
      const ai = await loadGemini() ?? await loadAi(store)
      if (!ai) {
        toast('Configure Gemini or OpenAI in Settings first.', 'error')
        return
      }
      const label = await readLabelWithAi(ai, target.aiJpeg ?? target.photoJpeg, target.ocrText)
      if (reviewIdRef.current === target.id) reviewEdited.current = true
      setCapture(current => current?.id === target.id
        ? { ...applyLabel(label, current), awaitingReading: false }
        : current)
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setAiBusy(false)
    }
  }

  const activeLabel = inbox.find(item => item.id === reviewId)
  const readingStatusText = useReadingStatus(activeLabel)
  const status = capture?.awaitingReading ? readingStatusText : capture?.status
  const reviewGone = !!reviewId && !activeLabel && !saving
  const readingArrived = useEffectEvent((next: InboxItem) => {
    const id = next.id
    if (reviewIdRef.current !== id) return
    if (reviewEdited.current) {
      setCapture(current => current?.id === id
        ? { ...current, awaitingReading: false, status: undefined }
        : current)
      return
    }
    setCapture((current) =>
      current?.id === id && current.photoJpeg && current.photoUrl
        ? { ...captureFromItem(next, current.photoJpeg, current.photoUrl), photos: current.photos }
        : current,
    )
  })
  useEffect(() => {
    if (activeLabel?.state === 'ready' && capture?.awaitingReading) readingArrived(activeLabel)
  }, [activeLabel, capture?.awaitingReading])

  const showAdded = (item: InboxItem, saved: { partId: string; title: string }) => {
    const where = pathLabel(inv, item.locationId)
    const entry = { partId: saved.partId, title: saved.title, where }
    setSession(current => [entry, ...current])
    toast(`Added ${entry.title} to ${where}`)
  }

  const resumeInterrupted = async () => {
    setResuming(true)
    try {
      await Promise.all(interrupted.map(async item => {
        if (!labelJobs.start(item.id, true)) return
        try {
          const saved = await resumeAutoConfirm(store, item.id)
          if (saved) showAdded(item, saved)
        } catch (error) {
          toast(errorText(error), 'error')
        } finally {
          labelJobs.finish(item.id)
        }
      }))
    } finally {
      setResuming(false)
      sync.schedule(0)
    }
  }

  const finishReading = async (item: InboxItem, image: LabelImage, jpeg: Uint8Array) => {
    try {
      let next: InboxItem
      try {
        next = applyReading(item, await readLabel(image, { skipOcr: autoConfirm }))
      } catch (e) {
        next = { ...item, state: 'ready', warnings: [errorText(e)] }
      }
      if (!await store.getInbox(item.id)) return
      if (!autoConfirm) {
        await store.saveInbox(next)
        return
      }
      // Preserve the local reading if the app closes while online checks are queued.
      await store.saveInbox({ ...next, state: 'reading' })
      const saved = await autoConfirmLabel(store, next, jpeg)
      if (saved) showAdded(item, saved)
    } finally {
      labelJobs.finish(item.id)
      if (autoConfirm) sync.schedule(0)
    }
  }

  const enqueue = async (image: LabelImage, placeId: string) => {
    const photoJpeg = await toJpeg(image.blob, INBOX_PHOTO_MAX)
    const photoHash = await store.putBlob(photoJpeg)
    const item = newInboxItem(newId(), placeId, photoHash)
    item.autoConfirmPending = autoConfirm
    labelJobs.start(item.id, autoConfirm)
    try {
      await store.saveInbox(item)
    } catch (e) {
      labelJobs.finish(item.id)
      throw e
    }
    void finishReading(item, image, photoJpeg).catch(e => toast(errorText(e), 'error'))
  }

  const photographBox = async () => {
    if (!locationId) {
      toast('Choose the place these bags go into.', 'error')
      return
    }
    labelJobs.setPhotographing(true)
    setShooting(true)
    let added = 0
    try {
      for (;;) {
        const image = await scanner.capturePhoto()
        if (!image) break
        await enqueue(image, locationId)
        added += 1
      }
      if (added > 0) {
        sync.schedule(0)
        if (autoConfirm) {
          toast('Photos saved. Labels that need review will appear below.')
        } else {
          toast(added === 1
            ? 'Saved 1 label. Confirm it when you are ready.'
            : `Saved ${added} labels. Confirm them when you are ready.`)
        }
      }
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      labelJobs.setPhotographing(false)
      setShooting(false)
    }
  }

  const openReview = async (selected: InboxItem) => {
    const data = await store.getBlob(selected.photoHash)
    // Recognition or another review may have finished while the photo loaded.
    const item = await store.getInbox(selected.id)
    if (!item) {
      closeReview()
      return
    }
    if (!data) {
      sync.schedule(0)
      toast('The label photo has not downloaded yet. Sync and try again.', 'error')
      closeReview()
      return
    }
    reviewEdited.current = false
    reviewIdRef.current = item.id
    setReviewId(item.id)
    setChosenLocation(item.locationId)
    setCapture(
      captureFromItem(
        item,
        data,
        URL.createObjectURL(new Blob([data as BlobPart], { type: 'image/jpeg' })),
      ),
    )
  }

  const closeReview = () => {
    reviewIdRef.current = null
    setReviewId(null)
    setCapture(null)
  }

  const showNext = async (currentId: string) => {
    const next = nextInboxItem(inbox, currentId, (await store.listInbox()).filter(item => !labelJobs.isAuto(item.id)))
    if (next) await openReview(next)
    else closeReview()
  }

  const discardReview = async () => {
    if (!reviewId) {
      setCapture(null)
      return
    }
    await store.removeInbox(reviewId)
    await showNext(reviewId)
  }

  const photograph = async () => {
    try {
      const image = await scanner.capturePhoto()
      if (!image) return
      setReading(true)
      if (autoConfirm) {
        await enqueue(image, locationId ?? '')
        return
      }
      const [result, aiJpeg, photoJpeg] = await Promise.all([
        readLabel(image),
        toJpeg(image.blob),
        toJpeg(image.blob, LABEL_THUMB_MAX),
      ])
      const next = applyLabel(result.label, {
        ...newCapture(),
        warnings: result.warnings,
        ocrText: result.ocrText,
        photoJpeg,
        aiJpeg,
        photoUrl: URL.createObjectURL(new Blob([photoJpeg as BlobPart], { type: 'image/jpeg' })),
      })
      setCapture(next)
      setReading(false)
      if (aiAuto && result.label.confidence === 'low') await readWithAi(next)
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setReading(false)
    }
  }

  const scanBarcode = async () => {
    try {
      const barcode = await scanner.scanLive()
      if (!barcode) return
      const scannedLocation = parseLocationQr(barcode.text)
      if (scannedLocation) {
        if (inv.locById.has(scannedLocation)) setChosenLocation(scannedLocation)
        else toast('That sticker belongs to a place that no longer exists here.', 'error')
        return
      }
      const label = parseLabel([barcode], '')
      const next = applyLabel(label, newCapture())
      // A barcode that is not a known label format is most likely the part number itself.
      if (!label.mpn && label.mpnCandidates.length === 0) {
        const raw = barcode.text.trim().slice(0, 60)
        if (pendingMatches(inv, raw).length) next.distributorPn = raw
        next.candidates = [raw]
      }
      setCapture(next)
    } catch (e) {
      toast(errorText(e), 'error')
    }
  }

  const [fixedOrders, setFixedOrders] = useState<string[]>([])
  const matches = pendingMatches(inv, fixedPart?.mpn ?? capture?.draft.mpn, capture?.distributorPn)
  const selected = fixedPart ? fixedOrders : capture?.confirmed ?? []
  const confirmed = matches.filter((o) => selected.includes(o.id))
  const orderPicker = matches.length > 0 && (
    <fieldset className="space-y-2">
      <legend className="font-semibold">Pending intake orders</legend>
      <p className="text-sm text-muted">
        Check the lines that belong to this bag. Saving links only checked lines.
        Enter the actual bag quantity separately.
      </p>
      {matches.map((o) => (
        <label key={o.id} className="flex cursor-pointer gap-3 rounded-xl border border-line bg-surface p-3">
          <input
            type="checkbox"
            className="mt-0.5 size-5 shrink-0 accent-accent"
            checked={selected.includes(o.id)}
            onChange={(e) => {
              const ids = e.target.checked ? [...selected, o.id] : selected.filter((id) => id !== o.id)
              if (fixedPart) setFixedOrders(ids)
              else if (capture) {
                reviewEdited.current = true
                setCapture({ ...capture, confirmed: ids })
              }
            }}
          />
          <OrderDetails order={o} />
        </label>
      ))}
    </fieldset>
  )

  const save = async () => {
    if (!locationId) {
      toast('Choose the place this bag goes into.', 'error')
      return
    }
    if (!capture && !fixedPart) return
    setSaving(true)
    try {
      let part: PartFields = {}
      let labelPhotoBlob: string | undefined
      if (capture) {
        part = draftToFields(capture.draft)
        const match = confirmed[0]
        if (match) {
          part.mpn ||= match.mpn || match.distributorPn
          part.manufacturer ||= match.manufacturer
          part.description ||= match.description
        }
        if (!fixedPart && !part.mpn && !part.description) {
          toast('Enter a part number or a description.', 'error')
          return
        }
        part.ocrText = capture.ocrText.trim().slice(0, 4000) || undefined
        const found = capture.found?.source === 'ai' && capture.found.mpn !== part.mpn
          ? undefined : capture.found
        if (found?.sources?.length) part.sources = found.sources
        part.source = found?.source ?? (capture.usedAi ? 'ai' : 'manual')
        if (!reviewId && capture.photoJpeg) labelPhotoBlob = await store.putBlob(capture.photoJpeg)
        const known = fixedPart ?? findPartByMpn(inv, part.mpn)
        if (!known?.imageBlob) {
          part.imageBlob = await savePartImage(store, found)
        }
      }
      const quantity = capture?.quantity ?? fixedQuantity
      const result = await recordBag(store, inv, {
        inboxId: reviewId ?? undefined,
        partId: fixedPart?.id,
        confirmedOrderIds: confirmed.map((o) => o.id),
        part,
        locationId,
        qty: quantity.qty,
        qtyApprox: quantity.qtyApprox,
        labelPhotoBlob,
        ...await saveBagPhotos(store, capture?.photos ?? fixedPhotos),
      })
      await setLastLocation(locationId)
      const where = pathLabel(inv, locationId)
      // A bag added to a known part is listed under that part's own name.
      const known = fixedPart ?? findPartByMpn(inv, part.mpn)
      const title = known ? partTitle(known) : part.mpn || part.description || 'Part'
      toast(`Saved to ${where}`)
      if (reviewId) {
        await showNext(reviewId)
        return
      }
      if (fixedPart) {
        navigate(`/part/${fixedPart.id}`, { replace: true })
        return
      }
      setSession((current) => [{ partId: result.partId, title, where }, ...current])
      setCapture(null)
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setSaving(false)
    }
  }

  const setDraft = (draft: PartDraft) => {
    reviewEdited.current = true
    setCapture((current) => (current ? { ...current, draft, confirmed: draft.mpn === current.draft.mpn ? current.confirmed : [] } : current))
  }
  const existing = capture && !fixedPart ? findPartByMpn(inv, capture.draft.mpn) : undefined

  const saveButton = (
    <Button variant="primary" icon="check" busy={saving} disabled={photoBusy || reviewGone} onClick={save}>
      {reviewId && inbox.length > 1 ? 'Save and next' : 'Save'}
    </Button>
  )
  const quantityInput = capture && (
    <QuantityInput
      action={reviewId ? saveButton : undefined}
      value={capture.quantity}
      onChange={(quantity) => {
        reviewEdited.current = true
        setCapture({ ...capture, quantity })
      }}
    />
  )

  return (
    <>
      <PageHeader
        title={
          reviewId && !activeLabel ? 'Label review' : reviewId
            ? `Confirm label ${Math.max(inbox.findIndex((row) => row.id === reviewId), 0) + 1} of ${inbox.length}`
            : fixedPart
              ? `Add a bag of ${partTitle(fixedPart)}`
              : 'Add parts'
        }
        onBack={
          reviewId
            ? closeReview
            : fixedPart || capture
              ? () => (capture && !fixedPart ? setCapture(null) : navigate(-1))
              : undefined
        }
      />
      <div className="space-y-4 p-3">
        <Card className="p-3">
          <Field
            label="Goes into"
            hint={
              inv.locations.length === 0 ? (
                <>
                  There are no places yet.{' '}
                  <Link to="/locations" className="font-medium text-accent">
                    Add a room or box first.
                  </Link>
                </>
              ) : (
                'This location stays selected as you add more bags.'
              )
            }
          >
            <LocationSelect value={locationId} onChange={setChosenLocation} scan />
          </Field>
        </Card>

        {fixedPart ? (
          <Card className="space-y-4 p-3">
            {orderPicker}
            <BagPhotoEditor value={fixedPhotos} onChange={setFixedPhotos} busy={photoBusy} onBusy={setPhotoBusy} />
            <QuantityInput value={fixedQuantity} onChange={setFixedQuantity} />
            <Button variant="primary" icon="check" busy={saving} disabled={photoBusy} onClick={save}>
              Save
            </Button>
          </Card>
        ) : capture ? (
          <>
            <Card className="space-y-3 p-3">
              {capture.photoUrl ? (
                <ZoomablePhoto
                  src={capture.photoUrl}
                  alt="The label you photographed"
                  extraControl={
                    <Button
                      small
                      aria-expanded={expandedPhotoId === capture.id}
                      disabled={photoBusy}
                      onClick={() => setExpandedPhotoId(id => id === capture.id ? undefined : capture.id)}
                    >
                      {expandedPhotoId === capture.id ? 'Hide photos' : 'Add photos'}
                    </Button>
                  }
                />
              ) : null}
              {status ? (
                <Banner tone={capture.awaitingReading || capture.draft.mpn || capture.draft.description ? 'info' : 'warn'}>
                  {status}
                </Banner>
              ) : null}
              {capture.warnings.map((warning) => (
                <Banner key={warning} tone="warn">
                  {warning}
                </Banner>
              ))}
              {(!capture.photoUrl || expandedPhotoId === capture.id) && (
                <BagPhotoEditor key={capture.id} value={capture.photos ?? {}}
                  busy={photoBusy} onBusy={setPhotoBusy} onChange={photos => {
                    if (reviewIdRef.current !== reviewId) return
                    setCapture(current => current?.id === capture.id ? { ...current, photos } : current)
                  }} />
              )}
              {capture.photoJpeg ? (
                <Button small icon="sparkle" busy={aiBusy} onClick={() => readWithAi(capture)}>
                  Read with AI
                </Button>
              ) : null}
              {existing ? <DuplicateNotice part={existing} locationId={locationId} /> : null}

              <PartForm
                draft={capture.draft}
                onChange={setDraft}
                mpnExtra={
                  <>
                    {reviewId && quantityInput}
                    {capture.candidates.length > 0 ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-sm text-muted">Also on the label:</span>
                        {capture.candidates.map((candidate) => (
                          <Chip
                            key={candidate}
                            onClick={() => setDraft({ ...capture.draft, mpn: candidate })}
                          >
                            {candidate}
                          </Chip>
                        ))}
                      </div>
                    ) : null}
                    <LookupControl
                      key={capture.id}
                      mpn={capture.draft.mpn}
                      description={capture.draft.description}
                      closeUps={capture.photos?.closeUpPhotoBlobs}
                      keepPhoto={Boolean(existing?.imageBlob)}
                      lcsc={capture.lcscLookup}
                      autoLcsc={!existing && Boolean(capture.lcscLookup)}
                      autoMpn={existing ? undefined : capture.autoMpn}
                      onApply={(info) => {
                        reviewEdited.current = true
                        setCapture((current) =>
                          current
                            ? {
                                ...current,
                                found: info,
                                confirmed: info.mpn === current.draft.mpn ? current.confirmed : [],
                                draft: mergeIntoDraft({ ...current.draft, mpn: info.mpn }, partFieldsFromInfo(info), info.source !== 'ai'),
                              }
                            : current,
                        )
                      }}
                    />
                  </>
                }
              />
              {!reviewId && quantityInput}
              {capture.ocrText.trim() ? (
                <details>
                  <summary className="cursor-pointer text-sm text-muted">Text read from the label</summary>
                  <pre className="mt-2 font-mono text-sm break-words whitespace-pre-wrap">
                    {capture.ocrText}
                  </pre>
                </details>
              ) : null}
            </Card>
            {orderPicker}
            {reviewGone && (
              <Banner tone="warn">This label was already confirmed or discarded. Go back to the list.</Banner>
            )}
            <div className="flex flex-wrap gap-2">
              {!reviewId && saveButton}
              <Button variant="ghost" disabled={saving} onClick={() => reviewGone ? closeReview() : void discardReview()}>
                {reviewGone ? 'Back to labels' : reviewId ? 'Discard this label' : 'Discard'}
              </Button>
            </div>
          </>
        ) : reading || shooting ? (
          <Card className="flex items-center gap-3 p-4">
            <Spinner />
            {shooting
              ? 'Saving the label. The camera opens again for the next one. Cancel it when the box is done.'
              : 'Reading the label'}
          </Card>
        ) : (
          <div className="grid gap-2 sm:grid-cols-3">
            <Button variant="primary" icon="camera" onClick={() => void photographBox()} className="min-h-16 sm:col-span-3">
              Photograph a box
            </Button>
            <p className="text-sm text-muted sm:col-span-3">
              {autoConfirm
                ? 'AI checks each label and saves exact matches with counts of 1–100. Review the rest below.'
                : 'Photograph each label here, then confirm on this device or another device synced to the same library.'}
            </p>
            <Button icon="camera" onClick={photograph} className="min-h-16">
              Photograph label
            </Button>
            <Button icon="qr" onClick={scanBarcode} className="min-h-16">
              Scan barcode
            </Button>
            <Button icon="edit" onClick={() => setCapture(newCapture())} className="min-h-16">
              Type it in
            </Button>
          </div>
        )}

        {!capture && !fixedPart && <LabelProgress />}
        {inbox.length > 0 && !capture && !fixedPart ? (
          <>
            <div className="flex items-baseline justify-between gap-2">
              <SectionTitle>Labels to confirm ({inbox.length})</SectionTitle>
              {interrupted.length > 0 && (
                <Button small busy={resuming} onClick={resumeInterrupted}>
                  Resume auto confirm
                </Button>
              )}
            </div>
            <Card>
              <ul className="divide-y divide-line">
                {inbox.map((item) => {
                  const where = pathLabel(inv, item.locationId)
                  const name = item.mpn || item.description || readingStatus(item) || 'Label'
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => void openReview(item)}
                        className="flex w-full items-center gap-3 px-3 py-2 text-left hover:text-accent"
                      >
                        <Photo
                          hash={item.photoHash}
                          alt={`Label${where ? ` in ${where}` : ''}`}
                          className="size-14 shrink-0 rounded-lg"
                        />
                        <span className="min-w-0">
                          <span className="block font-medium break-words">{name}</span>
                          <span className="block text-sm text-muted">{where || 'Choose a place'}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </Card>
          </>
        ) : null}

        {session.length > 0 && !capture ? (
          <>
            <SectionTitle>Just added</SectionTitle>
            <ul className="space-y-2">
              {session.map((entry, index) => {
                const part = inv.partById.get(entry.partId)
                const bags = inv.stockByPart.get(entry.partId) ?? []
                return (
                  <li key={index}>
                    <Link
                      to={`/part/${entry.partId}`}
                      className="flex items-start gap-3 rounded-xl border border-line bg-surface p-3 hover:border-accent"
                    >
                      <PartThumb
                        hash={partPhotoHash(part, bags)}
                        alt={`Photo of ${entry.title}`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium break-words">{entry.title}</span>
                        <span className="mt-1 block text-sm text-muted">{entry.where}</span>
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </>
        ) : null}
      </div>
    </>
  )
}

/** Tells the user they already own this part, and where it is. */
function DuplicateNotice({ part, locationId }: { part: Part; locationId: string | null }) {
  const { inv } = useApp()
  const stock = inv.stockByPart.get(part.id) ?? []
  const sameSpot = stock.some((s) => s.locationId === locationId)
  return (
    <Banner tone="warn">
      <p className="font-medium">You already have {partTitle(part)}.</p>
      {stock.length === 0 ? (
        <p>No bags of it are recorded at the moment.</p>
      ) : (
        <ul className="mt-1">
          {stock.map((s) => (
            <li key={s.id}>
              {pathLabel(inv, s.locationId)}
              {formatQty(s) ? ` (${formatQty(s)})` : ''}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1">
        {sameSpot
          ? 'Saving adds a second bag in the same place.'
          : 'Saving adds this bag to the same part.'}{' '}
        <Link to={`/part/${part.id}`} className="font-medium underline">
          Open the part
        </Link>
      </p>
    </Banner>
  )
}
