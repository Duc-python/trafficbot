import { useEffect, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Activity,
  BarChart3,
  ChevronRight,
  Cpu,
  FileText,
  Globe,
  Layers,
  Moon,
  PlugZap,
  Power,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Shield,
  Sun,
  Calendar,
  Zap,
} from 'lucide-react'
import { useUI } from './stores/ui'
import { useControl } from './hooks/useControl'
import {
  clearStoredToken,
  loadConnection,
  saveConnectionToken,
  snapshot,
  UnauthorizedError,
  type Connection,
} from './services/control'
import { StatusDot } from './components/StatusDot'
import { EngineStatus } from './components/EngineStatus'
import { ToastContainer } from './components/Toast'
import { deriveAutomation } from './types/automation'
import { Dashboard } from './pages/Dashboard'
import { Workers } from './pages/Workers'
import { Sessions } from './pages/Sessions'
import { Queues } from './pages/Queues'
import { Campaigns } from './pages/Campaigns'
import { Profiles } from './pages/Profiles'
import { Proxies } from './pages/Proxies'
import { Logs } from './pages/Logs'
import { Settings } from './pages/Settings'
import { Schedules } from './pages/Schedules'

type Page = 'Dashboard' | 'Campaigns' | 'Sessions' | 'Workers' | 'Profiles' | 'Proxies' | 'Queues' | 'Schedules' | 'Logs' | 'Settings'

const NAV: { name: Page; icon: React.ReactNode; badge?: (d: ReturnType<typeof useControl>['data']) => number | undefined }[] = [
  { name: 'Dashboard', icon: <Activity size={16} /> },
  { name: 'Campaigns', icon: <Zap size={16} /> },
  { name: 'Sessions', icon: <BarChart3 size={16} />, badge: (d) => d?.system.counts.active || undefined },
  { name: 'Workers', icon: <Cpu size={16} />, badge: (d) => d?.system.counts.workers || undefined },
  { name: 'Profiles', icon: <Shield size={16} /> },
  { name: 'Proxies', icon: <Globe size={16} /> },
  { name: 'Queues', icon: <Layers size={16} /> },
  { name: 'Schedules', icon: <Calendar size={16} /> },
  { name: 'Logs', icon: <FileText size={16} /> },
  { name: 'Settings', icon: <SettingsIcon size={16} /> },
]

const NEEDS_SEARCH: Page[] = ['Workers', 'Sessions', 'Profiles']
const NEEDS_STATUS: Page[] = ['Sessions']
const NEEDS_PLATFORM: Page[] = ['Workers', 'Sessions']

function NavItem({
  item, active, onClick, badgeValue,
}: {
  item: (typeof NAV)[number]; active: boolean; onClick: () => void; badgeValue?: number
}) {
  return (
    <button
      className={`nav-item ${active ? 'active' : ''}`}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
    >
      <span className="nav-icon">{item.icon}</span>
      <span className="nav-label-text">{item.name}</span>
      {badgeValue != null && <em className="nav-badge">{badgeValue}</em>}
    </button>
  )
}

