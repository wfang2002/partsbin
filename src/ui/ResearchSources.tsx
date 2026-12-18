import { openExternal } from '../platform/open'
import { errorText, useToast } from './kit'

export function ResearchSources({ urls }: { urls?: string[] }) {
  const toast = useToast()
  if (!urls?.length) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="text-muted">Sources</span>
      {urls.map((url, index) => {
        let host: string
        try {
          const parsed = new URL(url)
          if (parsed.protocol !== 'https:') return null
          host = parsed.hostname
        } catch { return null }
        return (
          <button type="button" key={url} title={url}
            className="break-all text-accent underline"
            onClick={() => openExternal(url).catch((e) => toast(errorText(e), 'error'))}>
            {index + 1}. {host}
          </button>
        )
      })}
    </div>
  )
}
