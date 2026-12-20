import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { AiSection } from './pages/settings/KeysSection'
import { ResearchSources } from './ResearchSources'
import { useApp } from '../app/context'
import type { BagPhoto } from '../domain/bagPhotos'
import { BagPreview } from './BagPhotos'
import { hybridSearch } from '../ai/hybrid'
import { withThumbnail } from '../ai/part'
import { useAiSearch } from '../app/useAiSearch'
import { toBase64 } from '../util/crypto'
import { downloadThumbnail, lookupLcscOnline, lookupOnline } from '../app/services'
import { LOOKUP_SOURCE_NAME, type PartInfo } from '../enrich/lookup'
import { Banner, Button, errorText } from './kit'

/**
 * Search by part number. An exact match is applied at once; a
 * merely similar one is shown and applied only if the user accepts it.
 */
export function LookupControl({
  mpn,
  description = '',
  closeUps = [],
  cropping = false,
  preferredCloseUp,
  onApply,
  autoMpn,
  lcsc,
  autoLcsc = false,
  keepPhoto = false,
  allowAiSetup = false,
}: {
  mpn: string
  description?: string
  closeUps?: BagPhoto[]
  cropping?: boolean
  preferredCloseUp?: BagPhoto
  /** Must not depend on values from the render it was created in. */
  onApply: (info: PartInfo) => void
  /** Look this part number up without being asked. */
  autoMpn?: string
  /** C-code and manufacturer part number read from an LCSC label. */
  lcsc?: { code?: string; pn?: string }
  /** Search the LCSC label once, C-code first, without being asked. */
  autoLcsc?: boolean
  keepPhoto?: boolean
  allowAiSetup?: boolean
}) {
  const { client, reload } = useAiSearch()
  const ai = client === 'unavailable' ? null : client
  const { store } = useApp()
  const [useNumber, setUseNumber] = useState(true)
  const [useDescription, setUseDescription] = useState(false)
  // Preserve the opt-in when a newly applied crop replaces the first preview.
  const [selected, setSelected] = useState<BagPhoto>()
  const [previous, setPrevious] = useState(preferredCloseUp)
  if (previous !== preferredCloseUp) {
    setPrevious(preferredCloseUp)
    if (selected) setSelected(preferredCloseUp ?? closeUps[0])
  }
  const photo = ai?.gemini && selected && closeUps.includes(selected) ? selected : undefined
  const selectedNumber = useNumber ? mpn.trim() : ''
  const detail = useDescription ? description.trim() : ''
  const [settingUp, setSettingUp] = useState(false)
  const [busy, setBusy] = useState<'online' | 'ai'>()
  const [preview, setPreview] = useState<string>()
  const [candidates, setCandidates] = useState<PartInfo[]>([])
  const [research, setResearch] = useState<PartInfo>()
  const [similar, setSimilar] = useState<PartInfo>()
  const [message, setMessage] = useState<{ tone: 'ok' | 'warn'; text: string }>()
  const latest = useRef<symbol>(Symbol())

  // Reset the previous result when the user changes the number. A discarded
  // form must never receive a late response, even when the next bag has the same MPN.
  const [tracked, setTracked] = useState(mpn)
  if (tracked !== mpn) {
    setTracked(mpn)
    setBusy(undefined)
    setSimilar(undefined)
    setCandidates([])
    setResearch(undefined)
    setMessage(undefined)
    setPreview(undefined)
  }
  useEffect(() => () => { latest.current = Symbol() }, [mpn])

  const aiToken = useRef<symbol | undefined>(undefined)
  const [inputs, setInputs] = useState({ detail, useNumber, photo })
  if (inputs.detail !== detail || inputs.useNumber !== useNumber || inputs.photo !== photo) {
    setInputs({ detail, useNumber, photo })
    setCandidates([])
    if (busy === 'ai') setBusy(undefined)
  }
  useEffect(() => () => {
    if (aiToken.current === latest.current) latest.current = Symbol()
  }, [detail, useNumber, photo])

  const run = async (
    mode: 'online' | 'lcsc' | 'ai',
    target: string,
    code?: string,
    chosen?: PartInfo,
  ) => {
    const number = target.trim()
    if (mode !== 'ai' && !number && !code?.trim()) return
    const token = Symbol()
    latest.current = token
    setBusy(mode === 'ai' ? 'ai' : 'online')
    setSimilar(undefined)
    setCandidates([])
    setResearch(undefined)
    setMessage(undefined)
    setPreview(undefined)
    try {
      if (mode === 'ai') {
        if (!ai) return
        aiToken.current = token
        const imageJpeg = chosen ? undefined : typeof photo === 'string' ? await store.getBlob(photo) : photo
        if (token !== latest.current) return
        if (!chosen && photo && !imageJpeg) throw new Error('Close-up has not downloaded yet. Sync and try again.')
        const results = chosen ? [chosen] : await hybridSearch(ai, {
          number: selectedNumber || undefined, description: detail || undefined, imageJpeg,
        }, id => lookupLcscOnline(undefined, id))
        if (token !== latest.current) return
        if (!chosen && (results.length !== 1 || !results[0].exact)) {
          setCandidates(results)
          return
        }
        const info = await withThumbnail(results[0], keepPhoto, null, downloadThumbnail)
        if (token !== latest.current) return
        setTracked(info.mpn)
        setResearch(info)
        onApply(info)
        if (info.thumbnail) setPreview(`data:image/jpeg;base64,${toBase64(info.thumbnail)}`)
        const note = keepPhoto ? 'Existing photo kept.' : info.thumbnail
          ? 'Photo ready to save.' : 'No product photo available.'
        setMessage({ tone: 'ok', text: `Review the AI suggestions before saving. ${note}` })
        return
      }
      const { info, errors } = mode === 'lcsc'
        ? await lookupLcscOnline(code, number)
        : await lookupOnline(number)
      if (token !== latest.current) return
      if (info?.exact) {
        onApply(info)
        setMessage({ tone: 'ok', text: `Details filled in from ${LOOKUP_SOURCE_NAME[info.source]}.` })
      } else if (info) {
        setSimilar(info)
      } else {
        const missing = mode === 'lcsc'
          ? `LCSC does not list ${[code, number].filter(Boolean).join(' or ')}.`
          : `No configured distributor returned a match for "${number}".`
        setMessage({ tone: 'warn', text: errors.join(' ') || missing })
      }
    } catch (e) {
      if (token === latest.current) setMessage({ tone: 'warn', text: errorText(e) })
    } finally {
      if (token === latest.current) setBusy(undefined)
    }
  }

  const autoLookup = useEffectEvent(() => {
    if (busy === 'ai') return
    if (autoLcsc) void run('lcsc', lcsc?.pn ?? '', lcsc?.code)
    else if (autoMpn) void run('online', autoMpn)
  })
  useEffect(() => {
    if (!autoLcsc && !autoMpn) return
    // Coalesce rapid scanner updates and give a manual request priority.
    const previous = latest.current
    const timer = setTimeout(() => {
      if (latest.current === previous) autoLookup()
    }, 150)
    return () => clearTimeout(timer)
  }, [autoLcsc, autoMpn, lcsc?.code, lcsc?.pn])

  const distributorQuery = mpn.trim() || lcsc?.pn?.trim() || lcsc?.code?.trim() || ''
  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          small
          icon="search"
          busy={busy === 'online'}
          disabled={!!busy || !distributorQuery}
          onClick={() => run('online', distributorQuery)}
        >
          Search Distributor
        </Button>
        {ai && (
          <Button small icon="sparkle" busy={busy === 'ai'}
            disabled={!!busy || !!(photo && cropping) || !(selectedNumber || detail || photo)} onClick={() => run('ai', selectedNumber)}>
            AI Search
          </Button>
        )}
        {allowAiSetup && client === null && (
          <Button small icon="sparkle" aria-expanded={settingUp}
            onClick={() => setSettingUp(!settingUp)}>
            {settingUp ? 'Close setup' : 'Set up AI Search'}
          </Button>
        )}
      </div>
      {ai && (
        <fieldset className="space-y-1 text-sm">
          <legend className="text-muted">Include in AI Search</legend>
          <div className="flex flex-wrap gap-x-4">
            <label className="flex min-h-9 items-center gap-2">
              <input type="checkbox" checked={useNumber} onChange={e => setUseNumber(e.target.checked)} />
              Part number
            </label>
            <label className="flex min-h-9 items-center gap-2">
              <input type="checkbox" checked={useDescription} onChange={e => setUseDescription(e.target.checked)} />
              Description
            </label>
            <label className="flex min-h-9 items-center gap-2">
              <input type="checkbox" disabled={!ai.gemini || !closeUps.length} checked={!!photo}
                onChange={e => setSelected(e.target.checked ? closeUps[0] : undefined)} />
              Close-up photo
            </label>
          </div>
          {photo && <div className="flex flex-wrap gap-2">
            {closeUps.map((item, i) => (
              <button type="button" key={i} aria-pressed={photo === item} onClick={() => setSelected(item)}
                className={photo === item ? 'rounded-lg ring-2 ring-accent' : 'opacity-60'}>
                <BagPreview photo={item} alt={'Close-up ' + (i + 1)} />
              </button>
            ))}
          </div>}
          <p className="text-xs text-muted">
            {!ai.gemini ? 'Set up Gemini to use a close-up.' : !closeUps.length
              ? 'Add a close-up to a bag to use it here.' : cropping && photo
                ? 'Apply or cancel the crop before searching with a photo.'
                : 'Only the highlighted image goes to Gemini.'}
            {ai.openai && ' Web fallback may send selected text or a recognized number to OpenAI.'}
          </p>
        </fieldset>
      )}
      {client === 'unavailable' && (
        <Banner tone="warn">
          AI Search could not read your saved settings.{' '}
          <Button small onClick={reload}>Retry</Button>
        </Banner>
      )}
      {allowAiSetup && settingUp && client === null && (
        <AiSection onConfigured={() => {
          setSettingUp(false)
          reload()
        }} />
      )}
      {candidates.length > 0 && (
        <Banner tone="info">
          <p>{candidates[0].searched || candidates[0].provider ? 'Review possible matches' : 'No live web search on this endpoint. Check the model suggestion.'}</p>
          {candidates.map((item, i) => (
            <div key={i} className="mt-2 space-y-1 border-t border-line pt-2">
              <p className="font-medium">{item.mpn} · {item.provider ?? 'OpenAI'} · {item.confidence} confidence</p>
              <p>{[item.manufacturer, item.description].filter(Boolean).join(' · ')}</p>
              <p>{Object.entries(item.specs).map(([k, v]) => `${k} ${v}`).join(' · ')}</p>
              <ResearchSources urls={item.sources} />
              <Button small onClick={() => run('ai', mpn, undefined, item)}>Use {item.mpn}</Button>
            </div>
          ))}
          <Button small variant="ghost" onClick={() => setCandidates([])}>Dismiss</Button>
        </Banner>
      )}
      {research && (
        <div className="text-sm">
          {research.provider ?? (research.searched ? 'Web search' : 'Model only')} · {research.confidence} confidence
          <ResearchSources urls={research.sources} />
        </div>
      )}
      {preview && <img src={preview} alt={`Suggested thumbnail for ${mpn}`}
        className="size-20 rounded-lg border border-line bg-white object-contain" />}
      {message ? <Banner tone={message.tone}>{message.text}</Banner> : null}
      {similar ? (
        <Banner tone="warn">
          <p>
            No exact match. The closest at {LOOKUP_SOURCE_NAME[similar.source]} is{' '}
            <strong>{similar.mpn}</strong>
            {similar.description ? ` (${similar.description})` : ''}.
          </p>
          <div className="mt-2 flex gap-2">
            <Button
              small
              onClick={() => {
                onApply(similar)
                setSimilar(undefined)
              }}
            >
              Use this part
            </Button>
            <Button small variant="ghost" onClick={() => setSimilar(undefined)}>
              Ignore
            </Button>
          </div>
        </Banner>
      ) : null}
    </div>
  )
}
