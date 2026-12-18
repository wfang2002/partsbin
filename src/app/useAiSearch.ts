import { useEffect, useState } from 'react'
import type { AiClient } from '../ai/client'
import { useApp } from './context'
import { loadAi } from './services'

export function useAiSearch() {
  const { store } = useApp()
  const [revision, setRevision] = useState(0)
  const [client, setClient] = useState<AiClient | null | 'unavailable'>()

  useEffect(() => {
    let active = true
    void loadAi(store).then(
      (value) => { if (active) setClient(value) },
      () => { if (active) setClient('unavailable') },
    )
    return () => { active = false }
  }, [store, revision])

  return { client, reload: () => setRevision((n) => n + 1) }
}
