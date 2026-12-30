import { useEffect, useState } from 'react'
import { Globe, RefreshCw, Plus, Upload, Trash2, Play, Pause, Download, Loader2 } from 'lucide-react'
import { EmptyState } from '../components/EmptyState'
import { toast } from '../components/Toast'
import type { PublicProxyDto, ProxyCreateDto } from '../types/control'
import type { AutomationView } from '../types/automation'
import { fileName } from '../types/automation'
import { Badge } from '../components/Badge'
import { StatusDot } from '../components/StatusDot'
import type { Connection } from '../services/control'
import { errorMessage, isEndpointMissing, proxyApi, type ProxyImportResult } from '../services/api'
import { parseProxyLines } from '../services/proxyParser'

export function Proxies({ connection, automation }: { connection: Connection | null; automation?: AutomationView }) {
  const [proxies, setProxies] = useState<PublicProxyDto[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [showAddModal, setShowAddModal] = useState(false)
  const [showBulkModal, setShowBulkModal] = useState(false)
  const [bulkNote, setBulkNote] = useState('')
  const [editing, setEditing] = useState<PublicProxyDto | null>(null)
  const [importing, setImporting] = useState(false)
  const [lastImport, setLastImport] = useState<ProxyImportResult | null>(null)
  const [importInfo, setImportInfo] = useState('')

  const load = () => {
    if (!connection) return
    setLoading(true)
    proxyApi.list(connection)
      .then(data => { setProxies(Array.isArray(data) ? data : []); setLoading(false); setError('') })
      .catch(e => { setError(errorMessage(e)); setLoading(false) })
  }

  useEffect(load, [connection])

  const notifyProxiesChanged = () => window.dispatchEvent(new Event('trafficbot:proxies-updated'))

  const handleImportLocal = async () => {
    if (!connection || importing) return
    setImporting(true); setError(''); setImportInfo('')
    try {
      const result = await proxyApi.importLocal(connection)
      setLastImport(result)
      setImportInfo(`Imported ${result.imported} prox${result.imported === 1 ? 'y' : 'ies'}${result.skipped ? `, skipped ${result.skipped}` : ''} from ${fileName(result.source) || 'proxy.txt'}.`)
      toast.success(`Imported ${result.imported} proxies${result.skipped ? ` (${result.skipped} skipped)` : ''}`)
      notifyProxiesChanged()
      load()
    } catch (e) {
      const message = errorMessage(e)
      if (isEndpointMissing(e)) {
        const hasServerDetail = e instanceof Error && 'serverMessage' in e && !!(e as { serverMessage?: string }).serverMessage
        setBulkNote(hasServerDetail
          ? `Automatic proxy.txt import could not run: ${message}. Paste your proxy list below to import manually.`
          : 'This controller does not support automatic proxy.txt import yet. Paste your proxy list below and import manually.')
        setShowBulkModal(true)
      } else {
        const detail = `proxy.txt import failed: ${message}`
        setError(detail)
        toast.error(detail)
      }
    } finally {
      setImporting(false)
    }
  }

  const handleToggleEnable = async (p: PublicProxyDto) => {
    if (!connection) return
    try {
      await proxyApi.update(connection, p.id, { enabled: !p.enabled })
      toast.success(p.enabled ? 'Proxy disabled' : 'Proxy enabled')
      notifyProxiesChanged()
      load()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const handleDelete = async (p: PublicProxyDto) => {
    if (!connection) return
    if (!confirm(`Are you sure you want to delete proxy ${p.host}?`)) return
    try {
      await proxyApi.delete(connection, p.id)
      toast.success('Proxy deleted')
      notifyProxiesChanged()
      load()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const autoImport = automation?.proxyImport
  const importSummary = lastImport
    ? { imported: lastImport.imported, skipped: lastImport.skipped, total: lastImport.total, source: lastImport.source, at: null as string | null }
    : autoImport?.at
      ? { imported: autoImport.imported ?? 0, skipped: autoImport.skipped ?? 0, total: autoImport.total ?? 0, source: autoImport.file ?? '', at: autoImport.at }
      : null

  return (
    <>
      <div className="page-toolbar">
        <div className="flex-gap flex-wrap">
          <span className="muted-label">{proxies.length} proxy source{proxies.length !== 1 ? 's' : ''} configured</span>
          <button className="icon-btn" onClick={load} disabled={loading} aria-label="Refresh proxies">
            <RefreshCw size={14} />
          </button>
          {autoImport?.enabled && autoImport.file && (
            <span className="muted-label">· Auto-import: <code>{fileName(autoImport.file)}</code></span>
          )}
        </div>
        <div className="flex-gap flex-wrap">
          <button className="btn btn-secondary" onClick={() => void handleImportLocal()} disabled={!connection || importing}>
            {importing ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
            {importing ? 'Importing…' : 'Import from proxy.txt'}
          </button>
          <button className="btn btn-secondary" onClick={() => { setBulkNote(''); setShowBulkModal(true) }}>
            <Upload size={14} /> Import Proxies
          </button>
          <button className="btn btn-primary" onClick={() => setShowAddModal(true)}>
            <Plus size={14} /> Add Proxy
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {importInfo && <div className="alert alert-ok" role="status">{importInfo}</div>}
      {importSummary && (
        <div className="alert alert-ok" role="status">
          Last proxy.txt import: {importSummary.imported} imported, {importSummary.skipped} skipped, {importSummary.total} total
          {importSummary.source ? <> from <code title={importSummary.source}>{fileName(importSummary.source)}</code></> : null}
          {importSummary.at ? ` · ${new Date(importSummary.at).toLocaleString()}` : ''}
        </div>
      )}

      {!loading && !proxies.length && (
        <EmptyState
          icon={<Globe size={32} />}
          title="No proxies configured"
          description="Import your Desktop proxy.txt in one click, or add an egress endpoint manually. Without proxies, sessions connect directly."
          action={
            <>
              <button className="btn-secondary" onClick={() => void handleImportLocal()} disabled={!connection || importing}>
                {importing ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                {importing ? 'Importing…' : 'Import from proxy.txt'}
              </button>
              <button className="btn-primary" onClick={() => { setBulkNote(''); setShowBulkModal(true) }}>Import List</button>
              <button className="btn-primary" onClick={() => setShowAddModal(true)}>Add Proxy</button>
            </>
          }
        />
      )}

      {proxies.length > 0 && (
        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Proxy</th>
                <th>Protocol</th>
                <th>Location</th>
                <th>Provider</th>
                <th>Status</th>
                <th>Latency</th>
                <th>Success</th>
                <th>Leases</th>
                <th>Failures</th>
                <th>Last Used</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {proxies.map(p => (
                <tr key={p.id} className={!p.enabled ? 'disabled-row' : ''}>
                  <td>
                    <div className="flex-gap">
                      <button className="icon-btn" onClick={() => setEditing(p)} title="Edit proxy">Edit</button>
                      <button className="icon-btn" title="Check endpoint connectivity" onClick={() => { if (connection) void proxyApi.test(connection, p.id).then(() => { toast.success('Proxy endpoint reachable; egress authentication is checked during sessions'); load() }).catch(e => toast.error(String(e))) }}>Test</button>
                      <StatusDot status={!p.enabled ? 'offline' : p.status === 'healthy' ? 'healthy' : p.status === 'degraded' ? 'degraded' : p.status === 'unavailable' ? 'failed' : 'unknown'} size={8} />
                      <span className="mono">{p.name || p.host}</span>
                    </div>
                  </td>
                  <td><Badge value={p.protocol} /></td>
                  <td>{(p.country || p.region) ? `${p.country || ''} ${p.region ? `/ ${p.region}` : ''}` : '—'}</td>
                  <td>{p.provider || '—'}</td>
                  <td>
                    {!p.enabled ? <span className="muted-label">DISABLED</span> : 
                     p.status === 'healthy' ? <span style={{ color: 'var(--success)' }}>HEALTHY</span> :
                     p.status === 'degraded' ? <span style={{ color: 'var(--warning)' }}>DEGRADED</span> :
                     p.status === 'unavailable' ? <span style={{ color: 'var(--danger)' }}>UNAVAILABLE</span> :
                     <span className="muted-label">UNKNOWN</span>}
                  </td>
                  <td>{p.latencyMs != null ? `${p.latencyMs} ms` : '—'}</td>
                  <td>{p.successRate != null ? `${(p.successRate * 100).toFixed(1)}%` : '—'}</td>
                  <td>{p.activeLeases || 0} {p.maxConcurrentLeases ? `/ ${p.maxConcurrentLeases}` : ''}</td>
                  <td>{p.consecutiveFailures > 0 ? <span style={{ color: 'var(--danger)' }}>{p.consecutiveFailures}</span> : '0'}</td>
                  <td className="muted-label">{p.lastUsedAt ? new Date(p.lastUsedAt).toLocaleTimeString() : '—'}</td>
                  <td>
                    <div className="flex-gap">
                      <button className="icon-btn" onClick={() => handleToggleEnable(p)} title={p.enabled ? "Disable" : "Enable"}>
                        {p.enabled ? <Pause size={14} /> : <Play size={14} />}
                      </button>
                      <button className="icon-btn" onClick={() => handleDelete(p)} title="Remove">
                        <Trash2 size={14} className="danger-text" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showAddModal && <AddProxyModal connection={connection} onClose={() => { setShowAddModal(false); notifyProxiesChanged(); load() }} />}
      {editing && <AddProxyModal initial={editing} connection={connection} onClose={() => { setEditing(null); notifyProxiesChanged(); load() }} />}
      {showBulkModal && <BulkImportModal connection={connection} note={bulkNote} onClose={() => { setShowBulkModal(false); setBulkNote(''); load() }} />}
    </>
  )
}

type ProxyFormState = Partial<ProxyCreateDto> & { name?: string }

export function AddProxyModal({ connection, onClose, initial }: { connection: Connection | null, onClose: () => void, initial?: PublicProxyDto }) {
  const [formData, setFormData] = useState<ProxyFormState>({
    protocol: 'http',
    port: 8080,
    ...initial,
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!connection) return
    if (!formData.host || !formData.port) {
      setError('Host and port are required')
      return
    }
    setLoading(true)
    try {
      const { name, protocol, host, port, username, password, country, region, provider, maxConcurrentLeases } = formData
      const body = { name, protocol, host, port, username, password, country, region, provider, maxConcurrentLeases } as ProxyCreateDto
      if (initial) await proxyApi.update(connection, initial.id, body)
      else await proxyApi.create(connection, body)
      onClose()
    } catch (err) {
      setError(String(err))
      setLoading(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{initial ? 'Edit proxy' : 'Add proxy'}</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        <form onSubmit={submit} className="modal-body">
          {error && <div className="alert alert-error">{error}</div>}

          <div className="form-group">
            <label>Name (Optional)</label>
            <input type="text" value={formData.name || ''} onChange={e => setFormData({ ...formData, name: e.target.value || undefined })} placeholder="US residential pool" />
          </div>

          <div className="form-group">
            <label>Protocol</label>
            <select value={formData.protocol} onChange={e => setFormData({ ...formData, protocol: e.target.value as any })}>
              <option value="http">HTTP</option>
              <option value="https">HTTPS</option>
              <option value="socks5">SOCKS5</option>
            </select>
          </div>

          <div className="form-row">
            <div className="form-group" style={{ flex: 2 }}>
              <label>Host</label>
              <input autoFocus required type="text" value={formData.host || ''} onChange={e => setFormData({ ...formData, host: e.target.value })} placeholder="192.168.1.1" />
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label>Port</label>
              <input required type="number" min="1" max="65535" value={formData.port || ''} onChange={e => setFormData({ ...formData, port: Number(e.target.value) })} />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label>Username (Optional)</label>
              <input type="text" value={formData.username || ''} onChange={e => setFormData({ ...formData, username: e.target.value })} />
            </div>
            <div className="form-group">
              <label>Password (Optional)</label>
              <input type="password" value={formData.password || ''} onChange={e => setFormData({ ...formData, password: e.target.value })} />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label>Country (Optional)</label>
              <input type="text" placeholder="US" value={formData.country || ''} onChange={e => setFormData({ ...formData, country: e.target.value })} />
            </div>
            <div className="form-group">
              <label>Provider (Optional)</label>
              <input type="text" placeholder="Oxylabs" value={formData.provider || ''} onChange={e => setFormData({ ...formData, provider: e.target.value })} />
            </div>
          </div>

          <div className="form-group">
            <label>Max Concurrent Leases</label>
            <input type="number" min="1" placeholder="Unlimited" value={formData.maxConcurrentLeases || ''} onChange={e => setFormData({ ...formData, maxConcurrentLeases: e.target.value ? Number(e.target.value) : undefined })} />
            <small className="muted-label">Leave blank for no limit</small>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={loading}>{loading ? 'Adding...' : 'Add Proxy'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function BulkImportModal({ connection, onClose, note }: { connection: Connection | null, onClose: () => void, note?: string }) {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<{ valid: ProxyCreateDto[], invalidCount: number } | null>(null)

  const parse = () => {
    setPreview(parseProxyLines(text))
  }

  const submit = async () => {
    if (!connection || !preview || loading) return
    setLoading(true)
    try {
      const result = await proxyApi.bulkCreate(connection, preview.valid)
      toast.success(`Imported ${result?.added ?? preview.valid.length} proxies`)
      window.dispatchEvent(new Event('trafficbot:proxies-updated'))
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setLoading(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: 600 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Bulk Import Proxies</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          {note && <div className="alert alert-warn" role="status">{note}</div>}
          {error && <div className="alert alert-error">{error}</div>}

          {!preview ? (
            <>
              <div className="form-group">
                <label htmlFor="bulk-proxy-text">Paste proxy list</label>
                <textarea
                  id="bulk-proxy-text"
                  rows={10}
                  value={text}
                  onChange={e => setText(e.target.value)}
                  placeholder={"host:port\nhost:port:user:pass\nuser:pass@host:port\nhttp://user:pass@host:port\nsocks5://host:port"}
                />
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
                <button type="button" className="btn btn-primary" onClick={parse} disabled={!text.trim()}>Review</button>
              </div>
            </>
          ) : (
            <>
              <div className="form-group">
                <p><strong>{preview.valid.length}</strong> valid proxies found.</p>
                {preview.invalidCount > 0 && (
                  <p style={{ color: 'var(--danger)' }}><strong>{preview.invalidCount}</strong> rows could not be parsed.</p>
                )}
                {preview.valid.length > 0 && (
                  <div className="muted-box" style={{ maxHeight: 180, overflowY: 'auto', display: 'block' }}>
                    {preview.valid.slice(0, 50).map((p, i) => (
                      <div key={i} className="mono" style={{ fontSize: 11 }}>
                        {p.protocol}://{p.host}:{p.port}{p.username ? ' (auth)' : ''}
                      </div>
                    ))}
                    {preview.valid.length > 50 && <small>…and {preview.valid.length - 50} more</small>}
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setPreview(null)}>Back</button>
                <button type="button" className="btn btn-primary" onClick={submit} disabled={loading || preview.valid.length === 0}>
                  {loading ? 'Importing...' : 'Import'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
