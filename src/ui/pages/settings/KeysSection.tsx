import { useEffect, useRef, useState } from 'react'
import { listOpenAiModels } from '../../../ai/client'
import { useApp, useSetting } from '../../../app/context'
import { KEYS, lookupOnline } from '../../../app/services'
import { LOOKUP_SOURCE_NAME } from '../../../enrich/lookup'
import { platformFetch } from '../../../platform/http'
import { openExternal } from '../../../platform/open'
import { secrets, secretsAreSecure } from '../../../platform/secrets'
import {
  Banner,
  Button,
  Card,
  Field,
  Input,
  SectionTitle,
  Select,
  errorText,
  useToast,
} from '../../kit'

/** Text fields backed by the device's secret store, saved together. */
function useSecrets<K extends string>(keys: readonly K[]) {
  const [values, setValues] = useState<Record<K, string>>(
    () => Object.fromEntries(keys.map((k) => [k, ''])) as Record<K, string>,
  )
  const [loaded, setLoaded] = useState(false)
  const saved = useRef(values)
  const toast = useToast()
  useEffect(() => {
    let cancelled = false
    void Promise.all(keys.map(async (k) => [k, (await secrets.get(k)) ?? ''] as const)).then(
      (entries) => {
        if (cancelled) return
        saved.current = Object.fromEntries(entries) as Record<K, string>
        setValues(saved.current)
        setLoaded(true)
      },
      () => {
        if (!cancelled) toast('Could not access saved keys. Check Keychain access and reopen Settings.', 'error')
      },
    )
    return () => {
      cancelled = true
    }
  }, [keys, toast])
  const save = async () => {
    for (const key of keys) {
      const value = values[key].trim()
      if (value === saved.current[key]) continue
      if (value) await secrets.set(key, value)
      else await secrets.remove(key)
      saved.current = { ...saved.current, [key]: value }
    }
  }
  const set = (key: K, value: string) => setValues((current) => ({ ...current, [key]: value }))
  return { values, set, save, loaded }
}

const SECRET_HINT = secretsAreSecure
  ? "Kept in this device's keychain. Never synced."
  : 'Browser preview: kept in this browser only, without keychain protection.'

function SecretInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <Field label={label}>
      <Input
        type="password"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
}

const LOOKUP_KEYS = [KEYS.digikeyClientId, KEYS.digikeyClientSecret, KEYS.mouserApiKey] as const

