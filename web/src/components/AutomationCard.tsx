import { useState } from 'react'
import { Bot, Loader2, RefreshCw } from 'lucide-react'
import type { ControlSnapshot } from '../types/control'
import type { Connection } from '../services/control'
import { automationApi, errorMessage, isEndpointMissing } from '../services/api'
import { deriveAutomation, fileName } from '../types/automation'
import { toast } from './Toast'

export function AutomationCard({
  data,
  live,
  connection,
  onRefresh,
}: {
  data?: ControlSnapshot
  live?: boolean
  connection?: Connection | null
  onRefresh?: () => void
}) {
  const a = deriveAutomation(data)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  if (!a.hasAutomation || !a.automation) return null

  const autoManaged = a.autoWorker || a.localWorker.enabled || a.autoRedis || a.redisManaged
  const bothAuto = (a.autoWorker || a.localWorker.enabled) && (a.autoRedis || a.redisManaged)

  async function enableWorker() {
    if (!connection || busy) return
    setBusy(true); setNote('')
    try {
      await automationApi.setAutoWorker(connection, true)
      setNote('Auto-worker enabled. The controller will start a local worker automatically.')
      toast.success('Auto-worker enabled')
      onRefresh?.()
    } catch (e) {
      if (isEndpointMissing(e)) {
        setNote('This controller does not expose an auto-worker switch. Restart it with AUTO_WORKER=1 or add a worker manually.')
      } else {
        const message = errorMessage(e)
        setNote(`Could not enable auto-worker: ${message}`)
        toast.error(`Could not enable auto-worker: ${message}`)
      }
    } finally {
      setBusy(false)
    }
  }

  const redisValue = a.redisReady ? 'Ready' : a.redisStarting ? 'Starting…' : 'Unavailable'
  const workerValue = a.localWorker.running
    ? `Running · pid ${a.localWorker.pid ?? '—'}`
    : (a.autoWorker || a.localWorker.enabled) ? 'Starting…' : 'Not running'
  const importInfo = a.proxyImport

  return (
    <section className="panel automation-card" data-testid="automation-card" aria-labelledby="automation-heading">
      <div className="panel-header">
        <h2 id="automation-heading">Automation</h2>
        <span className="muted-label flex-gap">
          <Bot size={13} />
          {live ? 'Live' : 'Polling'}
        </span>
      </div>
      <div className="panel-body automation-body">
        <div className="automation-banner">
          {bothAuto ? (
            <div className="alert alert-ok automation-note" role="status">
              No manual commands needed — the controller manages Redis and the worker automatically.
            </div>
          ) : (
            <div className="alert alert-warn automation-note" role="status">
              <span>
                {autoManaged
                  ? 'Some automation is off — the controller only manages what is enabled.'
                  : 'Automation is off. Start Redis and a worker manually, or enable auto-worker.'}
              </span>
              {!a.autoWorker && !a.localWorker.enabled && connection && (
                <button type="button" className="btn-primary btn-sm" onClick={() => void enableWorker()} disabled={busy}>
                  {busy ? <Loader2 size={13} className="spin" /> : null}
                  {busy ? 'Enabling…' : 'Enable auto-worker'}
                </button>
              )}
            </div>
          )}
          {note && <div className="automation-inline-note" role="status">{note}</div>}
        </div>

        <div className="automation-row" data-row="redis">
          <div className="automation-row-head">
            <span className="health-label">Redis</span>
            <span className={`badge ${a.redisReady ? 'ready' : a.redisStarting ? 'degraded' : 'unavailable'}`}>
              <i />{redisValue}
            </span>
          </div>
          <div className="automation-row-detail">
            Auto-start: {a.autoRedis ? 'on' : 'off'} · Managed by controller: {a.redisManaged ? 'yes' : 'no'}
          </div>
        </div>

        <div className="automation-row" data-row="worker">
          <div className="automation-row-head">
            <span className="health-label">Local worker</span>
            <span className={`badge ${a.localWorker.running ? 'healthy' : (a.autoWorker || a.localWorker.enabled) ? 'degraded' : 'offline'}`}>
              <i />{workerValue}
            </span>
          </div>
          <div className="automation-row-detail">
            Auto-worker: {a.autoWorker ? 'on' : 'off'}
            {a.localWorker.capacity != null ? ` · Capacity: ${a.localWorker.capacity}` : ''}
            {` · Restarts: ${a.localWorker.restarts}`}
            {a.localWorker.lastExitCode != null ? ` · Last exit: ${a.localWorker.lastExitCode}` : ''}
          </div>
        </div>

        <div className="automation-row" data-row="proxy-import">
          <div className="automation-row-head">
            <span className="health-label">Proxy import</span>
            <span className={`badge ${importInfo?.enabled ? 'active' : 'offline'}`}>
              <i />{importInfo?.enabled ? 'Auto' : 'Off'}
            </span>
          </div>
          <div className="automation-row-detail">
            {importInfo?.file ? (
              <span title={importInfo.file}>File: <code>{fileName(importInfo.file)}</code> · </span>
            ) : 'File: — · '}
            Imported: {importInfo?.imported ?? 0} · Skipped: {importInfo?.skipped ?? 0} · Total: {importInfo?.total ?? 0}
            {importInfo?.at ? ` · ${new Date(importInfo.at).toLocaleTimeString()}` : ''}
          </div>
        </div>

        {a.automation.browserOpen !== undefined && (
          <div className="automation-row" data-row="browser">
            <div className="automation-row-head">
              <span className="health-label">Open browser at launch</span>
              <span className={`badge ${a.automation.browserOpen ? 'active' : 'offline'}`}>
                <i />{a.automation.browserOpen ? 'On' : 'Off'}
              </span>
            </div>
          </div>
        )}

        {onRefresh && (
          <div className="automation-footer">
            <button type="button" className="btn-default btn-sm" onClick={onRefresh}>
              <RefreshCw size={13} /> Refresh status
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
