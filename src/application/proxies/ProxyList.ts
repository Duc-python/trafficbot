import { readFile } from 'fs/promises';
import { proxySchema } from '../../domain/entities/SessionContract';
import type { ProxyProtocol } from '../../domain/control/ProxyContract';

export interface ParsedProxy {
  protocol: ProxyProtocol;
  /** Hostname without scheme or port. IPv6 literals keep their brackets. */
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export interface ProxyListParseResult {
  proxies: ParsedProxy[];
  invalidLines: number;
  duplicateLines: number;
}

export const MAX_PROXY_LIST_BYTES = 10 * 1024 * 1024;
const MAX_PROXY_LINE_LENGTH = 8192;
const SUPPORTED_PROTOCOLS: ProxyProtocol[] = ['http', 'https', 'socks5'];

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Parses one proxy list entry without ever including it in an error message.
 * Accepted forms: host:port, scheme://host:port, user:pass@host:port,
 * scheme://user:pass@host:port, host:port:user:pass and
 * scheme://host:port:user:pass (use percent-encoding for special characters).
 */
export function parseProxyLine(line: string): ParsedProxy | undefined {
  const value = line.replace(/^\uFEFF+/, '').trim();
  if (!value || value.startsWith('#') || value.length > MAX_PROXY_LINE_LENGTH) return undefined;

  let remainder = value;
  let explicitScheme: string | undefined;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(remainder);
  if (schemeMatch) {
    explicitScheme = schemeMatch[1].toLowerCase();
    remainder = schemeMatch[2];
  }
  if (!remainder || /[/?#\s]/.test(remainder)) return undefined;

  let username: string | undefined;
  let password: string | undefined;
  let hostPort = remainder;
  const at = remainder.lastIndexOf('@');
  if (at >= 0) {
    const userInfo = remainder.slice(0, at);
    hostPort = remainder.slice(at + 1);
    if (!userInfo || !hostPort) return undefined;
    const colon = userInfo.indexOf(':');
    if (colon <= 0) return undefined;
    const rawUser = userInfo.slice(0, colon);
    const rawPass = userInfo.slice(colon + 1);
    if (!rawUser || !rawPass) return undefined;
    username = safeDecode(rawUser);
    password = safeDecode(rawPass);
    if (username.length > 256 || password.length > 1024 || /[\r\n\0]/.test(username + password)) return undefined;
  }

  let host: string;
  let portRaw: string;
  if (hostPort.startsWith('[')) {
    const bracket = hostPort.indexOf(']');
    if (bracket < 0 || hostPort[bracket + 1] !== ':') return undefined;
    host = hostPort.slice(0, bracket + 1);
    portRaw = hostPort.slice(bracket + 2);
  } else {
    const colon = hostPort.lastIndexOf(':');
    if (colon <= 0) return undefined;
    const fields = hostPort.split(':');
    if (fields.length === 4 && !username) {
      // host:port:user:pass (common provider export format)
      const [formatHost, formatPort, rawUser, rawPass] = fields;
      if (!formatHost || !formatPort || !rawUser || !rawPass) return undefined;
      host = formatHost;
      portRaw = formatPort;
      username = safeDecode(rawUser);
      password = safeDecode(rawPass);
      if (username.length > 256 || password.length > 1024 || /[\r\n\0]/.test(username + password)) return undefined;
    } else {
      if (hostPort.indexOf(':') !== colon) return undefined;
      host = hostPort.slice(0, colon);
      portRaw = hostPort.slice(colon + 1);
    }
  }
  if (!/^\d{1,5}$/.test(portRaw)) return undefined;
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;

  const protocol = (explicitScheme || 'http') as ProxyProtocol;
  if (!SUPPORTED_PROTOCOLS.includes(protocol)) return undefined;

  const validated = proxySchema.safeParse({ host: `${protocol}://${host}`, port, username, password });
  if (!validated.success) return undefined;
  try {
    const parsed = new URL(`${protocol}://${host}`);
    if (!parsed.hostname || parsed.username || parsed.password || (parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash) return undefined;
    host = parsed.hostname.toLowerCase();
  } catch {
    return undefined;
  }
  return { protocol, host, port, username, password };
}

export function parseProxyList(text: string): ProxyListParseResult {
  const proxies: ParsedProxy[] = [];
  const seen = new Set<string>();
  let invalidLines = 0;
  let duplicateLines = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const parsed = parseProxyLine(rawLine);
    if (!parsed) {
      invalidLines++;
      continue;
    }
    const key = `${parsed.protocol}|${parsed.host}|${parsed.port}|${parsed.username ?? ''}|${parsed.password ?? ''}`;
    if (seen.has(key)) {
      duplicateLines++;
      continue;
    }
    seen.add(key);
    proxies.push(parsed);
  }
  return { proxies, invalidLines, duplicateLines };
}

export async function loadProxyFile(filePath: string, options: { maxBytes?: number } = {}): Promise<ProxyListParseResult & { truncated?: boolean }> {
  const maxBytes = options.maxBytes ?? MAX_PROXY_LIST_BYTES;
  const raw = await readFile(filePath);
  if (raw.byteLength > maxBytes) throw new Error(`Proxy list file exceeds ${maxBytes} bytes`);
  return parseProxyList(raw.toString('utf8'));
}
