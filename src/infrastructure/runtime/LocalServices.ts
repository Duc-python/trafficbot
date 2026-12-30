import { spawn as nodeSpawn, type ChildProcess } from 'child_process';
import { existsSync, readdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import IORedis from 'ioredis';
import type { SystemAutomationStatus, ProxyImportAutomationStatus, LocalWorkerAutomationStatus } from '../../domain/control/ControlContract';
import { proxyStore } from '../../application/proxies/ProxyStore';
import { resolveAutomationConfig, type AutomationConfig } from './AutomationConfig';
import { WorkerSupervisor, type WorkerSupervisorLogger } from './WorkerSupervisor';
import { discoverProxyImportFile, importProxiesFromFile, ProxyImportError, type ProxyImportResult, type ProxyImportStore } from './ProxyImporter';
import { logger } from '../logging/logger';
import { homedir } from 'os';

export interface LocalRedisTarget {
  host: string;
  port: number;
  bindHost: string;
  hasAuth: boolean;
}

export interface LocalServicesOptions {
  env?: NodeJS.ProcessEnv;
  argv?: string[];
  homeDirectory?: string;
  rootDir?: string;
  mainPath?: string;
  webDist?: string;
  store?: ProxyImportStore;
  supervisor?: WorkerSupervisor;
  ping?: (redisUrl: string, timeoutMs?: number) => Promise<boolean>;
  spawnRedis?: typeof nodeSpawn;
  spawnOpen?: typeof nodeSpawn;
  spawnWorker?: typeof nodeSpawn;
  hostname?: string;
  removeWorker?: (workerId: string) => Promise<void> | void;
  exists?: (path: string) => boolean;
  log?: WorkerSupervisorLogger;
  redisReadyTimeoutMs?: number;
  maxProxyBytes?: number;
}

export function parseLocalRedisUrl(redisUrl: string): LocalRedisTarget | null {
  try {
    const url = new URL(redisUrl);
    if (url.protocol !== 'redis:') return null;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return null;
    const port = url.port ? Number(url.port) : 6379;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return {
      host,
      port,
      bindHost: host === '::1' ? '::1' : '127.0.0.1',
      hasAuth: !!url.username || !!url.password,
    };
  } catch {
    return null;
  }
}

export function findRedisServerPath(
  options: {
    env?: NodeJS.ProcessEnv;
    homeDirectory?: string;
    platform?: NodeJS.Platform;
    exists?: (path: string) => boolean;
  } = {},
): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const executable = platform === 'win32' ? 'redis-server.exe' : 'redis-server';

  const explicit = env.REDIS_SERVER_PATH?.trim();
  if (explicit) {
    const candidate = resolve(explicit);
    if (exists(candidate)) return candidate;
  }

  const separator = platform === 'win32' ? ';' : ':';
  for (const directory of (env.PATH || '').split(separator)) {
    if (!directory.trim()) continue;
    const candidate = join(directory.trim(), executable);
    if (exists(candidate)) return candidate;
  }

  const portableRoot = join(options.homeDirectory ?? homedir(), 'tools', 'redis');
  const direct = join(portableRoot, executable);
  if (exists(direct)) return direct;
  let entries: string[] = [];
  try {
    entries = readdirSync(portableRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
      .reverse();
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const candidate = join(portableRoot, entry, executable);
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

export function spawnDetachedRedis(
  serverPath: string,
  target: Pick<LocalRedisTarget, 'bindHost' | 'port'>,
  options: { spawnFn?: typeof nodeSpawn; onError?: (message: string) => void } = {},
): number | undefined {
  const spawnFn = options.spawnFn ?? nodeSpawn;
  const args = [
    '--bind', target.bindHost,
    '--port', String(target.port),
    '--save', '',
    '--appendonly', 'no',
    '--protected-mode', 'yes',
  ];
  const child = spawnFn(serverPath, args, {
    cwd: dirname(serverPath),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', error => options.onError?.(error instanceof Error ? error.message : 'spawn failed'));
  child.unref();
  return child.pid;
}

export async function pingRedis(redisUrl: string, timeoutMs = 1500): Promise<boolean> {
  const client = new IORedis(redisUrl, {
    lazyConnect: true,
    connectTimeout: timeoutMs,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
    reconnectOnError: () => false,
    enableOfflineQueue: false,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    return (await client.ping()) === 'PONG';
  } catch {
    return false;
  } finally {
    client.disconnect();
  }
}

export function buildBrowserOpenCommand(url: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'cmd', args: ['/c', 'start', '', url] };
  if (platform === 'darwin') return { command: 'open', args: [url] };
  return { command: 'xdg-open', args: [url] };
}

export function openDashboardBrowser(
  url: string,
  indexFile: string,
  options: { platform?: NodeJS.Platform; spawnFn?: typeof nodeSpawn; exists?: (path: string) => boolean } = {},
): boolean {
  const exists = options.exists ?? existsSync;
  if (!exists(indexFile)) return false;
  const { command, args } = buildBrowserOpenCommand(url, options.platform ?? process.platform);
  const spawnFn = options.spawnFn ?? nodeSpawn;
  try {
    const child = spawnFn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Owns controller-side local automation: optional detached Redis startup,
 * supervised local worker, one-shot proxy import and dashboard browser opening.
 */
export class LocalServices {
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDirectory: string;
  private readonly config: AutomationConfig;
  private readonly rootDir: string;
  private readonly mainPath: string;
  private readonly webDist: string;
  private readonly store: ProxyImportStore;
  private readonly supervisor: WorkerSupervisor;
  private readonly pingFn: (redisUrl: string, timeoutMs?: number) => Promise<boolean>;
  private readonly spawnRedis: typeof nodeSpawn;
  private readonly spawnOpen: typeof nodeSpawn;
  private readonly exists: (path: string) => boolean;
  private readonly log: WorkerSupervisorLogger;
  private readonly redisReadyTimeoutMs: number;
  private readonly maxProxyBytes?: number;
  private redisManaged = false;
  private proxyState: Omit<ProxyImportAutomationStatus, 'enabled'> = { file: null, imported: 0, skipped: 0, total: 0, at: null };
  private importTask?: Promise<void>;
  private stopped = false;

  constructor(options: LocalServicesOptions = {}) {
    this.env = options.env ?? process.env;
    this.homeDirectory = options.homeDirectory ?? homedir();
    this.config = resolveAutomationConfig(this.env, options.argv ?? [], this.homeDirectory);
    this.rootDir = options.rootDir ?? process.cwd();
    this.mainPath = options.mainPath ?? resolve(this.rootDir, 'dist', 'main.js');
    this.webDist = options.webDist ?? join(this.rootDir, 'web', 'dist');
    this.store = options.store ?? proxyStore;
    this.pingFn = options.ping ?? pingRedis;
    this.spawnRedis = options.spawnRedis ?? nodeSpawn;
    this.spawnOpen = options.spawnOpen ?? nodeSpawn;
    this.exists = options.exists ?? existsSync;
    this.log = options.log ?? {
      info: (message, meta) => logger.info(message, meta),
      warn: (message, meta) => logger.warn(message, meta),
    };
    this.redisReadyTimeoutMs = options.redisReadyTimeoutMs ?? 5000;
    this.maxProxyBytes = options.maxProxyBytes;
    this.supervisor = options.supervisor ?? new WorkerSupervisor({
      mainPath: this.mainPath,
      capacity: this.config.workerCapacity,
      enabled: this.config.autoWorker,
      env: this.env,
      exists: this.exists,
      spawnFn: options.spawnWorker,
      hostname: options.hostname,
      removeWorker: options.removeWorker,
      log: this.log,
    });
  }

  get configuration(): Readonly<AutomationConfig> {
    return this.config;
  }

  get localWorkerPid(): number | null {
    return this.supervisor.status().pid;
  }

  get automation(): SystemAutomationStatus {
    const localWorker: LocalWorkerAutomationStatus = this.supervisor.status();
    return {
      autoRedis: this.config.autoRedis,
      redisManaged: this.redisManaged,
      autoWorker: localWorker.enabled,
      localWorker,
      proxyImport: { enabled: this.config.autoImportProxies, ...this.proxyState },
      browserOpen: this.config.autoOpenBrowser,
    };
  }

  /** Toggle the supervised local worker at runtime without changing env defaults. */
  async setAutoWorker(enabled: boolean): Promise<boolean> {
    if (this.stopped) throw new Error('Controller is stopping');
    if (enabled) this.supervisor.enable();
    else await this.supervisor.pause();
    return this.supervisor.status().enabled;
  }

  /** Record the latest proxy import (auto or manual API) for system.automation. */
  recordProxyImport(result: ProxyImportResult): void {
    this.proxyState = {
      file: result.source,
      imported: result.imported,
      skipped: result.skipped,
      total: result.total,
      at: new Date().toISOString(),
    };
  }

  /**
   * Ensures a local Redis is reachable before the controller connects. If Redis
   * is absent and the URL is loopback, a detached (non-persistent) server is
   * started and left running after controller shutdown.
   */
  async startRedis(): Promise<void> {
    const redisUrl = this.env.REDIS_URL || 'redis://127.0.0.1:6379';
    if (await this.pingFn(redisUrl, 1500)) return;
    if (this.stopped) return;
    if (!this.config.autoRedis) {
      this.log.warn('Redis is unreachable and AUTO_START_REDIS is disabled');
      return;
    }
    const target = parseLocalRedisUrl(redisUrl);
    if (!target) {
      this.log.warn('Redis is unreachable; automatic startup only supports loopback redis:// URLs');
      return;
    }
    if (target.hasAuth) {
      this.log.warn('Redis is unreachable and REDIS_URL contains credentials; automatic local Redis startup skipped');
      return;
    }
    const serverPath = findRedisServerPath({ env: this.env, homeDirectory: this.homeDirectory, exists: this.exists });
    if (!serverPath) {
      this.log.warn('Redis is unreachable and no local redis-server executable was found; set REDIS_SERVER_PATH or start Redis manually');
      return;
    }
    this.log.info('Redis is unreachable; starting local Redis', { host: target.host, port: target.port });
    try {
      spawnDetachedRedis(serverPath, target, {
        spawnFn: this.spawnRedis,
        onError: message => this.log.warn('Failed to launch local Redis', { error: message }),
      });
    } catch (error) {
      this.log.warn('Failed to launch local Redis', { error: error instanceof Error ? error.message : 'spawn failed' });
      return;
    }
    const deadline = Date.now() + this.redisReadyTimeoutMs;
    while (!this.stopped) {
      const remaining = Math.max(100, deadline - Date.now());
      if (await this.pingFn(redisUrl, Math.min(1000, remaining))) {
        this.redisManaged = true;
        this.log.info('Local Redis is ready', { host: target.host, port: target.port });
        return;
      }
      if (Date.now() >= deadline) break;
      await new Promise(resolvePromise => setTimeout(resolvePromise, 250));
    }
    if (!this.stopped) this.log.warn('Local Redis did not become ready in time; the controller will keep retrying its connection');
  }

  /** Starts worker supervision, one-shot proxy import and optional browser open. */
  async start(port: number): Promise<void> {
    if (this.stopped) return;
    this.supervisor.start();
    if (this.config.autoOpenBrowser) {
      const url = `http://127.0.0.1:${port}/`;
      const indexFile = join(this.webDist, 'index.html');
      if (this.exists(indexFile)) {
        const opened = openDashboardBrowser(url, indexFile, { spawnFn: this.spawnOpen, exists: this.exists });
        if (opened) this.log.info('Opened the dashboard in the default browser', { url });
        else this.log.warn('Could not launch the default browser for the dashboard', { url });
      } else {
        this.log.warn('Browser auto-open skipped because web/dist/index.html is missing', { webDist: this.webDist });
      }
    }
    if (this.config.autoImportProxies) {
      this.importTask = this.runAutoProxyImport();
    }
  }

  private async runAutoProxyImport(): Promise<void> {
    try {
      const file = discoverProxyImportFile({ env: this.env, homeDirectory: this.homeDirectory, exists: this.exists });
      if (!file) {
        if (this.config.proxyImportFile) {
          this.log.warn('Configured proxy import file was not found', { source: resolve(this.config.proxyImportFile) });
        }
        return;
      }
      const result: ProxyImportResult = await importProxiesFromFile(file, {
        store: this.store,
        maxBytes: this.maxProxyBytes,
        log: this.log,
      });
      this.recordProxyImport(result);
    } catch (error) {
      this.log.warn('Automatic proxy import failed', {
        error: error instanceof ProxyImportError ? error.message : 'unexpected error',
      });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.supervisor.stop();
    if (this.importTask) {
      await this.importTask.catch(() => undefined);
      this.importTask = undefined;
    }
  }
}

// Re-exported for callers that only need the spawn helper type.
export type { ChildProcess };
