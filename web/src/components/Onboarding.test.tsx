import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Onboarding } from './Onboarding'
import { automationApi } from '../services/api'
import { ApiError } from '../services/api'
import type { ControlSnapshot, PublicProxyDto } from '../types/control'

const connection = { baseUrl: 'http://localhost:4782', token: 'fixture', owned: false }

function snap(overrides: Record<string, unknown> = {}, system: Record<string, unknown> = {}): ControlSnapshot {
  return {
    system: {
      application: 'trafficbot', apiVersion: 1, status: 'healthy', redis: 'ready',
      uptimeSeconds: 30, platform: 'win32', updatedAt: new Date().toISOString(),
      counts: { active: 0, queued: 0, completedToday: 0, failed: 0, workers: 0, capacity: 0 },
      ...system,
    },
    workers: [], sessions: [], queues: [],
    ...overrides,
  } as ControlSnapshot
}

const worker = {
  id: 'local-worker', platform: 'windows', architecture: 'x64', runtime: 'native',
  browsers: [{ browser: 'chrome' }], capacity: 2, active: 0, heartbeatAt: new Date().toISOString(),
  health: 'healthy', status: 'online', version: '1.0.0', protocolVersion: 1,
  compatibility: 'compatible', rollbackAvailable: false, rollbackVersion: null,
} as ControlSnapshot['workers'][number]

const auto = {
  autoRedis: true, redisManaged: true, autoWorker: true,
  localWorker: { enabled: true, running: true, pid: 4321, restarts: 0, capacity: 2, lastExitCode: null },
  proxyImport: { enabled: true, file: 'C:\\Users\\demo\\Desktop\\proxy.txt', imported: 0, skipped: 0, total: 0, at: null },
  browserOpen: true,
}

beforeEach(() => { localStorage.clear() })

