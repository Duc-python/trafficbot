import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

function mockFetch(expectedToken: string) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/api/snapshot') {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
      if (auth !== `Bearer ${expectedToken}`) return jsonResponse({ error: 'Unauthorized' }, 401)
      return jsonResponse(snapshot)
    }
    if (url.pathname === '/api/campaigns' || url.pathname === '/api/metrics') return jsonResponse([])
    if (url.pathname === '/api/settings') return jsonResponse({})
    return jsonResponse({})
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Web login token flow', () => {
  test('rejects an invalid token with 401, shows the form again and stores nothing', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('fetch', mockFetch('good-token'))
    render(<App />)
    fireEvent.change(screen.getByLabelText('Control token'), { target: { value: 'wrong-token' } })
    fireEvent.click(screen.getByRole('button', { name: /Kết nối/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('401')
    expect(screen.getByLabelText('Control token')).toBeInTheDocument()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })

  test('connects with a valid token, stores it, renders dashboard and disconnects clearing the token', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const fetchMock = mockFetch('good-token')
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    fireEvent.change(screen.getByLabelText('Control token'), { target: { value: 'good-token' } })
    fireEvent.click(screen.getByRole('button', { name: /Kết nối/i }))

    expect(await screen.findByText('Your browser infrastructure, at a glance.')).toBeInTheDocument()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe('good-token')
    const snapshotCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/snapshot'))
    expect(snapshotCall?.[1]?.headers).toEqual({ Authorization: 'Bearer good-token' })

    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: /Ngắt kết nối/i }))
    await waitFor(() => expect(screen.getByLabelText('Control token')).toBeInTheDocument())
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })

  test('restores a stored token on load and handles controller rejection by returning to login', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('fetch', mockFetch('different-token'))
    localStorage.setItem(TOKEN_STORAGE_KEY, 'stale-token')
    render(<App />)
    expect(await screen.findByLabelText('Control token')).toBeInTheDocument()
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
  })
})
