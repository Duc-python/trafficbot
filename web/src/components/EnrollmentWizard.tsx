import { useEffect, useRef, useState } from 'react'
import { Server, Copy, CheckCircle, Loader2, Check } from 'lucide-react'
import { PlatformIcon, platformLabel } from './PlatformIcon'
import type { Platform } from '../types/control'
import { workerApi, errorMessage } from '../services/api'
import { snapshot, type Connection } from '../services/control'
import { toast } from './Toast'

export function EnrollmentWizard({ connection, onClose, onTokenCreated }: { connection: Connection | null, onClose: () => void, onTokenCreated: (token: string) => void }) {
  const [platform, setPlatform] = useState<Platform>('linux')
  const [arch, setArch] = useState<'x64' | 'arm64'>('x64')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [enrollment, setEnrollment] = useState<{ token: string, expiresAt: string } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [workerOnline, setWorkerOnline] = useState(false)
  const baselineIds = useRef<Set<string>>(new Set())

  const serverUrl = connection?.baseUrl || window.location.origin
  const binary = `trafficbot-worker-${platform}-${arch}${platform === 'windows' ? '.exe' : ''}`
  const enrollCommand = `${platform === 'windows' ? '.\\' : './'}${binary} enroll --token ${enrollment?.token ?? '<token>'} --server ${serverUrl}`
  const runCommand = platform === 'windows'
    ? `$env:BOT_ROLE='worker'; .\\${binary} --role worker`
    : `BOT_ROLE=worker ./${binary} --role worker`

  useEffect(() => {
    if (!enrollment || !connection) return
    let disposed = false
    const check = async () => {
      try {
        const snap = await snapshot(connection)
        if (disposed) return
        const ready = snap.workers.some(w => w.status !== 'disabled' && w.status !== 'draining' && !baselineIds.current.has(w.id))
        if (ready) setWorkerOnline(true)
      } catch { /* keep polling */ }
    }
    void check()
    const timer = setInterval(() => { if (!workerOnline) void check() }, 2500)
    return () => { disposed = true; clearInterval(timer) }
  }, [enrollment, connection, workerOnline])

  const generate = async () => {
    if (!connection || loading) return
    setLoading(true); setError('')
    try {
      const before = await snapshot(connection).catch(() => null)
      baselineIds.current = new Set(before?.workers.map(w => w.id) ?? [])
      const res = await workerApi.enrollment(connection)
      setEnrollment(res)
      onTokenCreated(res.token)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      toast.success('Command copied to clipboard')
      setTimeout(() => setCopied(current => current === key ? null : current), 2000)
    } catch {
      toast.error('Clipboard unavailable — select and copy the command manually')
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
        <h2>Add Worker</h2>
        {error && <div role="alert" className="alert alert-error" style={{ marginTop: 12 }}>{error}</div>}

        {!enrollment ? (
          <div className="form-stack" style={{ marginTop: 24 }}>
            <div className="form-group">
              <label>Platform</label>
              <div style={{ display: 'flex', gap: 8 }}>
                {['linux', 'windows', 'macos'].map((p) => (
                  <button key={p} type="button" className={`chip ${platform === p ? 'active' : ''}`} onClick={() => { setPlatform(p as Platform); if (p === 'windows') setArch('x64') }}>
                    <PlatformIcon platform={p as Platform} size={14} />
                    {platformLabel(p as Platform)}
                  </button>
                ))}
              </div>
            </div>

            <div className="form-group">
              <label>Architecture</label>
              <div style={{ display: 'flex', gap: 8 }}>
                {['x64', 'arm64'].map((a) => (
                  <button key={a} type="button" className={`chip ${arch === a ? 'active' : ''}`} disabled={platform === 'windows' && a === 'arm64'} onClick={() => setArch(a as 'x64' | 'arm64')}>
                    {a}
                  </button>
                ))}
              </div>
            </div>

            <div className="form-group">
              <label>Connection</label>
              <div className="muted-box">
                <Server size={14} />
                <span>Control Server: {serverUrl}</span>
                <p>Run enrollment on this computer. For a remote worker, first forward ports 4782 and your Redis port over an authenticated SSH tunnel to the controller. Loopback addresses on a remote worker otherwise refer to that worker itself.</p>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginTop: 16 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary" onClick={() => void generate()} disabled={loading || !connection}>
                {loading && <Loader2 className="spin" size={14} />}
                Generate Setup
              </button>
            </div>
          </div>
        ) : (
          <div className="form-stack" style={{ marginTop: 24 }}>
            <div className="success-banner">
              <CheckCircle size={16} />
              <span>Enrollment token generated (expires in 1h)</span>
            </div>

            <div className="form-group">
              <label>1. Prepare Worker Binary</label>
              <p className="muted-label" style={{ fontSize: 12 }}>
                Use the worker build for {platform} ({arch}) from your release or local build output ({binary}).
              </p>
            </div>

            <div className="form-group">
              <label>2. Run Enrollment Command</label>
              <div className="code-box" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{enrollCommand}</code>
                <button type="button" className="btn-icon" onClick={() => void copy(enrollCommand, 'enroll')} title="Copy enrollment command">
                  {copied === 'enroll' ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
            </div>

            <div className="form-group">
              <label>3. Start the Worker</label>
              <div className="code-box" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{runCommand}</code>
                <button type="button" className="btn-icon" onClick={() => void copy(runCommand, 'run')} title="Copy worker command">
                  {copied === 'run' ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
              <p className="muted-label" style={{ fontSize: 11, marginTop: 6 }}>Runs the worker only (never enqueues manual traffic). The controller can also manage a local worker automatically.</p>
            </div>

            {!workerOnline ? (
              <div className="waiting-state" role="status" style={{ marginTop: 12, textAlign: 'center', color: 'var(--muted)' }}>
                <Loader2 className="spin" size={20} style={{ margin: '0 auto 8px' }} />
                <p>Waiting for the new worker to register… the status flips to connected as soon as it comes online.</p>
              </div>
            ) : (
              <div className="success-banner" role="status">
                <CheckCircle size={16} />
                <span>Worker connected and registered.</span>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginTop: 16 }}>
              <button type="button" className="btn-primary" onClick={workerOnline ? onClose : () => { onClose() }}>
                {workerOnline ? 'Done' : 'Close'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
