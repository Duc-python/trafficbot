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
  aborted?: boolean;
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
  revisions: Map<string, number>;
  sweep?: Promise<ProxyHealthSummary>;
  lastSummary?: ProxyHealthSummary;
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
  private sweepController?: AbortController;

  constructor(private options: ProxyFilePoolOptions = {}) {}

  get filePath(): string | undefined {
    const value = this.options.filePath ?? Config.PROXY_LIST_FILE;
    return value && value.trim() ? value.trim() : undefined;
  }

  isConfigured(): boolean {
    return !!this.filePath;
  }

  healthCheckEnabled(): boolean {
    return this.options.healthCheck ?? Config.PROXY_HEALTHCHECK;
  }

  /** Cancels an in-flight sweep without marking records unavailable. */
  abortHealthCheck(): void {
    this.sweepController?.abort();
    this.sweepController = undefined;
  }

  reset(): void {
    this.abortHealthCheck();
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

  private touch(state: LoadedFilePool, id: string): void {
    state.revisions.set(id, (state.revisions.get(id) ?? 0) + 1);
  }

  private startSweep(state: LoadedFilePool): Promise<ProxyHealthSummary> {
    if (state.sweep) return state.sweep;
    const controller = new AbortController();
    this.sweepController = controller;
    const sweep = this.runHealthCheck(state, controller.signal)
      .then(summary => { state.lastSummary = summary; return summary; })
      .finally(() => {
        if (state.sweep === sweep) state.sweep = undefined;
        if (this.sweepController === controller) this.sweepController = undefined;
      });
    state.sweep = sweep;
    return sweep;
  }

  /** Runs a fresh sweep when the previous one has settled; concurrent callers share the in-flight sweep. */
  async healthCheck(): Promise<ProxyHealthSummary> {
    const state = await this.ensureLoaded();
    return this.startSweep(state);
  }

  private async runHealthCheck(state: LoadedFilePool, signal: AbortSignal): Promise<ProxyHealthSummary> {
    const startedAt = Date.now();
    // Snapshot per-proxy revisions so a live session update made during the
    // sweep is never overwritten by a stale probe result.
    const startedRevisions = new Map(state.records.map(record => [record.id, state.revisions.get(record.id) ?? 0]));
    const targets = state.records.map(record => ({ id: record.id, host: record.host, port: record.port }));
    const results = await checkProxiesConcurrently(targets, {
      timeoutMs: this.options.timeoutMs ?? Config.PROXY_HEALTH_TIMEOUT_MS,
      concurrency: this.options.concurrency ?? Config.PROXY_HEALTH_CONCURRENCY,
      check: this.options.check,
      signal,
    });
    if (signal.aborted) {
      return {
        total: targets.length,
        reachable: 0,
        unreachable: 0,
        durationMs: Date.now() - startedAt,
        aborted: true,
      };
    }
    let reachable = 0;
    for (const result of results) {
      if (result.reachable) reachable++;
      const record = state.byId.get(result.target.id);
      if (!record) continue;
      if ((state.revisions.get(record.id) ?? 0) !== startedRevisions.get(record.id)) continue;
      this.touch(state, record.id);
      record.lastCheckedAt = new Date().toISOString();
      if (result.reachable) {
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
    const state = this.loaded;
    const record = state?.byId.get(id);
    if (!state || !record) return false;
    this.touch(state, id);
    record.status = 'healthy';
    record.consecutiveFailures = 0;
    record.lastCheckedAt = new Date().toISOString();
    record.successRate = record.successRate !== undefined ? record.successRate * 0.9 + 0.1 : 1;
    return true;
  }

  reportFailure(id: string): boolean {
    const state = this.loaded;
    const record = state?.byId.get(id);
    if (!state || !record) return false;
    this.touch(state, id);
    record.consecutiveFailures++;
    record.lastCheckedAt = new Date().toISOString();
    record.successRate = record.successRate !== undefined ? record.successRate * 0.9 : 0;
    if (record.consecutiveFailures >= 5) record.status = 'unavailable';
    else if (record.consecutiveFailures >= 2) record.status = 'degraded';
    return true;
  }

  /** Waits for the in-flight sweep, or returns the last completed summary. */
  async waitForHealthCheck(): Promise<ProxyHealthSummary | undefined> {
    const state = this.loaded;
    if (!state) return undefined;
    return state.sweep ?? (state.lastSummary ? Promise.resolve(state.lastSummary) : undefined);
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
      revisions: new Map(),
    };
    // Avoid caching a partially initialized state if another caller awaits concurrently.
    this.loaded = state;
    logger.info('Proxy list loaded', {
      file: basename(filePath),
      proxies: records.length,
      invalidLines: parsed.invalidLines,
      duplicateLines: parsed.duplicateLines,
    });
    const healthCheckEnabled = this.healthCheckEnabled();
    if (healthCheckEnabled && records.length > 0) {
      void this.startSweep(state).catch(error => logger.warn('Proxy list health check failed', { error: error instanceof Error ? error.message : 'unknown' }));
    }
    return state;
  }
}

export const proxyFilePool = new ProxyFilePool();
