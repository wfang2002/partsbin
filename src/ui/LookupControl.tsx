import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { AiSection } from './pages/settings/KeysSection'
import { ResearchSources } from './ResearchSources'
import { researchParts, withThumbnail } from '../ai/part'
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
  onApply,
  autoMpn,
  lcsc,
  autoLcsc = false,
  keepPhoto = false,
  allowAiSetup = false,
}: {
  mpn: string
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

  const run = async (
    mode: 'online' | 'lcsc' | 'ai',
    target: string,
    code?: string,
    chosen?: PartInfo,
  ) => {
    const number = target.trim()
    if (!number && !code?.trim()) return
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
        const results = chosen ? [chosen] : await researchParts(ai, number)
        if (token !== latest.current) return
        if (!chosen && (results.length !== 1 || !results[0].exact)) {
          setCandidates(results)
          return
        }
        const info = await withThumbnail(results[0], keepPhoto, lookupOnline, downloadThumbnail)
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
          : `No distributor lists "${number}".`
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

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          small
          icon="search"
          busy={busy === 'online'}
          disabled={!!busy || (!mpn.trim() && !lcsc?.code)}
          onClick={() => lcsc
            ? run('lcsc', mpn.trim() || lcsc.pn || '', lcsc.code)
            : run('online', mpn)}
        >
          Search online
        </Button>
        {ai && (
          <Button small icon="sparkle" busy={busy === 'ai'}
            disabled={!!busy || !mpn.trim()} onClick={() => run('ai', mpn)}>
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
          <p>{candidates[0].searched ? 'Review possible matches' : 'No live web search on this endpoint. Check the model suggestion.'}</p>
          {candidates.map((item, i) => (
            <div key={i} className="mt-2 space-y-1 border-t border-line pt-2">
              <p className="font-medium">{item.mpn} · {item.confidence} confidence</p>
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
          {research.searched ? 'Web search' : 'Model only'} · {research.confidence} confidence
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
