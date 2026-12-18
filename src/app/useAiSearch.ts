import { useEffect, useState } from 'react'
import type { Providers } from '../ai/hybrid'
import { useApp } from './context'
import { loadAi, loadGemini } from './services'

export function useAiSearch() {
  const { store } = useApp()
  const [revision, setRevision] = useState(0)
  const [client, setClient] = useState<Providers | null | 'unavailable'>()

  useEffect(() => {
    let active = true
    void Promise.all([loadGemini(), loadAi(store)]).then(
      ([gemini, openai]) => {
        if (active) setClient(gemini || openai ? { gemini: gemini ?? undefined, openai: openai ?? undefined } : null)
      },
      () => { if (active) setClient('unavailable') },
    )
    return () => { active = false }
  }, [store, revision])

  return { client, reload: () => setRevision((n) => n + 1) }
}
