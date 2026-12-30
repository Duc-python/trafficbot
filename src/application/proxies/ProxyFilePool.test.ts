import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { createServer, Server } from 'net';
import { AddressInfo } from 'net';
import { ProxyFilePool } from './ProxyFilePool';

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return (server.address() as AddressInfo).port;
}

async function closedPort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

describe('ProxyFilePool', () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'trafficbot-proxy-pool-'));
    file = join(dir, 'proxy.txt');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('loads entries deterministically while keeping passwords out of records', async () => {
    await writeFile(file, ['# fixture', '127.0.0.1:8080', 'http://user:secret@127.0.0.1:8081', '127.0.0.1:8080', 'invalid-entry'].join('\n'));
    const pool = new ProxyFilePool({ filePath: file, healthCheck: false });
    const records = await pool.records();
    expect(records).toHaveLength(2);
    expect(records.map(record => ({ protocol: record.protocol, host: record.host, port: record.port, username: record.username }))).toEqual([
      { protocol: 'http', host: '127.0.0.1', port: 8080, username: undefined },
      { protocol: 'http', host: '127.0.0.1', port: 8081, username: 'user' },
    ]);
    expect(JSON.stringify(records)).not.toContain('secret');
    expect(pool.passwordFor(records[1].id)).toBe('secret');
    expect(pool.passwordFor(records[0].id)).toBeUndefined();
    expect(records[0].id).toMatch(/^[a-f0-9-]{36}$/);

    const secondPool = new ProxyFilePool({ filePath: file, healthCheck: false });
    expect((await secondPool.records()).map(record => record.id)).toEqual(records.map(record => record.id));
    expect(pool.stats()).toMatchObject({ configured: true, total: 2, unknown: 2, available: 2 });
  });

  it('shares a single load and health sweep across concurrent callers', async () => {
    await writeFile(file, Array.from({ length: 6 }, (_, index) => `127.0.0.1:${9100 + index}`).join('\n'));
    let checks = 0;
    const pool = new ProxyFilePool({
      filePath: file,
      healthCheck: true,
      check: async () => { checks++; await new Promise(resolve => setTimeout(resolve, 1)); return { reachable: true, latencyMs: 2 }; },
    });
    const [first, second, health] = await Promise.all([pool.records(), pool.records(), pool.healthCheck()]);
    expect(first).toHaveLength(6);
    expect(second).toBe(first);
    expect(checks).toBe(6);
    expect(health).toMatchObject({ total: 6, reachable: 6, unreachable: 0 });
    expect(pool.stats()).toMatchObject({ total: 6, healthy: 6, unavailable: 0 });
  });

  it('eliminates unreachable endpoints during the parallel sweep', async () => {
    const server = createServer(socket => socket.end());
    const livePort = await listen(server);
    try {
      await writeFile(file, [`127.0.0.1:${livePort}`, `127.0.0.1:${await closedPort()}`].join('\n'));
      const pool = new ProxyFilePool({ filePath: file, healthCheck: true, timeoutMs: 500, concurrency: 2 });
      await pool.records();
      const summary = await pool.waitForHealthCheck();
      expect(summary).toMatchObject({ total: 2, reachable: 1, unreachable: 1 });
      const records = await pool.records();
      expect(records.map(record => record.status).sort()).toEqual(['healthy', 'unavailable']);
      expect(records.find(record => record.status === 'healthy')?.latencyMs).toBeGreaterThanOrEqual(0);
      expect(pool.stats()).toMatchObject({ healthy: 1, unavailable: 1, available: 1 });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('runs a fresh sweep when healthCheck is called again after completion', async () => {
    await writeFile(file, '127.0.0.1:8080\n127.0.0.1:8081\n');
    let checks = 0;
    const pool = new ProxyFilePool({
      filePath: file,
      healthCheck: true,
      check: async () => { checks++; return { reachable: true, latencyMs: 1 }; },
    });
    const first = await pool.healthCheck();
    expect(first.total).toBe(2);
    expect(checks).toBe(2);
    const second = await pool.healthCheck();
    expect(second.total).toBe(2);
    expect(checks).toBe(4);
    expect(await pool.waitForHealthCheck()).toMatchObject({ total: 2, reachable: 2 });
  });

  it('does not let a stale sweep overwrite health reported by a live session', async () => {
    await writeFile(file, '127.0.0.1:8080\n');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const pool = new ProxyFilePool({
      filePath: file,
      healthCheck: false,
      check: async () => { await gate; return { reachable: false }; },
    });
    const [record] = await pool.records();
    const sweep = pool.healthCheck();
    await new Promise(resolve => setTimeout(resolve, 5));
    pool.reportFailure(record.id);
    pool.reportFailure(record.id);
    expect(record.status).toBe('degraded');
    release();
    await sweep;
    expect(record.status).toBe('degraded');
    expect(record.consecutiveFailures).toBe(2);
  });

  it('aborts an in-flight sweep on shutdown without marking records unavailable', async () => {
    await writeFile(file, '127.0.0.1:8080\n127.0.0.1:8081\n');
    let started = 0;
    const pool = new ProxyFilePool({
      filePath: file,
      healthCheck: false,
      check: (_host, _port, _timeout, signal) => new Promise(resolve => {
        started++;
        signal?.addEventListener('abort', () => resolve({ reachable: true }), { once: true });
      }),
    });
    const [records] = await Promise.all([pool.records(), Promise.resolve()]);
    const sweep = pool.healthCheck();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(started).toBeGreaterThan(0);
    pool.abortHealthCheck();
    await expect(sweep).resolves.toMatchObject({ aborted: true });
    expect(records.map(record => record.status)).toEqual(['unknown', 'unknown']);
  });

  it('degrades and recovers in-memory health from session outcomes', async () => {
    await writeFile(file, '127.0.0.1:8080\n');
    const pool = new ProxyFilePool({ filePath: file, healthCheck: false });
    const [record] = await pool.records();
    pool.reportFailure(record.id);
    expect(record.status).toBe('unknown');
    pool.reportFailure(record.id);
    expect(record.status).toBe('degraded');
    for (let index = 0; index < 3; index++) pool.reportFailure(record.id);
    expect(record.status).toBe('unavailable');
    expect(record.consecutiveFailures).toBe(5);
    expect(pool.reportSuccess(record.id)).toBe(true);
    expect(record).toMatchObject({ status: 'healthy', consecutiveFailures: 0, successRate: 0.1 });
    expect(pool.reportSuccess('missing')).toBe(false);
  });

  it('fails clearly when no file is configured', async () => {
    const pool = new ProxyFilePool({ filePath: '', healthCheck: false });
    expect(pool.isConfigured()).toBe(false);
    await expect(pool.records()).rejects.toThrow('not configured');
  });
});
