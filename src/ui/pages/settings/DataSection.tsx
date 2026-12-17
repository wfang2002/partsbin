import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { useState } from 'react'
import { useApp } from '../../../app/context'
import { groupOrders, planImport, readOrderBatch, saveOrders, type OrderBatch } from '../../../import/orders'
import { pickFile, pickFiles, saveFile } from '../../../platform/files'
import { exportZip, importZip } from '../../../sync/zip'
import {
  Banner,
  Button,
  Card,
  SectionTitle,
  Sheet,
  errorText,
  useToast,
} from '../../kit'

export function BackupSection() {
  const { store, sync } = useApp()
  const toast = useToast()
  const [busy, setBusy] = useState<'export' | 'import'>()
  const [note, setNote] = useState<{ tone: 'ok' | 'warn'; text: string }>()

  const exportBackup = async () => {
    setBusy('export')
    setNote(undefined)
    try {
      const { zip, blobs, blobsMissing } = await exportZip(store)
      const date = new Date().toISOString().slice(0, 10)
      const saved = await saveFile(`partsbin-backup-${date}.zip`, zip, 'application/zip')
      if (!saved) return
      setNote(
        blobsMissing > 0
          ? {
              tone: 'warn',
              text: `Backup saved with ${blobs} photos. ${blobsMissing} photos are not on this device yet and are not in the backup; sync first to include them.`,
            }
          : { tone: 'ok', text: `Backup saved, including ${blobs} photos.` },
      )
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  const importBackup = async () => {
    try {
      const file = await pickFile('.zip,application/zip')
      if (!file) return
      setBusy('import')
      setNote(undefined)
      const report = await importZip(store, new Uint8Array(await file.arrayBuffer()))
      setNote({
        tone: 'ok',
        text:
          report.rowsChanged > 0
            ? `Backup merged: ${report.rowsChanged} records added or updated.`
            : 'Everything in that backup is already here.',
      })
      sync.schedule(0)
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <>
      <SectionTitle>Backup file</SectionTitle>
      <Card className="space-y-3 p-4">
        <p className="text-sm text-muted">
          A backup is one zip file with every place, part and photo. Restoring merges it with what
          is here; newer edits win and nothing else is removed.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button icon="download" busy={busy === 'export'} onClick={exportBackup}>
            Save a backup
          </Button>
          <Button icon="upload" busy={busy === 'import'} onClick={importBackup}>
            Restore from a backup
          </Button>
        </div>
        {note ? <Banner tone={note.tone}>{note.text}</Banner> : null}
      </Card>
    </>
  )
}

export function OrderImportSection() {
  return (
    <>
      <SectionTitle>Order history</SectionTitle>
      <Card className="space-y-3 p-4">
        <p className="text-sm text-muted">
          Select one or more Digi-Key, Mouser or LCSC CSV files. Browse all purchases in Orders.
          Unmatched lines stay in pending intake until you confirm them.
        </p>
        <ImportOrdersButton />
      </Card>
    </>
  )
}

export function ImportOrdersButton() {
  const toast = useToast()
  const [data, setData] = useState<OrderBatch>()
  const [reading, setReading] = useState(false)
  const choose = async () => {
    try {
      const files = await pickFiles('.csv,text/csv,text/plain')
      if (!files.length) return
      setReading(true)
      setData(await readOrderBatch(files))
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setReading(false)
    }
  }

  return (
    <>
      <Button icon="upload" busy={reading} onClick={choose}>Import CSV files</Button>
      {data && createPortal(
        <OrderImportSheet {...data} onClose={() => setData(undefined)} />,
        document.body,
      )}
    </>
  )
}

function OrderImportSheet({ lines, sources, reports, onClose }: OrderBatch & { onClose: () => void }) {
  const navigate = useNavigate()
  const { store, inv } = useApp()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const entries = planImport(inv, lines)
  const groups = groupOrders(entries)
  const known = new Set(inv.orders.map((o) => o.id))
  const repeated = entries.filter((o) => known.has(o.id)).length
  const matched = entries.filter((o) => o.partId).length

  const run = async () => {
    setBusy(true)
    try {
      await saveOrders(store, entries, sources)
      toast(`Imported ${entries.length} order lines · ${entries.length - matched} pending`)
      onClose()
      navigate(groups.length === 1 ? `/orders/${entries[0].id}` : '/orders')
    } catch (e) {
      toast(errorText(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet title="Import orders" onClose={busy ? () => {} : onClose}>
      <div className="space-y-3">
        <ul className="max-h-48 space-y-2 overflow-y-auto text-sm">
          {reports.map(({ name, added, skipped, error }, index) => (
            <li key={index} className="break-words">
              <p className="font-medium">{name}</p>
              {error ? <p className="text-danger">Skipped · {error}</p> : (
                <p className="text-muted">
                  {added} {added === 1 ? 'line' : 'lines'}
                  {skipped > 0 && ` · ${skipped} already included from another file`}
                </p>
              )}
            </li>
          ))}
        </ul>
        {reports.some((r) => r.error) && (
          <Banner tone="warn">{entries.length ? 'Only valid files will be imported.' : 'No valid order files selected.'}</Banner>
        )}
        <p>{groups.length} {groups.length === 1 ? 'order' : 'orders'} · {matched} matched · {entries.length - matched} pending intake</p>
        {repeated > 0 && <p>{repeated} existing {repeated === 1 ? 'line' : 'lines'} will be refreshed without duplicating purchases.</p>}
        <Banner tone="info">Full CSV files will be saved with your library, including any personal details. Stock and locations will stay the same.</Banner>
        <div className="flex gap-2">
          <Button variant="primary" busy={busy} disabled={!entries.length} onClick={run}>
            Import {entries.length} order {entries.length === 1 ? 'line' : 'lines'}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
