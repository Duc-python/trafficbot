import { useCallback, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { ControlSnapshot, PublicProxyDto } from '../types/control'
import { AlertTriangle, CheckCircle2, Circle, Download, Loader2, Play, RefreshCw } from 'lucide-react'
import { campaignApi, proxyApi, automationApi, errorMessage, isEndpointMissing, type ProxyImportResult } from '../services/api'
import type { Connection } from '../services/control'
import { deriveAutomation, fileName } from '../types/automation'
import { toast } from './Toast'
import { BulkImportModal } from '../pages/Proxies'
import { ProgressBar } from './ProgressBar'

interface OnboardingProps {
  data?: ControlSnapshot
  connection?: Connection | null
  proxies?: PublicProxyDto[]
  campaignsCount?: number
  loading?: { proxies?: boolean; campaigns?: boolean }
  onRefresh?: () => void
  onNavigate?: (page: string) => void
  onProxiesChanged?: () => void
}

type StepState = 'done' | 'pending' | 'error' | 'idle'

function StepIcon({ state }: { state: StepState }) {
  if (state === 'done') return <CheckCircle2 size={18} className="task-icon done" />
  if (state === 'pending') return <Loader2 size={18} className="task-icon spin" />
  if (state === 'error') return <AlertTriangle size={18} className="task-icon warn" />
  return <Circle size={18} className="task-icon" />
}

function Step({
  step, title, state, status, children, action,
}: {
  step: string
  title: string
  state: StepState
  status?: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className={`onboarding-task setup-step ${state === 'done' ? 'done' : ''} setup-step-${state}`} data-step={step} data-state={state}>
      <StepIcon state={state} />
      <div className="onboarding-step-body">
        <div className="onboarding-step-heading">
          <strong>{title}</strong>
          {status && <span className={`setup-status setup-status-${state}`}>{status}</span>}
        </div>
        {children && <div className="onboarding-step-detail">{children}</div>}
        {action && <div className="onboarding-step-action">{action}</div>}
      </div>
    </div>
  )
}

export function Onboarding({
  data, connection, proxies, campaignsCount, loading, onRefresh, onNavigate, onProxiesChanged,
}: OnboardingProps) {
  const [dismissed, setDismissed] = useState(
    () => {
      try { return localStorage.getItem('trafficbot_onboarded') === '1' } catch { return false }
    }
  )
  const [localProxies, setLocalProxies] = useState<PublicProxyDto[] | null>(null)
  const [localCampaigns, setLocalCampaigns] = useState<number | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [importBusy, setImportBusy] = useState(false)
  const [importResult, setImportResult] = useState<ProxyImportResult | null>(null)
  const [importError, setImportError] = useState('')
  const [showBulkImport, setShowBulkImport] = useState(false)
  const [bulkNote, setBulkNote] = useState('')
  const [enablingWorker, setEnablingWorker] = useState(false)
  const [workerNote, setWorkerNote] = useState('')

  const selfFetchProxies = proxies === undefined && !!connection
  const selfFetchCampaigns = campaignsCount === undefined && !!connection

  useEffect(() => {
    if (!selfFetchProxies || !connection) return
    let disposed = false
    proxyApi.list(connection)
      .then(list => { if (!disposed) setLocalProxies(Array.isArray(list) ? list : []) })
      .catch(() => { if (!disposed) setLocalProxies([]) })
    return () => { disposed = true }
  }, [selfFetchProxies, connection, refreshTick])

  useEffect(() => {
    if (!selfFetchCampaigns || !connection) return
    let disposed = false
    const load = () => campaignApi.list(connection)
      .then(list => { if (!disposed) setLocalCampaigns(Array.isArray(list) ? list.length : 0) })
      .catch(() => { if (!disposed) setLocalCampaigns(0) })
    void load()
    const timer = setInterval(load, 10000)
    return () => { disposed = true; clearInterval(timer) }
  }, [selfFetchCampaigns, connection, refreshTick])

  const dismiss = useCallback(() => {
    try { localStorage.setItem('trafficbot_onboarded', '1') } catch { /* storage unavailable */ }
    setDismissed(true)
  }, [])

  if (dismissed) return null

  const a = deriveAutomation(data)
  const sys = data?.system
  const proxiesList = proxies ?? localProxies
  const proxyCount = proxiesList?.length ?? null
  const loadingProxies = loading?.proxies ?? (selfFetchProxies && proxiesList === null)
  const campaignTotal = campaignsCount ?? localCampaigns
  const loadingCampaigns = loading?.campaigns ?? (selfFetchCampaigns && campaignTotal === null)

  // 1. Control server — visible dashboard implies the controller is reachable
  const serverDone = !!data && sys?.status !== 'stopping'
  const serverState: StepState = serverDone ? 'done' : data ? 'error' : 'pending'

  // 2. Redis
  const redisDone = sys?.redis === 'ready'
  const redisState: StepState = redisDone ? 'done' : !data ? 'pending' : a.redisStarting ? 'pending' : 'error'

  // 3. Worker
  const workerDone = a.workerOnline
  const autoManaged = a.autoWorker || a.localWorker.enabled
  const workerState: StepState = workerDone ? 'done' : !data ? 'pending' : autoManaged ? 'pending' : 'error'

  // 4. Proxies
  const proxyDone = (proxyCount ?? 0) > 0
  const proxyState: StepState = proxyDone ? 'done' : loadingProxies ? 'pending' : 'idle'

  // 5. First campaign
  const campaignDone = (campaignTotal ?? 0) > 0
  const campaignState: StepState = campaignDone ? 'done' : loadingCampaigns ? 'pending' : 'idle'

  const stepStates = [serverState, redisState, workerState, proxyState, campaignState]
  const doneCount = stepStates.filter(s => s === 'done').length
  const allDone = doneCount === stepStates.length

  async function handleImportLocal() {
    if (!connection || importBusy) return
    setImportBusy(true); setImportError('')
    try {
      const result = await proxyApi.importLocal(connection)
      setImportResult(result)
      toast.success(`Imported ${result.imported} proxies${result.skipped ? ` (${result.skipped} skipped)` : ''}`)
      setRefreshTick(t => t + 1)
      onProxiesChanged?.()
      onRefresh?.()
    } catch (e) {
      if (isEndpointMissing(e)) {
        const message = errorMessage(e)
        setBulkNote(e instanceof Error && 'serverMessage' in e && (e as { serverMessage?: string }).serverMessage
          ? `Automatic proxy.txt import could not run: ${message}. You can paste your proxy list here to import manually.`
          : 'This controller does not support automatic proxy.txt import yet. Paste your proxy list below to import manually.')
        setShowBulkImport(true)
      } else {
        const message = errorMessage(e)
        setImportError(`proxy.txt import failed: ${message}`)
        toast.error(`proxy.txt import failed: ${message}`)
      }
    } finally {
      setImportBusy(false)
    }
  }

  async function handleEnableAutoWorker() {
    if (!connection || enablingWorker) return
    setEnablingWorker(true); setWorkerNote('')
    try {
      await automationApi.setAutoWorker(connection, true)
      setWorkerNote('Auto-worker enabled. Waiting for the controller to start the local worker…')
      toast.success('Auto-worker enabled — the controller will start a worker automatically')
      onRefresh?.()
    } catch (e) {
      if (isEndpointMissing(e)) {
        setWorkerNote('This controller does not expose an auto-worker switch yet. Restart it with AUTO_WORKER=1, or add a worker manually from the Workers page.')
      } else {
        const message = errorMessage(e)
        setWorkerNote(`Could not enable auto-worker: ${message}`)
        toast.error(`Could not enable auto-worker: ${message}`)
      }
    } finally {
      setEnablingWorker(false)
    }
  }

  function focusQuickStart() {
    const input = document.getElementById('quick-start-url') as HTMLInputElement | null
    if (input) {
      input.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
      input.focus()
    }
  }

  const importInfo = a.proxyImport

  return (
    <div className="onboarding-panel" data-testid="onboarding">
      <div className="onboarding-header setup-header">
        <div>
          <h2>{allDone ? 'Setup complete' : 'Welcome to Trafficbot'}</h2>
          <p>
            {allDone
              ? 'Everything is connected and ready. Quick Start below launches a campaign in one click.'
              : 'The controller sets up Redis, the local worker and proxies automatically. Live status updates below.'}
          </p>
        </div>
        <div className="setup-progress">
          <span className="muted-label">{doneCount} of {stepStates.length} ready</span>
          <ProgressBar value={doneCount} max={stepStates.length} />
        </div>
      </div>

      <div className="onboarding-tasks setup-steps">
        <Step
          step="controller"
          title="Control Server"
          state={serverState}
          status={serverDone ? 'Running' : sys?.status === 'stopping' ? 'Stopping' : 'Connecting…'}
        >
          {data
            ? sys?.status === 'stopping'
              ? 'The controller is shutting down; live updates will resume after it restarts.'
              : `Connected · API v${sys?.apiVersion} · ${sys?.platform}`
            : 'Waiting for the first snapshot from the local controller…'}
        </Step>

        <Step
          step="redis"
          title="Redis"
          state={redisState}
          status={redisDone ? 'Connected' : !data ? 'Checking…' : a.redisStarting ? 'Starting…' : 'Unavailable'}
        >
          {redisDone && (
            <span>
              Connected
              {(a.redisManaged || a.autoRedis) ? ' · managed automatically by the controller' : ''}
            </span>
          )}
          {!data && 'Waiting for controller status…'}
          {data && !redisDone && a.redisStarting && (
            <span>Controller is starting Redis automatically. This step turns green as soon as Redis is ready — no terminal command needed.</span>
          )}
          {data && !redisDone && !a.redisStarting && (
            <span>Redis is offline and auto-start is not enabled. Retry once Redis is up, or restart the controller with AUTO_START_REDIS=1.</span>
          )}
          {data && !redisDone && !a.redisStarting && (
            <button type="button" className="btn-default btn-sm" onClick={() => onRefresh?.()} disabled={!onRefresh}>
              <RefreshCw size={13} /> Retry
            </button>
          )}
        </Step>

        <Step
          step="worker"
          title="Worker"
          state={workerState}
          status={workerDone ? 'Online' : !data ? 'Checking…' : autoManaged ? 'Auto-managed' : 'Not connected'}
        >
          {workerDone && a.localWorker.running && (
            <span>
              Controller is managing the local worker automatically (pid {a.localWorker.pid ?? '—'}, capacity {a.localWorker.capacity ?? '—'})
              {a.localWorker.restarts > 0 ? ` · ${a.localWorker.restarts} restart(s)` : ''}.
            </span>
          )}
          {workerDone && !a.localWorker.running && (
            <span>{a.workersOnline} worker{a.workersOnline === 1 ? '' : 's'} online.</span>
          )}
          {!data && 'Waiting for controller status…'}
          {data && !workerDone && autoManaged && (
            <span>
              {a.localWorker.running
                ? `Controller is managing the local worker automatically (pid ${a.localWorker.pid ?? '—'}, capacity ${a.localWorker.capacity ?? '—'}). Waiting for it to register…`
                : 'Auto-worker is enabled. The controller will start the local worker automatically; no command needed.'}
              {!a.localWorker.running && a.localWorker.restarts > 0 && (
                <> Restarts: {a.localWorker.restarts}{a.localWorker.lastExitCode != null ? ` · last exit code ${a.localWorker.lastExitCode}` : ''}. Retrying automatically.</>
              )}
              {a.localWorker.restarts === 0 && a.localWorker.lastExitCode != null && (
                <> Last exit code: {a.localWorker.lastExitCode}.</>
              )}
            </span>
          )}
          {data && !workerDone && !autoManaged && (
            <span>No worker is online and auto-worker is off. Enable auto-worker so the controller can start and supervise a local worker, or add a worker manually.</span>
          )}
          {workerNote && <span className="setup-inline-note" role="status">{workerNote}</span>}
          {data && !workerDone && !autoManaged && (
            <div className="onboarding-actions">
              <button type="button" className="btn-primary btn-sm" onClick={() => void handleEnableAutoWorker()} disabled={!connection || enablingWorker}>
                {enablingWorker ? <Loader2 size={13} className="spin" /> : null}
                {enablingWorker ? 'Enabling…' : 'Enable auto-worker'}
              </button>
              {onNavigate && (
                <button type="button" className="btn-default btn-sm" onClick={() => onNavigate('Workers')}>
                  Add worker manually
                </button>
              )}
            </div>
          )}
        </Step>

        <Step
          step="proxies"
          title="Proxies"
          state={proxyState}
          status={proxyDone ? `${proxyCount} configured` : loadingProxies ? 'Checking…' : 'Optional'}
        >
          {proxyDone && (
            <span>
              {proxyCount} proxy source{proxyCount === 1 ? '' : 's'} configured
              {importInfo?.imported
                ? ` · auto-imported from ${fileName(importInfo.file)} (${importInfo.imported} imported${importInfo.skipped ? `, ${importInfo.skipped} skipped` : ''})`
                : ''}.
            </span>
          )}
          {!proxyDone && loadingProxies && 'Checking proxy inventory…'}
          {!proxyDone && !loadingProxies && (
            <span>
              No proxies configured yet. Import them from your Desktop <code>proxy.txt</code> in one click, or keep Direct connections (no proxy).
              {importInfo?.enabled && importInfo.file ? ` Auto-import watches ${importInfo.file}.` : ''}
            </span>
          )}
          {importResult && (
            <span className="setup-inline-note success" role="status">
              Imported {importResult.imported} proxies{importResult.skipped ? `, ${importResult.skipped} skipped` : ''} from {fileName(importResult.source) || 'proxy.txt'}.
            </span>
          )}
          {importError && <span className="setup-inline-note error" role="alert">{importError}</span>}
          <div className="onboarding-actions">
            <button type="button" className="btn-default btn-sm" onClick={() => void handleImportLocal()} disabled={!connection || importBusy}>
              {importBusy ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
              {importBusy ? 'Importing…' : 'Import proxy.txt'}
            </button>
            {onNavigate && !proxyDone && (
              <button type="button" className="btn-default btn-sm" onClick={() => onNavigate('Proxies')}>
                Open Proxies
              </button>
            )}
          </div>
        </Step>

        <Step
          step="campaign"
          title="First campaign"
          state={campaignState}
          status={campaignDone ? `${campaignTotal} configured` : loadingCampaigns ? 'Checking…' : 'Not created'}
        >
          {campaignDone && <span>{campaignTotal} campaign{campaignTotal === 1 ? '' : 's'} configured.</span>}
          {!campaignDone && loadingCampaigns && 'Checking campaigns…'}
          {!campaignDone && !loadingCampaigns && (
            <span>
              {redisDone && workerDone
                ? 'Ready to go — use Quick Start below to create and start your first campaign in one click.'
                : 'Quick Start unlocks automatically once Redis and a worker are online, then creates and starts your first campaign.'}
            </span>
          )}
          <div className="onboarding-actions">
            {!campaignDone && (
              <button type="button" className="btn-primary btn-sm" onClick={focusQuickStart}>
                <Play size={13} /> Use Quick Start
              </button>
            )}
            {onNavigate && (
              <button type="button" className="btn-default btn-sm" onClick={() => onNavigate('Campaigns')}>
                Open Campaigns
              </button>
            )}
          </div>
        </Step>
      </div>

      <div className="onboarding-footer">
        <span className="muted-label">{doneCount} of {stepStates.length} complete</span>
        <button type="button" className="btn-secondary" onClick={dismiss}>Skip for now</button>
      </div>

      {showBulkImport && (
        <BulkImportModal
          connection={connection ?? null}
          note={bulkNote}
          onClose={() => {
            setShowBulkImport(false)
            setRefreshTick(t => t + 1)
            onProxiesChanged?.()
          }}
        />
      )}
    </div>
  )
}
