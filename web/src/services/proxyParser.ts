import type { ProxyCreateDto, ProxyProtocol } from '../types/control'

export interface ProxyParseResult {
  valid: ProxyCreateDto[]
  invalidCount: number
}

const PROTOCOLS: ProxyProtocol[] = ['http', 'https', 'socks5']

function parsePort(raw: string | undefined): number | null {
  if (!raw || !/^\d{1,5}$/.test(raw)) return null
  const port = Number(raw)
  return port >= 1 && port <= 65535 ? port : null
}

/**
 * Parse pasted proxy lines. Supported formats (one per line):
 *   host:port
 *   host:port:user:pass
 *   user:pass@host:port
 *   scheme://host:port
 *   scheme://user:pass@host:port
 */
export function parseProxyLines(text: string): ProxyParseResult {
  const valid: ProxyCreateDto[] = []
  let invalidCount = 0

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    let rest = line
    let protocol: ProxyProtocol = 'http'

    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(rest)
    if (scheme) {
      const candidate = scheme[1].toLowerCase() as ProxyProtocol
      if (!PROTOCOLS.includes(candidate)) { invalidCount++; continue }
      protocol = candidate
      rest = rest.slice(scheme[0].length)
    }

    let username = ''
    let password = ''
    let host = ''
    let portRaw: string | undefined

    const at = rest.lastIndexOf('@')
    if (at >= 0) {
      const userinfo = rest.slice(0, at)
      const hostport = rest.slice(at + 1)
      const colon = userinfo.indexOf(':')
      username = colon >= 0 ? userinfo.slice(0, colon) : userinfo
      password = colon >= 0 ? userinfo.slice(colon + 1) : ''
      const hostParts = hostport.split(':')
      if (hostParts.length !== 2) { invalidCount++; continue }
      host = hostParts[0]
      portRaw = hostParts[1]
    } else {
      const parts = rest.split(':')
      if (parts.length === 2) {
        host = parts[0]
        portRaw = parts[1]
      } else if (parts.length === 4) {
        // host:port:user:pass
        host = parts[0]
        portRaw = parts[1]
        username = parts[2]
        password = parts[3]
      } else {
        invalidCount++
        continue
      }
    }

    const port = parsePort(portRaw)
    if (!host || /\s/.test(host) || port === null) { invalidCount++; continue }

    valid.push({
      protocol,
      host,
      port,
      username: username || undefined,
      password: password || undefined,
    })
  }

  return { valid, invalidCount }
}
