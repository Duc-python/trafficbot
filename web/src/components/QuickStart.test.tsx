import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { QuickStart, QUICK_START_STORAGE_KEY } from './QuickStart'
import { campaignApi } from '../services/api'
import type { CampaignView, ControlSnapshot, PublicProxyDto } from '../types/control'

const connection = { baseUrl: 'http://localhost:4782', token: 'fixture-secret-token', owned: false }

function snapshot({ redis = 'ready', workers = 1, autoWorker = false }: { redis?: 'ready' | 'unavailable'; workers?: number; autoWorker?: boolean } = {}): ControlSnapshot {
  return {
    system: {
      application: 'trafficbot', apiVersion: 1, status: 'healthy', redis,
      uptimeSeconds: 30, platform: 'win32', updatedAt: new Date().toISOString(),
      counts: { active: 0, queued: 0, completedToday: 0, failed: 0, workers, capacity: workers * 2 },
    },
    workers: workers > 0 ? [{
      id: 'local', platform: 'windows', architecture: 'x64', runtime: 'native',
      browsers: [{ browser: 'chrome' }], capacity: 2, active: 0, heartbeatAt: new Date().toISOString(),
      health: 'healthy', status: 'online', version: '1.0.0', protocolVersion: 1,
      compatibility: 'compatible', rollbackAvailable: false, rollbackVersion: null,
    }] : [],
    sessions: [], queues: [],
    ...(autoWorker ? { automation: { autoRedis: true, autoWorker: true } } : {}),
  } as ControlSnapshot
}

const proxy: PublicProxyDto = {
  id: 'p1', name: 'Desktop pool', protocol: 'http', host: '127.0.0.1', port: 8080,
  enabled: true, status: 'healthy', consecutiveFailures: 0,
}

const draftCampaign = (overrides: Partial<CampaignView> = {}): CampaignView => ({
  id: 'c1', name: 'Quick start · example.com', status: 'draft', url: 'https://example.com/landing',
  targets: ['https://example.com/landing'], concurrency: 2, totalSessions: 5, proxyMode: 'pool', proxySelection: 'all-enabled',
  durationMinutes: 3, intensity: 'medium', behaviorModel: 'generic', persistent: false,
  schedule: { mode: 'immediate' },
  stats: { totalQueued: 0, totalCompleted: 0, totalFailed: 0, lastRunAt: null },
  createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z',
  ...overrides,
})

beforeEach(() => { localStorage.clear() })

