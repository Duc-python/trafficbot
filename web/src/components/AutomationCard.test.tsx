import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { AutomationCard } from './AutomationCard'
import { automationApi } from '../services/api'
import type { ControlSnapshot } from '../types/control'

const connection = { baseUrl: 'http://localhost:4782', token: 'fixture', owned: false }

function snapshot(automation?: Record<string, unknown>): ControlSnapshot {
  return {
    system: {
      application: 'trafficbot', apiVersion: 1, status: 'healthy', redis: 'ready',
      uptimeSeconds: 60, platform: 'win32', updatedAt: new Date().toISOString(),
      counts: { active: 0, queued: 0, completedToday: 1, failed: 0, workers: 1, capacity: 2 },
    },
    workers: [], sessions: [], queues: [],
    ...(automation ? { automation } : {}),
  } as ControlSnapshot
}

const automation = {
  autoRedis: true, redisManaged: true, autoWorker: true,
  localWorker: { enabled: true, running: true, pid: 4444, restarts: 1, capacity: 2, lastExitCode: 0 },
  proxyImport: { enabled: true, file: 'C:\\Users\\demo\\Desktop\\proxy.txt', imported: 4, skipped: 1, total: 5, at: '2026-12-30T12:00:00Z' },
  browserOpen: true,
}

describe('AutomationCard', () => {
  test('renders live automation state for Redis, local worker and proxy import', () => {
    render(<AutomationCard data={snapshot(automation)} live connection={connection} onRefresh={vi.fn()} />)
    expect(screen.getByTestId('automation-card')).toBeInTheDocument()
    expect(screen.getByText('Automation')).toBeInTheDocument()
    expect(screen.getByText(/No manual commands needed — the controller manages Redis and the worker automatically/)).toBeInTheDocument()
    expect(screen.getByText('Ready')).toBeInTheDocument()
    expect(screen.getByText(/Auto-start: on · Managed by controller: yes/)).toBeInTheDocument()
    expect(screen.getByText(/Running · pid 4444/)).toBeInTheDocument()
    expect(screen.getByText(/Auto-worker: on · Capacity: 2 · Restarts: 1 · Last exit: 0/)).toBeInTheDocument()
    expect(screen.getByText(/Imported: 4 · Skipped: 1 · Total: 5/)).toBeInTheDocument()
    expect(screen.getByText('proxy.txt')).toBeInTheDocument()
    expect(screen.getByText('Live')).toBeInTheDocument()
  })

  test('reads automation from system as well as the snapshot root', () => {
    const data = snapshot()
    ;(data.system as unknown as Record<string, unknown>).automation = automation
    render(<AutomationCard data={data} live={false} />)
    expect(screen.getByTestId('automation-card')).toBeInTheDocument()
    expect(screen.getByText('Polling')).toBeInTheDocument()
  })

  test('renders nothing when an older controller does not expose automation', () => {
    const { container } = render(<AutomationCard data={snapshot()} live />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByTestId('automation-card')).not.toBeInTheDocument()
  })

  test('offers the optional auto-worker switch when automation is off and falls back to instructions', async () => {
    const setAutoWorker = vi.spyOn(automationApi, 'setAutoWorker').mockResolvedValue({ enabled: true })
    render(
      <AutomationCard
        data={snapshot({ autoRedis: false, redisManaged: false, autoWorker: false, localWorker: { enabled: false, running: false, pid: null, restarts: 0, capacity: 2, lastExitCode: null } })}
        connection={connection}
      />
    )
    expect(screen.getByText(/Automation is off/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Enable auto-worker/i }))
    await waitFor(() => expect(setAutoWorker).toHaveBeenCalledWith(connection, true))
    expect(await screen.findByText(/Auto-worker enabled/)).toBeInTheDocument()
  })
})
