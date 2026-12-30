import { randomUUID } from 'crypto';
import { ProxyLease, ProxyRecord } from '../../domain/control/ProxyContract';
import { proxyStore } from './ProxyStore';
import { proxyFilePool, ProxyFilePool } from './ProxyFilePool';
import { QueueService } from '../../infrastructure/queue/QueueService';
import type { TrafficJobData } from '../../domain/entities/SessionContract';
import { CapacityUnavailable } from '../../domain/entities/CapacityUnavailable';

type ProxySource = 'pool' | 'file' | 'store';

export class ProxyAllocator {
  // In-memory active leases
  private leases: Map<string, ProxyLease> = new Map();
  private lastUsedAt: Map<string, number> = new Map();
  // Monotonic milliseconds so rapid sequential acquires still rotate deterministically.
  private selectionClock = 0;

  constructor(private filePool: ProxyFilePool = proxyFilePool) {}

  private emit(event: string, payload: Record<string, unknown>): void {
    import('../metrics/MetricsCollector').then(({ MetricsCollector }) => {
      MetricsCollector.emit(event as Parameters<typeof MetricsCollector.emit>[0], payload as Parameters<typeof MetricsCollector.emit>[1]);
    }).catch(() => {});
  }

  async acquire(sessionId: string, _campaignId?: string, durationMinutes = 10, pool?: TrafficJobData['proxyPool']): Promise<{ proxy: ProxyRecord, lease: ProxyLease, password?: string } | undefined> {
    for (const [id, lease] of this.leases) if (Date.parse(lease.expiresAt) <= Date.now()) this.leases.delete(id);

    let source: ProxySource;
    let proxies: ProxyRecord[];
    const poolPasswords = new Map<string, string>();
    if (pool) {
      source = 'pool';
      proxies = pool.map(item => {
        const url = new URL(item.proxy.host.includes('://') ? item.proxy.host : `http://${item.proxy.host}`);
        if (item.proxy.password !== undefined) poolPasswords.set(item.id, item.proxy.password);
        return {
          id: item.id,
          protocol: url.protocol.slice(0, -1) as ProxyRecord['protocol'],
          host: url.hostname,
          port: item.proxy.port,
          username: item.proxy.username,
          enabled: true,
          status: 'unknown',
          consecutiveFailures: 0,
          maxConcurrentLeases: item.maxConcurrentLeases,
        };
      });
    } else if (this.filePool.isConfigured()) {
      source = 'file';
      // When health checks are enabled, wait for the initial sweep before
      // allocating so sessions never receive still-unknown/unreachable proxies.
      proxies = await this.filePool.records();
      if (this.filePool.healthCheckEnabled()) await this.filePool.waitForHealthCheck();
    } else {
      source = 'store';
      proxies = await proxyStore.list();
    }

    const fileHealthRequired = source === 'file' && this.filePool.healthCheckEnabled();
    const available = proxies.filter(p => p.enabled && p.status !== 'unavailable' && (!fileHealthRequired || p.status !== 'unknown'));
    if (available.length === 0) {
      if (source === 'pool') throw new Error('Campaign proxy pool unavailable');
      if (source === 'file') throw new Error('Configured proxy list has no available proxies');
      return undefined;
    }

    const counts = new Map<string, number>();
    for (const p of available) counts.set(p.id, 0);
    for (const lease of this.leases.values()) {
      if (counts.has(lease.proxyId)) counts.set(lease.proxyId, counts.get(lease.proxyId)! + 1);
    }

    const lastUsed = (proxy: ProxyRecord): number => {
      const persisted = proxy.lastUsedAt ? Date.parse(proxy.lastUsedAt) : 0;
      return Math.max(Number.isFinite(persisted) ? persisted : 0, this.lastUsedAt.get(proxy.id) || 0);
    };
    // Least active first, then least recently used so sequential sessions rotate
    // across the pool instead of always selecting the first entry.
    available.sort((a, b) => {
      const byCount = counts.get(a.id)! - counts.get(b.id)!;
      if (byCount !== 0) return byCount;
      const byLastUsed = lastUsed(a) - lastUsed(b);
      if (byLastUsed !== 0) return byLastUsed;
      return a.id.localeCompare(b.id);
    });

    let selected: ProxyRecord | undefined;
    const leaseId = randomUUID();
    const expires = Date.now() + (durationMinutes + 5) * 60000;
    const redis = QueueService.getRedis();
    for (const proxy of available) {
      if (redis) {
        const acquired = await redis.eval(`redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1]); if tonumber(ARGV[2]) > 0 and redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end; redis.call('ZADD', KEYS[1], ARGV[3], ARGV[4]); redis.call('PEXPIRE', KEYS[1], math.max(redis.call('PTTL', KEYS[1]), tonumber(ARGV[3])-tonumber(ARGV[1]))); return 1`, 1, `traffic:proxy-leases:${proxy.id}`, Date.now(), proxy.maxConcurrentLeases || 0, expires, leaseId);
        if (acquired === 1) { selected = proxy; break; }
      } else if (!proxy.maxConcurrentLeases || counts.get(proxy.id)! < proxy.maxConcurrentLeases) { selected = proxy; break; }
    }
    if (!selected) throw new CapacityUnavailable('Proxy capacity exhausted');

    const lease: ProxyLease = {
      leaseId,
      proxyId: selected.id,
      sessionId,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(expires).toISOString()
    };

    this.leases.set(lease.leaseId, lease);
    this.selectionClock = Math.max(this.selectionClock + 1, Date.now());
    const usedAt = new Date(this.selectionClock).toISOString();
    selected.lastUsedAt = usedAt;
    this.lastUsedAt.set(selected.id, this.selectionClock);
    if (source === 'store') await proxyStore.save(selected);

    const password = source === 'pool'
      ? poolPasswords.get(selected.id)
      : source === 'file'
        ? this.filePool.passwordFor(selected.id)
        : await proxyStore.getPassword(selected.id);

    this.emit('proxy.lease_acquired', { proxyId: selected.id, sessionId });

    return { proxy: selected, lease, password };
  }