describe('Onboarding smart setup checklist', () => {
  test('dismissing onboarding preserves hook order and persists dismissal', () => {
    const view = render(<Onboarding />)
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }))
    expect(screen.queryByText('Welcome to Trafficbot')).not.toBeInTheDocument()
    expect(localStorage.getItem('trafficbot_onboarded')).toBe('1')
    view.rerender(<Onboarding />)
    expect(screen.queryByText('Welcome to Trafficbot')).not.toBeInTheDocument()
  })

  test('never shows worker connected when counts.workers is 0, and turns green automatically when a worker appears', () => {
    const { container, rerender } = render(
      <Onboarding
        data={snap({ automation: auto }, { counts: { active: 0, queued: 0, completedToday: 0, failed: 0, workers: 0, capacity: 0 } })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
      />
    )
    const workerStep = () => container.querySelector('[data-step="worker"]')!
    expect(workerStep().getAttribute('data-state')).toBe('pending')
    expect(workerStep().textContent).toMatch(/pid 4321/)
    expect(workerStep().textContent).toMatch(/capacity 2/)
    expect(workerStep().textContent).not.toMatch(/\bOnline\b/)

    rerender(
      <Onboarding
        data={snap({ workers: [worker], automation: auto }, { counts: { active: 0, queued: 0, completedToday: 0, failed: 0, workers: 1, capacity: 2 } })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
      />
    )
    expect(workerStep().getAttribute('data-state')).toBe('done')
    expect(workerStep().textContent).toMatch(/Controller is managing the local worker automatically \(pid 4321, capacity 2\)/)
    expect(workerStep().textContent).toMatch(/Online/)
  })

  test('ignores disabled workers when deciding worker readiness', () => {
    const disabled = { ...worker, id: 'disabled-worker', status: 'disabled' as const }
    const { container } = render(
      <Onboarding
        data={snap({ workers: [disabled] }, { counts: { active: 0, queued: 0, completedToday: 0, failed: 0, workers: 1, capacity: 2 } })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
      />
    )
    expect(container.querySelector('[data-step="worker"]')!.getAttribute('data-state')).not.toBe('done')
  })

  test('explains auto-start and clears the Redis step as soon as redis becomes ready', () => {
    const { container, rerender } = render(
      <Onboarding
        data={snap({ automation: auto }, { redis: 'unavailable' })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
      />
    )
    expect(container.querySelector('[data-step="redis"]')!.textContent).toMatch(/Controller is starting Redis automatically/)
    expect(container.querySelector('[data-step="redis"]')!.getAttribute('data-state')).toBe('pending')

    rerender(
      <Onboarding
        data={snap({ automation: auto }, { redis: 'ready' })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
      />
    )
    expect(container.querySelector('[data-step="redis"]')!.getAttribute('data-state')).toBe('done')
    expect(container.querySelector('[data-step="redis"]')!.textContent).toMatch(/Connected/)
    expect(container.querySelector('[data-step="redis"]')!.textContent).not.toMatch(/starting Redis automatically/i)
  })

  test('offers retry for Redis when auto-start is off and offers enable auto-worker when no worker is online', async () => {
    const onRefresh = vi.fn()
    const setAutoWorker = vi.spyOn(automationApi, 'setAutoWorker').mockResolvedValue({ enabled: true })
    const { container } = render(
      <Onboarding
        data={snap({}, { redis: 'unavailable' })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
        onRefresh={onRefresh}
        onNavigate={vi.fn()}
      />
    )
    expect(container.querySelector('[data-step="redis"]')!.getAttribute('data-state')).toBe('error')
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    const workerStep = container.querySelector('[data-step="worker"]')!
    expect(workerStep.getAttribute('data-state')).toBe('error')
    fireEvent.click(screen.getByRole('button', { name: /Enable auto-worker/i }))
    await waitFor(() => expect(setAutoWorker).toHaveBeenCalledWith(connection, true))
  })

  test('falls back to clear instructions when the controller has no auto-worker switch', async () => {
    vi.spyOn(automationApi, 'setAutoWorker').mockRejectedValue(new ApiError('HTTP 404', 404))
    render(
      <Onboarding
        data={snap({}, { workers: 0 })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Enable auto-worker/i }))
    expect(await screen.findByText(/does not expose an auto-worker switch/i)).toBeInTheDocument()
    expect(screen.getByText(/AUTO_WORKER=1/)).toBeInTheDocument()
  })

  test('imports Desktop proxy.txt through the import-local endpoint and shows the result', async () => {
    const imported: PublicProxyDto[] = [{ id: 'p1', protocol: 'http', host: '10.0.0.1', port: 8080, enabled: true, status: 'healthy', consecutiveFailures: 0 }]
    const importLocal = vi.spyOn((await import('../services/api')).proxyApi, 'importLocal')
      .mockResolvedValue({ imported: 3, skipped: 1, total: 4, source: 'C:\\Users\\demo\\Desktop\\proxy.txt' })
    const onProxiesChanged = vi.fn()
    render(
      <Onboarding
        data={snap({ automation: auto })}
        connection={connection}
        proxies={[]}
        campaignsCount={0}
        onProxiesChanged={onProxiesChanged}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /Import proxy\.txt/i }))
    await waitFor(() => expect(importLocal).toHaveBeenCalledWith(connection))
    expect(await screen.findByText(/Imported 3 proxies/)).toBeInTheDocument()
    expect(onProxiesChanged).toHaveBeenCalled()

    // Re-render with the refreshed inventory to confirm the proxies step turns green.
    const view = render(
      <Onboarding data={snap({ automation: auto })} connection={connection} proxies={imported} campaignsCount={0} />
    )
    expect(view.container.querySelector('[data-step="proxies"]')!.getAttribute('data-state')).toBe('done')
  })

  test('opens the manual bulk import modal with guidance when import-local is missing (404)', async () => {
    vi.spyOn((await import('../services/api')).proxyApi, 'importLocal').mockRejectedValue(new ApiError('HTTP 404', 404))
    render(
      <Onboarding data={snap({ automation: auto })} connection={connection} proxies={[]} campaignsCount={0} />
    )
    fireEvent.click(screen.getByRole('button', { name: /Import proxy\.txt/i }))
    expect(await screen.findByText('Bulk Import Proxies')).toBeInTheDocument()
    expect(screen.getByText(/does not support automatic proxy.txt import/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Paste proxy list')).toBeInTheDocument()
  })
})
