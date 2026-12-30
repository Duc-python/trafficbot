import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { CampaignForm, Campaigns } from './Campaigns'
import { campaignApi, profileApi, proxyApi } from '../services/api'
import type { CampaignView, ProfileView, WorkerView } from '../types/control'
test('browser choices follow workers and an existing Android profile locks its device binding', async () => {
  const worker = { id: 'pixel', platform: 'android', architecture: 'arm64', runtime: 'device', browsers: [{ browser: 'chrome' }], capacity: 1, active: 0, health: 'healthy', heartbeatAt: null, device: { serial: 'pixel-1', type: 'physical' }, status: 'online', version: null, protocolVersion: null, compatibility: 'compatible', rollbackAvailable: false, rollbackVersion: null } as WorkerView
  vi.spyOn(profileApi, 'list').mockResolvedValue([{ key: 'pixel-profile', operatingSystem: 'android', browser: 'chrome', deviceSerial: 'pixel-1' } as ProfileView])
  vi.spyOn(proxyApi, 'list').mockResolvedValue([])
  render(<CampaignForm initial={{}} workers={[worker]} connection={{ baseUrl: 'http://127.0.0.1:4782', token: '', owned: false }} onSave={vi.fn()} onCancel={vi.fn()} busy={false} error="" />)
  expect(screen.getByLabelText('Browser')).toHaveTextContent('chrome')
  expect(screen.getByLabelText('Browser')).not.toHaveTextContent('safari')
  await waitFor(() => expect(screen.getByLabelText('Existing persistent profile')).toHaveTextContent('pixel-profile'))
  fireEvent.change(screen.getByLabelText('Existing persistent profile'), { target: { value: 'pixel-profile' } })
  expect(screen.getByLabelText('Operating system')).toBeDisabled()
  expect(screen.getByLabelText('Browser')).toBeDisabled()
  expect(screen.getByLabelText('Device')).toBeDisabled()
  expect(screen.getByLabelText('Device')).toHaveValue('pixel-1')
})
test('saves multiple targets, concurrency and a selected proxy pool', async () => {
  const id = 'bda6f878-b1d9-4f18-8d4f-3d08c1d00651'
  vi.spyOn(profileApi, 'list').mockResolvedValue([])
  vi.spyOn(proxyApi, 'list').mockResolvedValue([{ id, protocol: 'http', host: '127.0.0.1', port: 8080, enabled: true, status: 'healthy', consecutiveFailures: 0 }])
  const save = vi.fn()
  render(<CampaignForm initial={{ name: 'Test', url: 'http://localhost/one' }} workers={[]} connection={{ baseUrl: 'http://127.0.0.1:4782', token: '', owned: false }} onSave={save} onCancel={vi.fn()} busy={false} error="" />)
  fireEvent.change(screen.getByLabelText(/Target URLs/), { target: { value: 'http://localhost/one\nhttp://localhost/two' } })
  fireEvent.change(screen.getByLabelText('Concurrent sessions'), { target: { value: '2' } })
  fireEvent.change(screen.getByLabelText('Total sessions'), { target: { value: '4' } })
  fireEvent.change(screen.getByLabelText('Proxy selection'), { target: { value: 'pool' } })
  await waitFor(() => expect(screen.getByLabelText('Proxy pool')).toHaveTextContent('127.0.0.1'))
  const select = screen.getByLabelText('Proxy pool') as HTMLSelectElement
  select.options[0].selected = true; fireEvent.change(select)
  fireEvent.submit(screen.getByRole('button', { name: 'Save campaign' }).closest('form')!)
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ targets: ['http://localhost/one', 'http://localhost/two'], concurrency: 2, totalSessions: 4, proxyMode: 'pool', proxyIds: [id] }))
})
test('rejects non-HTTP targets before saving', () => {
  const save = vi.fn()
  render(<CampaignForm initial={{ name: 'Test', url: 'http://localhost/' }} workers={[]} connection={null} onSave={save} onCancel={vi.fn()} busy={false} error="" />)
  fireEvent.change(screen.getByLabelText(/Target URLs/), { target: { value: 'file:///private' } })
  fireEvent.submit(screen.getByRole('button', { name: 'Save campaign' }).closest('form')!)
  expect(save).not.toHaveBeenCalled(); expect(screen.getByRole('alert')).toHaveTextContent('HTTP(S)')
})
test('keeps keyboard focus inside the editor and supports Escape', () => {
  const cancel = vi.fn()
  render(<CampaignForm initial={{ name: 'Test', url: 'http://localhost/' }} workers={[]} connection={null} onSave={vi.fn()} onCancel={cancel} busy={false} error="" />)
  expect(screen.getByLabelText(/Campaign name/)).toHaveFocus()
  const last = screen.getByRole('button', { name: /Save & run/ })
  last.focus(); fireEvent.keyDown(last, { key: 'Tab' })
  expect(screen.getAllByRole('button', { name: 'Cancel' })[0]).toHaveFocus()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(cancel).toHaveBeenCalledTimes(1)
})

