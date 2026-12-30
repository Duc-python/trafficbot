import { existsSync } from 'fs';
import { stat } from 'fs/promises';
import { homedir } from 'os';
import { resolve } from 'path';
import { loadProxyFile, MAX_PROXY_LIST_BYTES, type ParsedProxy } from '../../application/proxies/ProxyList';
import type { ProxyProtocol, ProxyRecord } from '../../domain/control/ProxyContract';
import { defaultProxyImportCandidates } from './AutomationConfig';

export interface ProxyImportResult {
  imported: number;
  skipped: number;
  total: number;
  source: string;
}

export interface ProxyImportStore {
  list(): Promise<Array<Pick<ProxyRecord, 'protocol' | 'host' | 'port' | 'username'>>>;
  add(record: {
    name?: string;
    protocol: ProxyProtocol;
    host: string;
    port: number;
    username?: string;
    password?: string;
    enabled: boolean;
    status: 'unknown';
    consecutiveFailures: number;
  }): Promise<unknown>;
}

export interface ProxyImportLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

export class ProxyImportError extends Error {}

const MAX_PATH_LENGTH = 1024;
const ADD_CONCURRENCY = 16;

function proxyKey(proxy: Pick<ParsedProxy, 'protocol' | 'host' | 'port' | 'username'>): string {
  return `${proxy.protocol}|${proxy.host.toLowerCase()}|${proxy.port}|${proxy.username ?? ''}`;
}

/**
 * Locate the proxy import file: explicit PROXY_IMPORT_FILE wins (a missing
 * explicit path returns null without fallback), otherwise probe Desktop and
 * OneDrive-redirected Desktop locations in deterministic order.
 */
export function discoverProxyImportFile(
  options: { env?: NodeJS.ProcessEnv; homeDirectory?: string; exists?: (path: string) => boolean } = {},
): string | null {
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const explicit = env.PROXY_IMPORT_FILE?.trim();
  if (explicit) {
    const candidate = resolve(explicit);
    return exists(candidate) ? candidate : null;
  }
  for (const candidate of defaultProxyImportCandidates(env, options.homeDirectory ?? homedir())) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * Validates an authenticated API-supplied path before any file is opened.
 * Only regular local files are accepted: URLs, UNC paths and directories are rejected.
 */
export async function validateProxyImportFile(input: unknown, options: { maxBytes?: number } = {}): Promise<string> {
  if (typeof input !== 'string') throw new ProxyImportError('Invalid proxy file path');
  const raw = input.trim();
  if (!raw || raw.length > MAX_PATH_LENGTH || raw.includes('\0')) throw new ProxyImportError('Invalid proxy file path');
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) || raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new ProxyImportError('Proxy file must be a local file path');
  }
  const filePath = resolve(raw);
  let info;
  try { info = await stat(filePath); } catch { throw new ProxyImportError('Proxy file not found'); }
  if (!info.isFile()) throw new ProxyImportError('Proxy file not found');
  if (info.size > (options.maxBytes ?? MAX_PROXY_LIST_BYTES)) throw new ProxyImportError('Proxy file exceeds the size limit');
  return filePath;
}

async function addWithConcurrency(proxies: ParsedProxy[], store: ProxyImportStore): Promise<number> {
  let next = 0;
  let imported = 0;
  async function worker(): Promise<void> {
    while (next < proxies.length) {
      const proxy = proxies[next++];
      try {
        await store.add({
          name: 'default',
          protocol: proxy.protocol,
          host: proxy.host,
          port: proxy.port,
          username: proxy.username,
          password: proxy.password,
          enabled: true,
          status: 'unknown',
          consecutiveFailures: 0,
        });
        imported++;
      } catch {
        // A single failed write must not abort the remaining imports or leak credentials.
      }
    }
  }
  const workers = Math.min(ADD_CONCURRENCY, proxies.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return imported;
}

/**
 * Parses and merges a local proxy list into the proxy store. Duplicate entries
 * (within the file or already in the store) and malformed lines are skipped.
 * Logs only aggregate counts and the file path; proxy credentials are never logged.
 */
export async function importProxiesFromFile(
  filePath: string,
  options: { store: ProxyImportStore; maxBytes?: number; log?: ProxyImportLogger },
): Promise<ProxyImportResult> {
  const maxBytes = options.maxBytes ?? MAX_PROXY_LIST_BYTES;
  const validated = await validateProxyImportFile(filePath, { maxBytes });
  const parsed = await loadProxyFile(validated, { maxBytes });
  const existing = await options.store.list();
  const existingKeys = new Set(existing.map(proxyKey));
  const candidates = parsed.proxies.filter(proxy => !existingKeys.has(proxyKey(proxy)));
  for (const proxy of candidates) existingKeys.add(proxyKey(proxy));
  const imported = await addWithConcurrency(candidates, options.store);
  const total = parsed.proxies.length + parsed.invalidLines + parsed.duplicateLines;
  const result: ProxyImportResult = { imported, skipped: total - imported, total, source: validated };
  options.log?.info('Local proxy import finished', { ...result });
  return result;
}