describe('QuickStart one-click campaign', () => {
  test('selects a proxy pool automatically, creates the campaign and starts it', async () => {
    const create = vi.spyOn(campaignApi, 'create').mockResolvedValue(draftCampaign())
    const setStatus = vi.spyOn(campaignApi, 'setStatus').mockResolvedValue(draftCampaign({ status: 'active' }))
    const onNavigate = vi.fn()
    const onRefresh = vi.fn()
    render(
      <QuickStart
        data={snapshot()}
        connection={connection}
        proxies={[proxy]}
        onNavigate={onNavigate}
        onRefresh={onRefresh}
      />
    )
    expect(screen.getByLabelText('Proxy')).toHaveValue('pool')
    expect(screen.getByText(/Uses all 1 enabled proxy source: Desktop pool/)).toBeInTheDocument()
    expect(screen.getByLabelText('Concurrency')).toHaveValue(2)
    expect(screen.getByLabelText('Total sessions')).toHaveValue(5)

    fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'https://example.com/landing' } })
    fireEvent.change(screen.getByLabelText('Concurrency'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Total sessions'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))

    await waitFor(() => expect(create).toHaveBeenCalledWith(connection, expect.objectContaining({
      name: 'Quick start · example.com',
      url: 'https://example.com/landing',
      targets: ['https://example.com/landing'],
      concurrency: 3,
      totalSessions: 7,
      proxyMode: 'pool',
      proxySelection: 'all-enabled',
      schedule: { mode: 'immediate' },
      durationMinutes: 3,
      intensity: 'medium',
      behaviorModel: 'generic',
      persistent: false,
    })))
    expect(create.mock.calls[0][1].proxyIds).toBeUndefined()
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(connection, 'c1', 'active'))
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('Campaigns'))
    expect(onRefresh).toHaveBeenCalled()

    const stored = JSON.parse(localStorage.getItem(QUICK_START_STORAGE_KEY) || '{}')
    expect(stored.url).toBe('https://example.com/landing')
    expect(localStorage.getItem(QUICK_START_STORAGE_KEY)).not.toContain('fixture-secret-token')
  })

  test('uses Direct clearly when no proxies exist and omits proxyIds', async () => {
    const create = vi.spyOn(campaignApi, 'create').mockResolvedValue(draftCampaign({ proxyMode: 'direct', proxyIds: undefined }))
    vi.spyOn(campaignApi, 'setStatus').mockResolvedValue(draftCampaign({ status: 'active', proxyMode: 'direct', proxyIds: undefined }))
    render(<QuickStart data={snapshot()} connection={connection} proxies={[]} />)
    expect(screen.getByLabelText('Proxy')).toHaveValue('direct')
    expect(screen.getByText(/Direct connection — no proxy will be used/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'http://localhost/fixture' } })
    fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const payload = create.mock.calls[0][1]
    expect(payload.proxyMode).toBe('direct')
    expect(payload.proxyIds).toBeUndefined()
  })

  test('disables the button with a clear waiting reason and unlocks automatically when worker and Redis come online', () => {
    const { rerender } = render(
      <QuickStart data={snapshot({ workers: 0, autoWorker: true })} connection={connection} proxies={[]} />
    )
    expect(screen.getByRole('button', { name: /Create & run campaign/i })).toBeDisabled()
    expect(screen.getByText(/Waiting for the worker to start automatically…/)).toBeInTheDocument()

    rerender(<QuickStart data={snapshot({ redis: 'unavailable', workers: 1 })} connection={connection} proxies={[]} />)
    expect(screen.getByRole('button', { name: /Create & run campaign/i })).toBeDisabled()
    expect(screen.getByText(/Waiting for Redis to come online…/)).toBeInTheDocument()

    rerender(<QuickStart data={snapshot({ redis: 'unavailable', workers: 0 })} connection={connection} proxies={[]} />)
    expect(screen.getByText(/Waiting for a worker to come online…/)).toBeInTheDocument()

    rerender(<QuickStart data={snapshot()} connection={connection} proxies={[]} />)
    expect(screen.getByRole('button', { name: /Create & run campaign/i })).toBeEnabled()
    expect(screen.getByText(/Ready — one click creates the campaign and starts it immediately/)).toBeInTheDocument()
  })

  test('shows friendly validation errors and never posts invalid URLs', async () => {
    const create = vi.spyOn(campaignApi, 'create')
    render(<QuickStart data={snapshot()} connection={connection} proxies={[]} />)
    fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'ftp://example.com' } })
    fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only http:// and https:// URLs are supported.')

    fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'not a url' } })
    fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid URL')

    fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'https://user:pass@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Remove the username or password')

    fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'https://example.com' } })
    fireEvent.change(screen.getByLabelText('Concurrency'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Concurrency must be a whole number between 1 and 100.')
    expect(create).not.toHaveBeenCalled()
  })

  test('remembers the previous target URL from localStorage', () => {
    localStorage.setItem(QUICK_START_STORAGE_KEY, JSON.stringify({ url: 'https://saved.example/path', concurrency: 4, totalSessions: 9 }))
    render(<QuickStart data={snapshot()} connection={connection} proxies={[]} />)
    expect(screen.getByLabelText('Target URL')).toHaveValue('https://saved.example/path')
    expect(screen.getByLabelText('Concurrency')).toHaveValue(4)
    expect(screen.getByLabelText('Total sessions')).toHaveValue(9)
  })

  test('sends proxySelection all-enabled instead of 4752 proxy IDs over fetch', async () => {
    const proxies: PublicProxyDto[] = Array.from({ length: 4752 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      name: `Proxy ${index}`, protocol: 'http', host: `10.0.${Math.floor(index / 256)}.${index % 256}`, port: 8080,
      enabled: true, status: 'healthy', consecutiveFailures: 0,
    }))
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input)
      if (target.endsWith('/api/campaigns') && init?.method === 'POST') {
        return { ok: true, status: 201, json: async () => draftCampaign() } as Response
      }
      if (target.includes('/api/campaigns/') && init?.method === 'PATCH') {
        return { ok: true, status: 200, json: async () => draftCampaign({ status: 'active' }) } as Response
      }
      throw new Error(`Unexpected fetch ${init?.method} ${target}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      render(<QuickStart data={snapshot()} connection={connection} proxies={proxies} />)
      expect(screen.getByLabelText('Proxy')).toHaveTextContent('Proxy pool · 4752 enabled')
      fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'https://example.com/landing' } })
      fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
      const createCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/api/campaigns'))
      expect(createCall).toBeTruthy()
      const rawBody = String(createCall![1]?.body)
      const payload = JSON.parse(rawBody)
      expect(payload.proxyMode).toBe('pool')
      expect(payload.proxySelection).toBe('all-enabled')
      expect(payload.proxyIds).toBeUndefined()
      expect(rawBody.length).toBeLessThan(2000)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('shows server error detail from a failed create request', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false, status: 413,
      json: async () => ({ error: 'Request body too large', detail: 'Request body exceeds the 1 MB limit; use proxySelection all-enabled.' }),
    }) as Response)
    vi.stubGlobal('fetch', fetchMock)
    try {
      render(<QuickStart data={snapshot()} connection={connection} proxies={[proxy]} />)
      fireEvent.change(screen.getByLabelText('Target URL'), { target: { value: 'https://example.com/landing' } })
      fireEvent.click(screen.getByRole('button', { name: /Create & run campaign/i }))
      expect(await screen.findByRole('alert')).toHaveTextContent('use proxySelection all-enabled')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
