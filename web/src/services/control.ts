import type { ControlSnapshot } from '../types/control'

export interface Connection {
  baseUrl: string
  token: string
  owned: boolean
}

export const TOKEN_STORAGE_KEY = 'trafficbot-control-token'

export class UnauthorizedError extends Error {
  constructor(message = 'Control token was rejected (401)') {
    super(message)
    this.name = 'UnauthorizedError'
  }
}

export function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

export function sameOriginBaseUrl(): string {
  return window.location.origin
}

export function authHeaders(connection: Connection): Record<string, string> {
  return connection.token ? { Authorization: `Bearer ${connection.token}` } : {}
}

/** Same-origin dashboard; with no stored token the HttpOnly session cookie authenticates requests. */
export function loadConnection(): Connection {
  let token = ''
  try { token = localStorage.getItem(TOKEN_STORAGE_KEY) || '' } catch { token = '' }
  return { baseUrl: sameOriginBaseUrl(), token, owned: false }
}

export function saveConnectionToken(token: string): Connection {
  const connection: Connection = { baseUrl: sameOriginBaseUrl(), token: token.trim(), owned: false }
  localStorage.setItem(TOKEN_STORAGE_KEY, connection.token)
  return connection
}

export function clearStoredToken(): void {
  try { localStorage.removeItem(TOKEN_STORAGE_KEY) } catch { /* storage unavailable */ }
}

export async function snapshot(connection: Connection): Promise<ControlSnapshot> {
  const response = await fetch(`${connection.baseUrl}/api/snapshot`, {
    headers: authHeaders(connection),
    credentials: 'include',
    signal: timeoutSignal(5000),
    cache: 'no-store',
  })
  if (response.status === 401) throw new UnauthorizedError()
  if (!response.ok) throw new Error(`Controller unavailable (${response.status})`)
  const data = await response.json() as ControlSnapshot
  if (data.system?.application !== 'trafficbot' || data.system.apiVersion !== 1) throw new Error('Incompatible controller')
  return data
}