export function LoginScreen({
  busy,
  error,
  onConnect,
}: {
  busy: boolean
  error: string
  onConnect: (token: string) => void
}) {
  const [token, setToken] = useState('')
  return (
    <div className="login-shell">
      <form
        className="login-card"
        onSubmit={e => { e.preventDefault(); if (token.trim()) onConnect(token.trim()) }}
      >
        <div className="brand login-brand">
          <div className="brand-icon"><Activity size={20} /></div>
          <div>trafficbot<small>CONTROL CENTER</small></div>
        </div>
        <h1>Kết nối Control Server</h1>
        <p>
          Đăng nhập tự động bằng cookie phiên cục bộ không khả dụng. Nhập control token để kết nối thủ công; token chỉ được lưu cục bộ trong trình duyệt và gửi tới{' '}
          <code>{window.location.origin}/api/*</code>.
        </p>
        <div className="login-hint">
          <strong>Lấy token ở đâu?</strong>
          <p>
            Mở file <code>%USERPROFILE%\.trafficbot\control-token</code> (Windows) hoặc{' '}
            <code>~/.trafficbot/control-token</code> (macOS/Linux) và dán nội dung 64 ký tự vào đây. Thông thường bạn chỉ cần mở{' '}
            <code>{window.location.origin}</code> là vào thẳng dashboard.
          </p>
        </div>
        {error && <div role="alert" className="alert alert-error">{error}</div>}
        <div className="form-field">
          <label htmlFor="control-token">Control token</label>
          <input
            id="control-token"
            type="password"
            autoComplete="off"
            autoFocus
            placeholder="Dán control token (64 ký tự hex)"
            value={token}
            onChange={e => setToken(e.target.value)}
          />
        </div>
        <button type="submit" className="btn-primary login-submit" disabled={busy || !token.trim()}>
          <PlugZap size={14} />
          {busy ? 'Đang kết nối…' : 'Kết nối'}
        </button>
      </form>
    </div>
  )
}

function Console({
  connection,
  onDisconnect,
  initialError,
}: {
  connection: Connection
  onDisconnect: () => void
  initialError: string
}) {
  const { page, dark, navigate, toggle } = useUI()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [platform, setPlatform] = useState('all')

  const state = useControl(connection)
  const data = state.data
  const automation = deriveAutomation(data)

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])

  useEffect(() => {
    if (state.error instanceof UnauthorizedError) onDisconnect()
  }, [state.error, onDisconnect])

  function resetFilters() { setSearch(''); setStatus('all'); setPlatform('all') }

  const needsFilters = NEEDS_SEARCH.includes(page as Page)
  const updatedAt = data?.system.updatedAt
    ? `Updated ${new Date(data.system.updatedAt).toLocaleTimeString()}`
    : 'Awaiting controller'

  const pageTitle: Record<Page, string> = {
    Dashboard: 'Your browser infrastructure, at a glance.',
    Workers: 'Execution environments and device capabilities.',
    Sessions: 'Active and completed browser sessions.',
    Queues: 'BullMQ queue state across all platforms.',
    Campaigns: 'Reusable traffic campaign configurations.',
    Profiles: 'Persistent browser profile inventory.',
    Proxies: 'Proxy pool and health monitoring.',
    Schedules: 'Scheduled campaign execution.',
    Logs: 'Search controller logs and worker session events.',
    Settings: 'Controller runtime configuration.',
  }

  const errorMessage = initialError || (state.error && !(state.error instanceof UnauthorizedError) ? state.error.message : '')

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon"><Activity size={20} /></div>
          <div>trafficbot<small>CONTROL CENTER</small></div>
        </div>

        <div className="workspace-chip">
          <b>W</b>
          <div>Local controller<small>Web · Operations</small></div>
        </div>

        <div className="nav-section-label">OPERATIONS</div>
        <nav aria-label="Main navigation">
          {NAV.filter(n => !['Settings', 'Logs'].includes(n.name)).map((item) => (
            <NavItem
              key={item.name}
              item={item}
              active={page === item.name}
              onClick={() => { navigate(item.name); resetFilters() }}
              badgeValue={item.badge?.(data)}
            />
          ))}
        </nav>

        <div className="nav-section-label" style={{ marginTop: 24 }}>SYSTEM</div>
        <nav aria-label="System navigation">
          {NAV.filter(n => ['Logs', 'Settings'].includes(n.name)).map((item) => (
            <NavItem
              key={item.name}
              item={item}
              active={page === item.name}
              onClick={() => { navigate(item.name); resetFilters() }}
              badgeValue={item.badge?.(data)}
            />
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-version-info">
            <span className="sidebar-connection-dot" style={{ background: state.live && !state.error ? 'var(--green)' : 'var(--muted)' }} />
            <span>Control Server &nbsp;&middot;&nbsp; {state.live && !state.error ? 'Connected' : 'Offline'}</span>
          </div>
          <EngineStatus system={data?.system} live={state.live} />
        </div>
      </aside>

      <main>
        <header className="top-bar">
          <div className="breadcrumbs">
            <span>Workspace</span>
            <ChevronRight size={12} />
            <strong>{page}</strong>
          </div>
          <div className="top-bar-right">
            <button className="icon-btn" onClick={toggle} aria-label="Toggle theme">
              {dark ? <Sun size={14} /> : <Moon size={14} />}
            </button>
            <StatusDot status={state.error ? 'offline' : data?.system.status ?? 'offline'} size={7} />
            <span className="muted-label">{updatedAt}</span>
            <button aria-label="Refresh" disabled={!connection} onClick={() => void state.refetch()} className="icon-btn">
              <RefreshCw size={14} />
            </button>
          </div>
        </header>

        <div className={`content${page === 'Logs' ? ' content-logs' : ''}`}>
          <div className="page-heading">
            <div>
              <div className="eyebrow">OPERATIONS OVERVIEW</div>
              <h1>{page}</h1>
              <p>{pageTitle[page as Page]}</p>
            </div>
            <div className="page-actions">
              <button
                className="btn-default"
                onClick={() => { if (confirm('Ngắt kết nối và xóa token đã lưu khỏi trình duyệt?')) onDisconnect() }}
                title="Xóa token khỏi localStorage và quay lại màn hình kết nối"
              >
                <Power size={14} />
                Ngắt kết nối
              </button>
            </div>
          </div>

          {errorMessage && (
            <div role="alert" className="alert alert-error">
              <strong>Unable to reach Trafficbot Control Server</strong>
              <p>Error: {errorMessage}</p>
            </div>
          )}

          {data?.system.redis === 'unavailable' && (
            automation.redisStarting ? (
              <div className="alert alert-warn" role="status" style={{ marginBottom: 20 }}>
                <strong>Redis is starting automatically</strong>
                <p>
                  Controller is starting Redis automatically
                  {automation.redisManaged ? ' (managed Redis)' : automation.autoRedis ? ' (auto-start is enabled)' : ''}.
                  This notice clears as soon as Redis reports ready — no manual action needed.
                </p>
              </div>
            ) : (
              <div className="alert alert-warn" role="alert" style={{ marginBottom: 20 }}>
                <strong>Redis is unavailable</strong>
                <p>
                  The Control Server is connected, but Redis is offline. Operational data cannot be saved or read.
                  {automation.hasAutomation ? ' Auto-start is off: start Redis manually or restart the controller with AUTO_START_REDIS=1.' : ''}
                </p>
              </div>
            )
          )}

          {needsFilters && (
            <div className="filter-bar">
              <label className="filter-search">
                <Search size={13} />
                <input
                  aria-label="Search" placeholder="Search…"
                  value={search} onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              {NEEDS_PLATFORM.includes(page as Page) && (
                <select aria-label="Platform filter" value={platform} onChange={(e) => setPlatform(e.target.value)}>
                  {['all', 'linux', 'windows', 'macos', 'android', 'ios'].map((p) => (
                    <option key={p} value={p}>{p === 'all' ? 'All platforms' : p}</option>
                  ))}
                </select>
              )}
              {NEEDS_STATUS.includes(page as Page) && (
                <select aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value)}>
                  {['all', 'active', 'queued', 'completed', 'failed', 'delayed'].map((s) => (
                    <option key={s} value={s}>{s === 'all' ? 'All statuses' : s}</option>
                  ))}
                </select>
              )}
            </div>
          )}

          {page === 'Dashboard' && (
            <Dashboard
              data={data}
              live={state.live}
              connection={connection}
              onRefresh={() => void state.refetch()}
              onNavigate={navigate}
            />
          )}
          {page === 'Workers' && (
            <Workers data={data} search={search} platform={platform} connection={connection} />
          )}
          {page === 'Sessions' && (
            <Sessions data={data} search={search} status={status} platform={platform} connection={connection} />
          )}
          {page === 'Queues' && <Queues data={data} />}
          {page === 'Campaigns' && (
            <Campaigns workers={data?.workers} connection={connection} />
          )}
          {page === 'Profiles' && <Profiles connection={connection} search={search} />}
          {page === 'Proxies' && <Proxies connection={connection} automation={automation.automation} />}
          {page === 'Logs' && <Logs connection={connection} />}
          {page === 'Settings' && <Settings connection={connection} />}
          {page === 'Schedules' && (
            <Schedules connection={connection} redisReady={data?.system.redis === 'ready'} />
          )}
        </div>

        <footer className="page-footer">
          TRAFFICBOT
          <span>Local operations · No synthetic metrics</span>
          <span>{state.live ? '● Streaming updates' : '○ Polling snapshot every 10s'}</span>
        </footer>
      </main>
    </div>
  )
}

export default function App() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 4000 } } }))
  const [connection, setConnection] = useState<Connection | null>(() => loadConnection())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function handleConnect(token: string) {
    setBusy(true); setError('')
    try {
      const candidate: Connection = { baseUrl: window.location.origin, token, owned: false }
      await snapshot(candidate)
      setConnection(saveConnectionToken(token))
    } catch (e) {
      if (e instanceof UnauthorizedError) setError('Token không hợp lệ hoặc đã bị từ chối (401). Kiểm tra lại control token.')
      else setError(`Không thể kết nối Control Server: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  function handleDisconnect() {
    clearStoredToken()
    client.clear()
    setConnection(null)
    setError('')
  }

  return (
    <QueryClientProvider client={client}>
      {connection
        ? <Console connection={connection} onDisconnect={handleDisconnect} initialError={error} />
        : <LoginScreen busy={busy} error={error} onConnect={token => void handleConnect(token)} />}
      <ToastContainer />
    </QueryClientProvider>
  )
}
