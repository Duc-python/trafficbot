import { useEffect, useState } from 'react'
import { CheckCircle2, Loader2, Play, Zap } from 'lucide-react'
import type { CampaignJobOptions, CampaignView, ControlSnapshot, PublicProxyDto } from '../types/control'
import type { Connection } from '../services/control'
import { campaignApi, errorMessage, proxyApi } from '../services/api'
import { deriveAutomation } from '../types/automation'
import { toast } from './Toast'

export const QUICK_START_STORAGE_KEY = 'trafficbot_quick_start_v1'

interface StoredQuickStart {
  url?: string
  concurrency?: number
  totalSessions?: number
}

function loadStored(): StoredQuickStart {
  try {
    const raw = localStorage.getItem(QUICK_START_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as StoredQuickStart
    if (!parsed || typeof parsed !== 'object') return {}
    return {
      url: typeof parsed.url === 'string' ? parsed.url : '',
      concurrency: typeof parsed.concurrency === 'number' && Number.isFinite(parsed.concurrency) ? parsed.concurrency : undefined,
      totalSessions: typeof parsed.totalSessions === 'number' && Number.isFinite(parsed.totalSessions) ? parsed.totalSessions : undefined,
    }
  } catch {
    return {}
  }
}

export interface QuickStartProps {
  data?: ControlSnapshot
  connection?: Connection | null
  proxies?: PublicProxyDto[]
  proxiesLoading?: boolean
  onRefresh?: () => void
  onNavigate?: (page: string) => void
}

function proxyLabel(p: PublicProxyDto): string {
  return p.name || p.provider || `${p.host}:${p.port}`
}

export function QuickStart({
  data, connection, proxies, proxiesLoading, onRefresh, onNavigate,
}: QuickStartProps) {
  const [stored] = useState(loadStored)
  const [url, setUrl] = useState(stored.url ?? '')
  const [concurrency, setConcurrency] = useState(String(stored.concurrency ?? 2))
  const [totalSessions, setTotalSessions] = useState(String(stored.totalSessions ?? 5))
  const [name, setName] = useState('')
  const [proxyChoice, setProxyChoice] = useState<'pool' | 'direct' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<CampaignView | null>(null)

  const [localProxies, setLocalProxies] = useState<PublicProxyDto[] | null>(null)
  const controlledProxies = proxies !== undefined
  useEffect(() => {
    if (controlledProxies || !connection) return
    let disposed = false
    proxyApi.list(connection)
      .then(list => { if (!disposed) setLocalProxies(Array.isArray(list) ? list : []) })
      .catch(() => { if (!disposed) setLocalProxies([]) })
    return () => { disposed = true }
  }, [controlledProxies, connection])

  useEffect(() => {
    try {
      localStorage.setItem(QUICK_START_STORAGE_KEY, JSON.stringify({
        url,
        concurrency: Number(concurrency) || 2,
        totalSessions: Number(totalSessions) || 5,
      }))
    } catch { /* storage unavailable */ }
  }, [url, concurrency, totalSessions])

  const proxyList = proxies ?? localProxies ?? []
  const loadingProxyList = proxiesLoading ?? (!controlledProxies && !!connection && localProxies === null)
  const eligible = proxyList.filter(p => p.enabled && p.status !== 'unavailable')
  const effectiveProxy: 'pool' | 'direct' = proxyChoice === 'direct' ? 'direct' : eligible.length > 0 ? 'pool' : 'direct'

  const a = deriveAutomation(data)
  const waiting: string[] = []
  if (!connection) waiting.push('Not connected to the controller')
  if (!data) waiting.push('Waiting for the controller snapshot…')
  else {
    if (data.system.status === 'stopping') waiting.push('Controller is shutting down…')
    if (data.system.redis !== 'ready') {
      waiting.push(a.redisStarting ? 'Waiting for Redis to start automatically…' : 'Waiting for Redis to come online…')
    }
    if (!a.workerOnline) {
      waiting.push(a.autoWorker || a.localWorker.enabled
        ? 'Waiting for the worker to start automatically…'
        : 'Waiting for a worker to come online…')
    }
  }
  if (loadingProxyList) waiting.push('Loading proxy inventory…')
  const ready = waiting.length === 0

  async function handleRun() {
    if (busy || !connection) return
    setError(''); setResult(null)
    const target = url.trim()
    if (!target) { setError('Enter a target URL starting with http:// or https://.'); return }
    let parsed: URL
    try { parsed = new URL(target) } catch { setError('Enter a valid URL, for example https://example.com/landing.'); return }
    if (!['http:', 'https:'].includes(parsed.protocol)) { setError('Only http:// and https:// URLs are supported.'); return }
    if (parsed.username || parsed.password) { setError('Remove the username or password from the URL; use the proxy settings instead.'); return }

    const concurrencyNum = Number(concurrency)
    if (!Number.isInteger(concurrencyNum) || concurrencyNum < 1 || concurrencyNum > 100) {
      setError('Concurrency must be a whole number between 1 and 100.'); return
    }
    const sessionsNum = Number(totalSessions)
    if (!Number.isInteger(sessionsNum) || sessionsNum < 1 || sessionsNum > 10000) {
      setError('Total sessions must be a whole number between 1 and 10000.'); return
    }
    if (effectiveProxy === 'pool' && eligible.length === 0) {
      setError('No enabled proxy is available for the pool. Choose Direct or import proxies first.'); return
    }

    setBusy(true)
    const payload: CampaignJobOptions = {
      name: name.trim() || `Quick start · ${parsed.hostname}`,
      url: target,
      targets: [target],
      concurrency: concurrencyNum,
      totalSessions: sessionsNum,
      durationMinutes: 3,
      intensity: 'medium',
      behaviorModel: 'generic',
      persistent: false,
      proxyMode: effectiveProxy,
      ...(effectiveProxy === 'pool' ? { proxySelection: 'all-enabled' as const } : {}),
      schedule: { mode: 'immediate' },
    }
    try {
      const created = await campaignApi.create(connection, payload)
      let started: CampaignView
      try {
        started = await campaignApi.setStatus(connection, created.id, 'active')
      } catch (startError) {
        const message = errorMessage(startError)
        const detail = `Campaign "${created.name}" was saved as a draft, but could not start: ${message}`
        setResult(created)
        setError(detail)
        toast.error(detail)
        window.dispatchEvent(new Event('trafficbot:campaigns-updated'))
        onRefresh?.()
        return
      }
      setResult(started)
      toast.success(`Campaign "${started.name}" is running`)
      window.dispatchEvent(new Event('trafficbot:campaigns-updated'))
      onRefresh?.()
      onNavigate?.('Campaigns')
    } catch (e) {
      const message = `Could not create campaign: ${errorMessage(e)}`
      setError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel quick-start-panel" aria-labelledby="quick-start-heading">
      <div className="panel-header">
        <h2 id="quick-start-heading">Quick Start</h2>
        <span className="muted-label flex-gap"><Zap size={13} /> One-click campaign</span>
      </div>
      <div className="panel-body quick-start-body">
        <p className="quick-start-lead">
          Enter a target URL and launch traffic right away. The campaign is created and started for you.
        </p>

        {!ready && (
          <div className="quick-start-status" id="quick-start-waiting" role="status">
            <Loader2 size={14} className="spin" />
            <div>
              {waiting.map(reason => <div key={reason}>{reason}</div>)}
            </div>
          </div>
        )}
        {ready && (
          <div className="quick-start-status ready" role="status">
            <CheckCircle2 size={14} />
            <span>Ready — one click creates the campaign and starts it immediately.</span>
          </div>
        )}

        {error && <div role="alert" className="alert alert-error quick-start-error">{error}</div>}
        {result && !error && (
          <div className="alert alert-ok" role="status">
            Campaign &ldquo;{result.name}&rdquo; is {result.status === 'active' ? 'running' : result.status}.
          </div>
        )}

        <form
          className="quick-start-form"
          noValidate
          onSubmit={e => { e.preventDefault(); void handleRun() }}
        >
          <div className="form-field full">
            <label htmlFor="quick-start-url">Target URL</label>
            <input
              id="quick-start-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://example.com/landing"
              value={url}
              onChange={e => { setUrl(e.target.value); setError('') }}
            />
          </div>

          <div className="quick-start-grid">
            <div className="form-field">
              <label htmlFor="quick-start-concurrency">Concurrency</label>
              <input
                id="quick-start-concurrency"
                type="number"
                min={1}
                max={100}
                value={concurrency}
                onChange={e => { setConcurrency(e.target.value); setError('') }}
              />
            </div>
            <div className="form-field">
              <label htmlFor="quick-start-total">Total sessions</label>
              <input
                id="quick-start-total"
                type="number"
                min={1}
                max={10000}
                value={totalSessions}
                onChange={e => { setTotalSessions(e.target.value); setError('') }}
              />
            </div>
            <div className="form-field">
              <label htmlFor="quick-start-proxy">Proxy</label>
              <select
                id="quick-start-proxy"
                value={effectiveProxy}
                onChange={e => setProxyChoice(e.target.value as 'pool' | 'direct')}
                disabled={loadingProxyList}
              >
                {eligible.length > 0 && (
                  <option value="pool">Proxy pool · {eligible.length} enabled</option>
                )}
                <option value="direct">
                  {eligible.length > 0 ? 'Direct connection' : 'Direct (no enabled proxies configured)'}
                </option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="quick-start-name">Campaign name (optional)</label>
              <input
                id="quick-start-name"
                type="text"
                placeholder="Quick start"
                value={name}
                onChange={e => setName(e.target.value)}
              />
            </div>
          </div>

          <div className="quick-start-proxy-note muted-label">
            {loadingProxyList && 'Loading proxy inventory…'}
            {!loadingProxyList && eligible.length > 0 && effectiveProxy === 'pool' && (
              <>Uses all {eligible.length} enabled proxy source{eligible.length === 1 ? '' : 's'}: {eligible.slice(0, 3).map(proxyLabel).join(', ')}{eligible.length > 3 ? ` +${eligible.length - 3} more` : ''}.</>
            )}
            {!loadingProxyList && (effectiveProxy === 'direct' || eligible.length === 0) && (
              <>Direct connection — no proxy will be used.{eligible.length === 0 ? ' Import proxies from Proxies or proxy.txt to route through a pool.' : ''}</>
            )}
          </div>

          <div className="quick-start-actions">
            {onNavigate && (
              <button type="button" className="btn-default" onClick={() => onNavigate('Proxies')} disabled={busy}>
                Manage proxies
              </button>
            )}
            <button
              type="submit"
              className="btn-primary"
              disabled={!ready || busy}
              aria-describedby={!ready ? 'quick-start-waiting' : undefined}
            >
              {busy ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
              {busy ? 'Creating & starting…' : 'Create & run campaign'}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}