test('new campaign auto-selects the only enabled proxy pool and Save & run requests immediate start', async () => {
  const id = 'p-only'
  vi.spyOn(profileApi, 'list').mockResolvedValue([])
  vi.spyOn(proxyApi, 'list').mockResolvedValue([
    { id, name: 'Solo', protocol: 'http', host: '127.0.0.1', port: 8080, enabled: true, status: 'healthy', consecutiveFailures: 0 },
    { id: 'p-off', protocol: 'http', host: '127.0.0.1', port: 8081, enabled: false, status: 'healthy', consecutiveFailures: 0 },
  ])
  const save = vi.fn()
  const connection = { baseUrl: 'http://localhost:4782', token: 'fixture-secret', owned: false }
  render(<CampaignForm initial={{}} workers={[]} connection={connection} onSave={save} onCancel={vi.fn()} busy={false} error="" />)
  await waitFor(() => expect(screen.getByLabelText('Proxy selection')).toHaveValue('pool'))
  const pool = screen.getByLabelText('Proxy pool') as HTMLSelectElement
  expect(Array.from(pool.selectedOptions).map(o => o.value)).toEqual([id])
  expect(screen.getByText(/Selected automatically/)).toBeInTheDocument()

  fireEvent.change(screen.getByLabelText(/Campaign name/), { target: { value: 'One click' } })
  fireEvent.change(screen.getByLabelText(/Target URLs/), { target: { value: 'https://example.com/landing' } })
  fireEvent.click(screen.getByRole('button', { name: /Save & run/ }))
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    name: 'One click', url: 'https://example.com/landing', targets: ['https://example.com/landing'],
    proxyMode: 'pool', proxyIds: [id],
  }), true)
})

test('large proxy pools save all-enabled selection without enumerating proxy IDs', async () => {
  const proxies = Array.from({ length: 150 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    protocol: 'http' as const, host: `10.0.0.${index % 250 + 1}`, port: 8080,
    enabled: true, status: 'healthy', consecutiveFailures: 0,
  }))
  vi.spyOn(profileApi, 'list').mockResolvedValue([])
  vi.spyOn(proxyApi, 'list').mockResolvedValue(proxies)
  const save = vi.fn()
  render(<CampaignForm initial={{ name: 'Large', url: 'http://localhost/one' }} workers={[]} connection={{ baseUrl: 'http://127.0.0.1:4782', token: '', owned: false }} onSave={save} onCancel={vi.fn()} busy={false} error="" />)
  fireEvent.change(screen.getByLabelText('Proxy selection'), { target: { value: 'pool-all' } })
  await waitFor(() => expect(screen.getByText(/Proxy pool · 150 enabled/)).toBeInTheDocument())
  expect(screen.queryByLabelText('Proxy pool')).not.toBeInTheDocument()
  fireEvent.submit(screen.getByRole('button', { name: 'Save campaign' }).closest('form')!)
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ proxyMode: 'pool', proxySelection: 'all-enabled' }))
  const payload = save.mock.calls[0][0]
  expect(payload.proxyIds).toBeUndefined()
  expect(JSON.stringify(payload)).not.toContain('00000000-0000-4000-8000-')
})

test('restores the latest draft from localStorage without storing tokens', () => {
  const connection = { baseUrl: 'http://localhost:4782', token: 'fixture-secret-token', owned: false }
  vi.spyOn(profileApi, 'list').mockResolvedValue([])
  vi.spyOn(proxyApi, 'list').mockResolvedValue([])
  const first = render(<CampaignForm initial={{}} workers={[]} connection={connection} onSave={vi.fn()} onCancel={vi.fn()} busy={false} error="" />)
  fireEvent.change(screen.getByLabelText(/Campaign name/), { target: { value: 'Draft name' } })
  fireEvent.change(screen.getByLabelText(/Target URLs/), { target: { value: 'https://example.com/draft' } })
  const raw = localStorage.getItem('trafficbot_campaign_draft_v1')
  expect(raw).toContain('https://example.com/draft')
  expect(raw).not.toContain('fixture-secret-token')
  first.unmount()

  render(<CampaignForm initial={{}} workers={[]} connection={connection} onSave={vi.fn()} onCancel={vi.fn()} busy={false} error="" />)
  expect(screen.getByLabelText(/Campaign name/)).toHaveValue('Draft name')
  expect(screen.getByLabelText(/Target URLs/)).toHaveValue('https://example.com/draft')
})

test('lists campaigns from API and supports status actions and pause-all', async () => {
  const campaign: CampaignView = {
    id: 'c1', name: 'US organic', url: 'http://localhost/landing', targets: ['http://localhost/landing'],
    status: 'active', durationMinutes: 3, intensity: 'medium', behaviorModel: 'generic', persistent: false,
    proxyMode: 'direct', concurrency: 2, schedule: { mode: 'immediate' },
    stats: { totalQueued: 0, totalCompleted: 4, totalFailed: 1, lastRunAt: null },
    createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z',
  }
  const list = vi.spyOn(campaignApi, 'list').mockResolvedValue([campaign])
  const setStatus = vi.spyOn(campaignApi, 'setStatus').mockResolvedValue({ ...campaign, status: 'paused' })
  const pauseAll = vi.spyOn(campaignApi, 'pauseAll').mockResolvedValue({ status: 'paused' })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const connection = { baseUrl: 'http://localhost:4782', token: 'fixture', owned: false }
  render(<Campaigns connection={connection} workers={[]} />)
  expect(await screen.findByText('US organic')).toBeInTheDocument()
  expect(screen.getByText('http://localhost/landing')).toBeInTheDocument()
  expect(list).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /Pause all/i }))
  await waitFor(() => expect(pauseAll).toHaveBeenCalledWith(connection))
  fireEvent.click(screen.getByTitle('Pause'))
  await waitFor(() => expect(setStatus).toHaveBeenCalledWith(connection, 'c1', 'paused'))
})
