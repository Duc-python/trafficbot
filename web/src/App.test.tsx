import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import App from './App'
import { TOKEN_STORAGE_KEY } from './services/control'

const snapshot = {
  system: {
    application: 'trafficbot', apiVersion: 1, status: 'healthy', redis: 'ready',
    uptimeSeconds: 120, platform: 'win32', updatedAt: '2026-12-30T12:00:00Z',
    counts: { active: 0, queued: 0, completedToday: 0, failed: 0, workers: 0, capacity: 0 },
  },
  workers: [], sessions: [], queues: [],
}

const sockets: FakeWebSocket[] = []

class FakeWebSocket {
  url: string
  protocols?: string | string[]
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(url: string, protocols?: string | string[]) {
    this.url = url
    this.protocols = protocols
    sockets.push(this)
  }
  close() { /* no-op for tests */ }
  send() { /* no-op for tests */ }
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function mockFetch({ cookie = false, token = 'good-token', snapshotData = snapshot }: { cookie?: boolean; token?: string; snapshotData?: unknown } = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const headers = (init?.headers as Record<string, string> | undefined) || {}
    const cookieAuth = cookie && init?.credentials === 'include'
    const bearerAuth = headers.Authorization === `Bearer ${token}`
    if (!cookieAuth && !bearerAuth) return jsonResponse({ error: 'Unauthorized' }, 401)
    if (url.pathname === '/api/snapshot') return jsonResponse(snapshotData)
    if (url.pathname === '/api/campaigns' || url.pathname === '/api/metrics') return jsonResponse([])
    if (url.pathname === '/api/settings') return jsonResponse({})
    return jsonResponse({})
  })
}

afterEach(() => {
  sockets.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Web dashboard automatic session flow', () => {
  test('auto-connects with the HttpOnly cookie session on load without showing a login form', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const fetchMock = mockFetch({ cookie: true })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    expect(await screen.findByText('Your browser infrastructure, at a glance.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Control token')).not.toBeInTheDocument()
    const snapshotCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/snapshot'))
    expect(snapshotCall?.[1]?.credentials).toBe('include')
    expect((snapshotCall?.[1]?.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined()
    expect(sockets.some(s => Array.isArray(s.protocols) && s.protocols.length === 1 && s.protocols[0] === 'trafficbot')).toBe(true)
  })

  test('shows the optional token fallback after 401, rejects an invalid token and connects with a valid one', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const fetchMock = mockFetch({ cookie: false })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    expect(await screen.findByLabelText('Control token')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Control token'), { target: { value: 'wrong-token' } })
    fireEvent.click(screen.getByRole('button', { name: /Kết nối/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('401')
    expect(screen.getByLabelText('Control token')).toBeInTheDocument()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()

    fireEvent.change(screen.getByLabelText('Control token'), { target: { value: 'good-token' } })
    fireEvent.click(screen.getByRole('button', { name: /Kết nối/i }))
    expect(await screen.findByText('Your browser infrastructure, at a glance.')).toBeInTheDocument()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe('good-token')
    const tokenCall = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith('/api/snapshot') && (init?.headers as Record<string, string> | undefined)?.Authorization === 'Bearer good-token')
    expect(tokenCall?.[1]?.credentials).toBe('include')

    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: /Ngắt kết nối/i }))
    await waitFor(() => expect(screen.getByLabelText('Control token')).toBeInTheDocument())
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })

  test('restores a stored Bearer token automatically and falls back to login when rejected', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('fetch', mockFetch({ cookie: false, token: 'stored-token' }))
    localStorage.setItem(TOKEN_STORAGE_KEY, 'stored-token')
    render(<App />)
    expect(await screen.findByText('Your browser infrastructure, at a glance.')).toBeInTheDocument()

    vi.unstubAllGlobals()
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('fetch', mockFetch({ cookie: false, token: 'other-token' }))
    localStorage.setItem(TOKEN_STORAGE_KEY, 'stale-token')
    render(<App />)
    expect(await screen.findByLabelText('Control token')).toBeInTheDocument()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })
})

describe('Web dashboard live Redis and automation state', () => {
  test('shows auto-start Redis notice and clears it live when Redis reports ready', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const automation = {
      autoRedis: true, redisManaged: true, autoWorker: true,
      localWorker: { enabled: true, running: true, pid: 4321, restarts: 0, capacity: 2, lastExitCode: null },
      proxyImport: { enabled: true, file: 'C:\\Users\\demo\\Desktop\\proxy.txt', imported: 2, skipped: 0, total: 2, at: null },
      browserOpen: true,
    }
    const initial = {
      ...snapshot,
      system: { ...snapshot.system, redis: 'unavailable' },
      automation,
    }
    vi.stubGlobal('fetch', mockFetch({ cookie: true, snapshotData: initial }))
    render(<App />)

    expect(await screen.findByText('Redis is starting automatically')).toBeInTheDocument()
    expect(screen.getAllByText(/Controller is starting Redis automatically/).length).toBeGreaterThan(0)
    expect(screen.queryByText('Redis is unavailable')).not.toBeInTheDocument()
    expect(screen.getByTestId('automation-card')).toBeInTheDocument()
    expect(screen.getByText(/Running · pid 4321/)).toBeInTheDocument()

    await waitFor(() => expect(sockets.length).toBeGreaterThan(0))
    const ready = {
      ...initial,
      system: { ...initial.system, redis: 'ready', updatedAt: new Date().toISOString() },
    }
    act(() => {
      sockets[sockets.length - 1].onmessage?.({ data: JSON.stringify({ type: 'snapshot', data: ready }) })
    })
    await waitFor(() => expect(screen.queryByText('Redis is starting automatically')).not.toBeInTheDocument())
    expect(screen.queryByText(/Redis is unavailable/)).not.toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
  })

  test('reports unavailable Redis without auto-start and does not mark a zero-worker setup complete', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const initial = {
      ...snapshot,
      system: { ...snapshot.system, redis: 'unavailable' },
    }
    vi.stubGlobal('fetch', mockFetch({ cookie: true, snapshotData: initial }))
    const { container } = render(<App />)

    expect(await screen.findByText('Redis is unavailable')).toBeInTheDocument()
    const workerStep = container.querySelector('[data-step="worker"]')!
    expect(workerStep.getAttribute('data-state')).not.toBe('done')
    expect(screen.getByRole('button', { name: /Create & run campaign/i })).toBeDisabled()
    expect(screen.getByText(/Waiting for Redis to come online…/)).toBeInTheDocument()
    expect(screen.queryByTestId('automation-card')).not.toBeInTheDocument()
  })
})