  async release(leaseId: string): Promise<void> {
    const lease = this.leases.get(leaseId);
    if (lease) {
      await QueueService.getRedis()?.zrem(`traffic:proxy-leases:${lease.proxyId}`, leaseId).catch(() => undefined);
      this.emit('proxy.lease_released', { proxyId: lease.proxyId, sessionId: lease.sessionId });
    }
    this.leases.delete(leaseId);
  }

  async reportSuccess(leaseId: string): Promise<void> {
    const lease = this.leases.get(leaseId);
    if (!lease) return;

    if (this.filePool.has(lease.proxyId)) {
      this.filePool.reportSuccess(lease.proxyId);
      await this.release(leaseId);
      return;
    }

    const proxy = await proxyStore.get(lease.proxyId);
    if (!proxy) { await this.release(leaseId); return; }

    proxy.consecutiveFailures = 0;
    proxy.status = 'healthy';
    proxy.lastCheckedAt = new Date().toISOString();

    // Simplistic success rate
    proxy.successRate = proxy.successRate !== undefined ? (proxy.successRate * 0.9) + 0.1 : 1;

    await proxyStore.save(proxy);
    await this.release(leaseId);
  }

  async reportFailure(leaseId: string): Promise<void> {
    const lease = this.leases.get(leaseId);
    if (!lease) return;

    if (this.filePool.has(lease.proxyId)) {
      this.filePool.reportFailure(lease.proxyId);
      await this.release(leaseId);
      return;
    }

    const proxy = await proxyStore.get(lease.proxyId);
    if (!proxy) { await this.release(leaseId); return; }

    proxy.consecutiveFailures++;
    proxy.lastCheckedAt = new Date().toISOString();

    proxy.successRate = proxy.successRate !== undefined ? (proxy.successRate * 0.9) : 0;

    if (proxy.consecutiveFailures >= 5) {
      if (proxy.status !== 'unavailable') {
        this.emit('proxy.degraded', { proxyId: proxy.id, metadata: { status: 'unavailable' } });
      }
      proxy.status = 'unavailable';
    } else if (proxy.consecutiveFailures >= 2) {
      if (proxy.status !== 'degraded') {
        this.emit('proxy.degraded', { proxyId: proxy.id, metadata: { status: 'degraded' } });
      }
      proxy.status = 'degraded';
    }

    await proxyStore.save(proxy);
    await this.release(leaseId);
  }
}

export const proxyAllocator = new ProxyAllocator();
