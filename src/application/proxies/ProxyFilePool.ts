import { createHash } from 'crypto';
import { basename } from 'path';
import type { ProxyRecord } from '../../domain/control/ProxyContract';
import { Config } from '../../infrastructure/config/config';
import { logger } from '../../infrastructure/logging/logger';
import { loadProxyFile, ParsedProxy } from './ProxyList';
import { checkProxiesConcurrently, ProxyHealthCheckOptions } from './ProxyHealthChecker';

export interface ProxyHealthSummary {
  total: number;
  reachable: number;
  unreachable: number;
  durationMs: number;
}

export interface ProxyFilePoolOptions {
  filePath?: string;
  healthCheck?: boolean;
  timeoutMs?: number;
  concurrency?: number;
  check?: ProxyHealthCheckOptions['check'];
}

interface LoadedFilePool {
  filePath: string;
  records: ProxyRecord[];
  byId: Map<string, ProxyRecord>;
  passwords: Map<string, string>;
  invalidLines: number;
  duplicateLines: number;
  sweep?: Promise<ProxyHealthSummary>;
}

function stableProxyId(proxy: ParsedProxy): string {
  const digest = createHash('sha256')
    .update(`${proxy.protocol}|${proxy.host}|${proxy.port}|${proxy.username ?? ''}`)
    .digest('hex');
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export class ProxyFilePool {
  private loaded?: LoadedFilePool;
  private loading?: Promise<LoadedFilePool>;

  constructor(private options: ProxyFilePoolOptions = {}) {}

  get filePath(): string | undefined {
    const value = this.options.filePath ?? Config.PROXY_LIST_FILE;
    return value && value.trim() ? value.trim() : undefined;
  }

  isConfigured(): boolean {
    return !!this.filePath;
  }

  reset(): void {
    this.loaded = undefined;
    this.loading = undefined;
  }

  async records(): Promise<ProxyRecord[]> {
    const state = await this.ensureLoaded();
    return state.records;
  }

  has(id: string): boolean {
    return !!this.loaded?.byId.has(id);
  }

  passwordFor(id: string): string | undefined {
    return this.loaded?.passwords.get(id);
  }

  stats(): { configured: boolean; total: number; available: number; healthy: number; degraded: number; unknown: number; unavailable: number } {
    const records = this.loaded?.records ?? [];
    const count = (status: ProxyRecord['status']) => records.filter(record => record.status === status).length;
    return {
      configured: this.isConfigured(),
      total: records.length,
      available: records.filter(record => record.enabled && record.status !== 'unavailable').length,
      healthy: count('healthy'),
      degraded: count('degraded'),
      unknown: count('unknown'),
      unavailable: count('unavailable'),
    };
  }

  async healthCheck(): Promise<ProxyHealthSummary> {
    const state = await this.ensureLoaded();
    if (!state.sweep) state.sweep = this.runHealthCheck(state);
    return state.sweep;
  }

  private async runHealthCheck(state: LoadedFilePool): Promise<ProxyHealthSummary> {
    const startedAt = Date.now();
    const targets = state.records.map(record => ({ id: record.id, host: record.host, port: record.port }));
    const results = await checkProxiesConcurrently(targets, {
      timeoutMs: this.options.timeoutMs ?? Config.PROXY_HEALTH_TIMEOUT_MS,
      concurrency: this.options.concurrency ?? Config.PROXY_HEALTH_CONCURRENCY,
      check: this.options.check,
    });
    let reachable = 0;
    for (const result of results) {
      const record = state.byId.get(result.target.id);
      if (!record) continue;
      record.lastCheckedAt = new Date().toISOString();
      if (result.reachable) {
        reachable++;
        record.status = 'healthy';
        record.consecutiveFailures = 0;
        if (result.latencyMs !== undefined) record.latencyMs = result.latencyMs;
      } else {
        record.status = 'unavailable';
        record.consecutiveFailures++;
      }
    }
    const summary: ProxyHealthSummary = {
      total: targets.length,
      reachable,
      unreachable: targets.length - reachable,
      durationMs: Date.now() - startedAt,
    };
    logger.info('Proxy list health check completed', summary);
    return summary;
  }

  reportSuccess(id: string): boolean {
    const record = this.loaded?.byId.get(id);
    if (!record) return false;
    record.status = 'healthy';
    record.consecutiveFailures = 0;
    record.lastCheckedAt = new Date().toISOString();
    record.successRate = record.successRate !== undefined ? record.successRate * 0.9 + 0.1 : 1;
    return true;
  }

  reportFailure(id: string): boolean {
    const record = this.loaded?.byId.get(id);
    if (!record) return false;
    record.consecutiveFailures++;
    record.lastCheckedAt = new Date().toISOString();
    record.successRate = record.successRate !== undefined ? record.successRate * 0.9 : 0;
    if (record.consecutiveFailures >= 5) record.status = 'unavailable';
    else if (record.consecutiveFailures >= 2) record.status = 'degraded';
    return true;
  }

  /** Waits for the lazily started health sweep (useful for shutdown and tests). */
  async waitForHealthCheck(): Promise<ProxyHealthSummary | undefined> {
    return this.loaded?.sweep;
  }

  private async ensureLoaded(): Promise<LoadedFilePool> {
    if (this.loaded) return this.loaded;
    if (!this.loading) {
      this.loading = this.loadState().finally(() => { this.loading = undefined; });
    }
    return this.loading;
  }

  private async loadState(): Promise<LoadedFilePool> {
    const filePath = this.filePath;
    if (!filePath) throw new Error('Proxy list file is not configured');
    const parsed = await loadProxyFile(filePath);
    const records: ProxyRecord[] = [];
    const passwords = new Map<string, string>();
    for (const proxy of parsed.proxies) {
      const id = stableProxyId(proxy);
      const record: ProxyRecord = {
        id,
        protocol: proxy.protocol,
        host: proxy.host,
        port: proxy.port,
        username: proxy.username,
        enabled: true,
        status: 'unknown',
        consecutiveFailures: 0,
      };
      records.push(record);
      if (proxy.password !== undefined) passwords.set(id, proxy.password);
    }
    const state: LoadedFilePool = {
      filePath,
      records,
      byId: new Map(records.map(record => [record.id, record])),
      passwords,
      invalidLines: parsed.invalidLines,
      duplicateLines: parsed.duplicateLines,
    };
    // Avoid caching a partially initialized state if another caller awaits concurrently.
    this.loaded = state;
    logger.info('Proxy list loaded', {
      file: basename(filePath),
      proxies: records.length,
      invalidLines: parsed.invalidLines,
      duplicateLines: parsed.duplicateLines,
    });
    const healthCheckEnabled = this.options.healthCheck ?? Config.PROXY_HEALTHCHECK;
    if (healthCheckEnabled && records.length > 0) {
      state.sweep = this.runHealthCheck(state);
      void state.sweep.catch(error => logger.warn('Proxy list health check failed', { error: error instanceof Error ? error.message : 'unknown' }));
    }
    return state;
  }
}

export const proxyFilePool = new ProxyFilePool();