export function LookupSection() {
  const toast = useToast()
  const { values, set, save, loaded } = useSecrets(LOOKUP_KEYS)
  const [testMpn, setTestMpn] = useState('NE555P')
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<{ tone: 'ok' | 'warn'; text: string }>()

  const open = (url: string) => openExternal(url).catch((e) => toast(errorText(e), 'error'))

  const saveKeys = async () => {
    try {
      await save()
      toast('Keys saved')
    } catch (e) {
      toast(errorText(e), 'error')
    }
  }

  const test = async () => {
    setTesting(true)
    setResult(undefined)
    try {
      await save()
      const { info, errors } = await lookupOnline(testMpn)
      if (info) {
        setResult({
          tone: errors.length > 0 ? 'warn' : 'ok',
          text: [
            `Found ${info.mpn} at ${LOOKUP_SOURCE_NAME[info.source]}: ${info.description ?? 'no description'}.`,
            ...errors,
          ].join(' '),
        })
      } else {
        setResult({ tone: 'warn', text: errors.join(' ') || 'Nothing was found for that part number.' })
      }
    } catch (e) {
      setResult({ tone: 'warn', text: errorText(e) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <>
      <SectionTitle>Part lookup</SectionTitle>
      <Card className="space-y-3 p-4">
        <p className="text-sm text-muted">
          PartsBin looks the part number up at LCSC with no key, and at Digi-Key or Mouser
          when you add a free API key. If those have no exact match, it searches Octopart.
          An exact match fills in the description, specifications and datasheet link. {SECRET_HINT}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button small icon="link" onClick={() => open('https://developer.digikey.com/')}>
            Get Digi-Key keys
          </Button>
          <Button
            small
            icon="link"
            onClick={() => open('https://www.mouser.com/api-search/')}
          >
            Get a Mouser key
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <SecretInput
            label="Digi-Key client ID"
            value={values[KEYS.digikeyClientId]}
            onChange={(v) => set(KEYS.digikeyClientId, v)}
          />
          <SecretInput
            label="Digi-Key client secret"
            value={values[KEYS.digikeyClientSecret]}
            onChange={(v) => set(KEYS.digikeyClientSecret, v)}
          />
        </div>
        <SecretInput
          label="Mouser search API key"
          value={values[KEYS.mouserApiKey]}
          onChange={(v) => set(KEYS.mouserApiKey, v)}
        />
        <Button variant="primary" disabled={!loaded} onClick={saveKeys}>
          Save keys
        </Button>
        <div className="flex items-end gap-2 border-t border-line pt-3">
          <div className="min-w-0 flex-1">
            <Field label="Try a part number">
              <Input value={testMpn} onChange={(e) => setTestMpn(e.target.value)} />
            </Field>
          </div>
          <Button busy={testing} disabled={!loaded || !testMpn.trim()} onClick={test}>
            Test
          </Button>
        </div>
        {result ? <Banner tone={result.tone}>{result.text}</Banner> : null}
      </Card>
    </>
  )
}

const AI_KEYS = [KEYS.openaiApiKey, KEYS.geminiApiKey] as const

export function AiSection({ onConfigured }: { onConfigured?: () => void }) {
  const { store } = useApp()
  const toast = useToast()
  const { values, set, save, loaded } = useSecrets(AI_KEYS)
  const [savedModel] = useSetting(KEYS.aiModel, '')
  const [savedBaseUrl] = useSetting(KEYS.aiBaseUrl, '')
  const [autoConfirm, setAutoConfirm] = useSetting(KEYS.autoConfirmParts, false)
  const [auto, setAuto] = useSetting(KEYS.aiAuto, false)
  const [model, setModel] = useState<string>()
  const [baseUrl, setBaseUrl] = useState<string>()
  const [models, setModels] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const apiKey = values[KEYS.openaiApiKey]
  const modelValue = model ?? savedModel
  const baseUrlValue = baseUrl ?? savedBaseUrl

  const saveAll = async () => {
    try {
      await save()
      await store.setMeta(KEYS.aiModel, modelValue.trim())
      await store.setMeta(KEYS.aiBaseUrl, baseUrlValue.trim())
      toast('AI settings saved')
      onConfigured?.()
    } catch (e) {
      toast(errorText(e), 'error')
    }
  }

  const loadModels = async () => {
    setLoading(true)
    try {
      const found = await listOpenAiModels(
        platformFetch,
        apiKey.trim(),
        baseUrlValue.trim() || undefined,
      )
      setModels(found)
      toast(
        found.length > 0
          ? `${found.length} models available. Pick one from the list under Model.`
          : 'The key works, but no usable models were listed.',
      )
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <SectionTitle>AI providers</SectionTitle>
      <Card className="space-y-3 p-4">
        <p className="text-sm text-muted">
          Gemini 3.5 Flash-Lite reads labels and identifies parts from selected text and close-ups.
          Use a free-tier Google AI Studio project to avoid Gemini charges. Google may use free-tier
          inputs to improve its products. LCSC and Octopart receive part numbers for specifications and photos.
          {SECRET_HINT}
        </p>
        <SecretInput label="Gemini API key" value={values[KEYS.geminiApiKey]}
          onChange={(v) => set(KEYS.geminiApiKey, v)} />
        <p className="text-sm text-muted">
          Optional OpenAI web fallback uses selected text or an identified part number and may cost
          extra. Choose a model with Responses web search. OpenAI also handles Ask AI and reads
          label photos only if Gemini is unconfigured. Close-ups go only to Gemini.
        </p>
        <SecretInput
          label="OpenAI API key"
          value={apiKey}
          onChange={(v) => set(KEYS.openaiApiKey, v)}
        />
        <Field
          label="Model"
          hint="Use a model that accepts images. Type a name, or load the list and pick one."
        >
          <Input
            value={modelValue}
            onChange={(e) => setModel(e.target.value)}
            placeholder="Model name"
          />
          {models.length > 0 ? (
            <Select
              className="mt-2"
              aria-label="Models for this key"
              value={models.includes(modelValue) ? modelValue : ''}
              onChange={(e) => {
                if (e.target.value) setModel(e.target.value)
              }}
            >
              <option value="">{models.length} models for this key</option>
              {models.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </Select>
          ) : null}
        </Field>
        <Button small busy={loading} disabled={!apiKey.trim()} onClick={loadModels}>
          Load model list
        </Button>
        <details>
          <summary className="cursor-pointer text-sm text-muted">Advanced</summary>
          <div className="mt-2">
            <Field
              label="API address"
              hint="Leave empty for OpenAI. Any service with the same chat completions API works."
            >
              <Input
                type="url"
                value={baseUrlValue}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
              />
            </Field>
          </div>
        </details>
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            className="size-5 accent-accent"
            checked={auto}
            onChange={(e) => void setAuto(e.target.checked)}
          />
          <span>Read a label with AI automatically when the part number is unclear</span>
        </label>
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            className="size-5 accent-accent"
            checked={autoConfirm}
            onChange={(e) => void setAutoConfirm(e.target.checked)}
          />
          <span>Auto confirm parts</span>
        </label>
        <p className="text-sm text-muted">
          Send each new label photo to your AI provider and look up the part number with distributors.
          Save the bag automatically only for an exact match and an AI count of 1–100 pieces.
          Other labels stay in Labels to confirm.
        </p>
        <Button variant="primary" onClick={saveAll}
          disabled={!loaded || Boolean(onConfigured && !values[KEYS.geminiApiKey]?.trim() && (!apiKey.trim() || !modelValue.trim()))}>
          Save AI settings
        </Button>
      </Card>
    </>
  )
}
