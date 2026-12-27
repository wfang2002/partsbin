import { useLabelProgress } from '../app/labelJobs'

export function LabelProgress() {
  const { done, total } = useLabelProgress()
  if (!total) return null
  return (
    <div role="status" className="space-y-1 text-sm font-medium">
      <div>{done === total ? `Processed ${total} of ${total}` : `Processing ${done + 1} of ${total}`}</div>
      <progress aria-label="Labels processed" className="block h-2 w-full accent-accent" value={done} max={total} />
    </div>
  )
}
