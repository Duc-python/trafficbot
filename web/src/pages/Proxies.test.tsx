import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { BulkImportModal, Proxies } from './Proxies'
import { parseProxyLines } from '../services/proxyParser'
import { ApiError, proxyApi } from '../services/api'

const connection = { baseUrl: 'http://localhost:4782', token: 'fixture', owned: false }

describe('parseProxyLines', () => {
  test('parses host:port, host:port:user:pass, user:pass@host:port and scheme URLs', () => {
    const text = [
      '1.2.3.4:8080',
      '5.6.7.8:3128:alice:secret',
      'bob:pw@9.10.11.12:1080',
      'socks5://carol:p@ss@10.0.0.1:1080',
      'https://proxy.example.com:443',
      '',
      '# comment',
    ].join('\n')
    const result = parseProxyLines(text)
    expect(result.invalidCount).toBe(0)
    expect(result.valid).toEqual([
      { protocol: 'http', host: '1.2.3.4', port: 8080, username: undefined, password: undefined },
      { protocol: 'http', host: '5.6.7.8', port: 3128, username: 'alice', password: 'secret' },
      { protocol: 'http', host: '9.10.11.12', port: 1080, username: 'bob', password: 'pw' },
      { protocol: 'socks5', host: '10.0.0.1', port: 1080, username: 'carol', password: 'p@ss' },
      { protocol: 'https', host: 'proxy.example.com', port: 443, username: undefined, password: undefined },
    ])
  })

  test('counts malformed lines and rejects unsupported protocols or invalid ports', () => {
    const result = parseProxyLines([
      'not-a-proxy',
      'host:99999',
      'host:abc',
      'ftp://host:21',
      'host:8080:onlythree',
    ].join('\n'))
    expect(result.valid).toHaveLength(0)
    expect(result.invalidCount).toBe(5)
  })
})

describe('BulkImportModal', () => {
  test('previews parsed proxies and posts mapped array to /api/proxies/bulk', async () => {
    const bulk = vi.spyOn(proxyApi, 'bulkCreate').mockResolvedValue({ added: 2 })
    const onClose = vi.fn()
    render(<BulkImportModal connection={connection} onClose={onClose} />)
    fireEvent.change(screen.getByLabelText('Paste proxy list'), {
      target: { value: '1.2.3.4:8080\nuser:pass@5.6.7.8:3128\nbroken-line' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(screen.getByText(/valid proxies found/)).toBeInTheDocument()
    expect(screen.getByText(/could not be parsed/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(bulk).toHaveBeenCalledWith(connection, [
      { protocol: 'http', host: '1.2.3.4', port: 8080, username: undefined, password: undefined },
      { protocol: 'http', host: '5.6.7.8', port: 3128, username: 'user', password: 'pass' },
    ]))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Proxies proxy.txt import', () => {
  test('calls import-local, refreshes the list and shows source/count summary', async () => {
    const list = vi.spyOn(proxyApi, 'list').mockResolvedValue([])
    const importLocal = vi.spyOn(proxyApi, 'importLocal').mockResolvedValue({
      imported: 2, skipped: 1, total: 3, source: 'C:\\Users\\demo\\Desktop\\proxy.txt',
    })
    render(<Proxies connection={connection} />)
    await waitFor(() => expect(list).toHaveBeenCalled())
    fireEvent.click(screen.getAllByRole('button', { name: /Import from proxy\.txt/i })[0])
    await waitFor(() => expect(importLocal).toHaveBeenCalledWith(connection))
    expect(await screen.findByText(/Imported 2 proxies/)).toBeInTheDocument()
    expect(screen.getByText(/Last proxy\.txt import: 2 imported, 1 skipped, 3 total/)).toBeInTheDocument()
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  test('opens the manual bulk import modal with guidance when import-local returns 404', async () => {
    const list = vi.spyOn(proxyApi, 'list').mockResolvedValue([])
    vi.spyOn(proxyApi, 'importLocal').mockRejectedValue(new ApiError('HTTP 404', 404))
    render(<Proxies connection={connection} />)
    await waitFor(() => expect(list).toHaveBeenCalled())
    fireEvent.click(screen.getAllByRole('button', { name: /Import from proxy\.txt/i })[0])
    expect(await screen.findByText('Bulk Import Proxies')).toBeInTheDocument()
    expect(screen.getByText(/does not support automatic proxy\.txt import/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Paste proxy list')).toBeInTheDocument()
  })
})
