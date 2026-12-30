import { proxyAllocator, ProxyAllocator } from './ProxyAllocator';
import { ProxyFilePool } from './ProxyFilePool';
import { QueueService } from '../../infrastructure/queue/QueueService';
import { randomUUID } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { proxyStore } from './ProxyStore';
import { ProxyRecord } from '../../domain/control/ProxyContract';

jest.mock('./ProxyStore', () => ({
  proxyStore: {
    list: jest.fn(),
    get: jest.fn(),
    save: jest.fn(),
    getPassword: jest.fn(),
  }
}));

describe('ProxyAllocator', () => {
  let mockList: jest.Mock;
  let mockGet: jest.Mock;
  let mockSave: jest.Mock;
  
  beforeEach(() => {
    mockList = proxyStore.list as jest.Mock;
    mockGet = proxyStore.get as jest.Mock;
    mockSave = proxyStore.save as jest.Mock;
    
    // reset map
    // @ts-ignore
    proxyAllocator.leases.clear();
  });

  const makeProxy = (id: string, enabled = true, status: ProxyRecord['status'] = 'healthy'): ProxyRecord => ({
    id, protocol: 'http', host: '1.1.1.1', port: 80, enabled, status, consecutiveFailures: 0
  });

  it('ignores disabled and unavailable proxies', async () => {
    mockList.mockResolvedValue([
      makeProxy('p1', false, 'healthy'),
      makeProxy('p2', true, 'unavailable'),
      makeProxy('p3', true, 'healthy')
    ]);
    
    const result = await proxyAllocator.acquire('session1');
    expect(result?.proxy.id).toBe('p3');
  });

  it('releases lease correctly', async () => {
    mockList.mockResolvedValue([makeProxy('p1')]);
    const result = await proxyAllocator.acquire('session1');
    expect(result).toBeDefined();
    
    // @ts-ignore
    expect(proxyAllocator.leases.size).toBe(1);
    
    await proxyAllocator.release(result!.lease.leaseId);
    
    // @ts-ignore
    expect(proxyAllocator.leases.size).toBe(0);
  });
  it('enforces configured capacity and allows a new lease after release', async () => {
    mockList.mockResolvedValue([{ ...makeProxy('limited'), maxConcurrentLeases: 1 }]);
    const first = await proxyAllocator.acquire('first');
    await expect(proxyAllocator.acquire('second')).rejects.toThrow('capacity');
    await proxyAllocator.release(first!.lease.leaseId);
    expect((await proxyAllocator.acquire('second'))?.proxy.id).toBe('limited');
  });
  (process.env.RUN_REDIS_TESTS === '1' ? it : it.skip)('shares capacity atomically across allocator instances', async () => {
    const id = randomUUID();
    mockList.mockResolvedValue([{ ...makeProxy(id), maxConcurrentLeases: 1 }]);
    await QueueService.initialize(process.env.REDIS_TEST_URL!, 3000);
    const first = new ProxyAllocator(), second = new ProxyAllocator();
    try {
      const results = await Promise.allSettled([first.acquire('one'), second.acquire('two')]);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
      for (const result of results) if (result.status === 'fulfilled') { await first.release(result.value!.lease.leaseId); await second.release(result.value!.lease.leaseId); }
      const lease = await second.acquire('three'); expect(lease).toBeDefined(); await second.release(lease!.lease.leaseId);
    } finally { await QueueService.getRedis()?.del(`traffic:proxy-leases:${id}`); await QueueService.close(); }
  });

  it('success updates health', async () => {
    mockList.mockResolvedValue([makeProxy('p1', true, 'degraded')]);
    mockGet.mockResolvedValue(makeProxy('p1', true, 'degraded'));
    
    const result = await proxyAllocator.acquire('session1');
    await proxyAllocator.reportSuccess(result!.lease.leaseId);
    
    expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 'p1',
      status: 'healthy',
      consecutiveFailures: 0
    }));
  });

  it('repeated failure degrades health', async () => {
    const proxy = makeProxy('p1');
    proxy.consecutiveFailures = 1;
    mockList.mockResolvedValue([proxy]);
    mockGet.mockResolvedValue(proxy);
    
    const result = await proxyAllocator.acquire('session1');
    await proxyAllocator.reportFailure(result!.lease.leaseId);
    
    expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 'p1',
      status: 'degraded',
      consecutiveFailures: 2
    }));
  });

  describe('file-backed proxy pool', () => {
    let dir: string;
    let file: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'trafficbot-allocator-'));
      file = join(dir, 'proxy.txt');
      mockSave.mockClear();
    });
    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

    it('rotates sessions across file proxies without writing ProxyStore files', async () => {
      await writeFile(file, [
        'user1:pass1@127.0.0.1:8101',
        'http://user2:pass2@127.0.0.1:8102',
        'socks5://127.0.0.1:8103',
      ].join('\n'));
      const pool = new ProxyFilePool({ filePath: file, healthCheck: false });
      const allocator = new ProxyAllocator(pool);
      const first = await allocator.acquire('s1');
      const second = await allocator.acquire('s2');
      const third = await allocator.acquire('s3');
      expect(new Set([first!.proxy.port, second!.proxy.port, third!.proxy.port]).size).toBe(3);
      const expectedPassword = (port: number) => port === 8101 ? 'pass1' : port === 8102 ? 'pass2' : undefined;
      for (const lease of [first!, second!, third!]) expect(lease.password).toBe(expectedPassword(lease.proxy.port));
      await allocator.release(first!.lease.leaseId);
      await allocator.release(second!.lease.leaseId);
      await allocator.release(third!.lease.leaseId);
      const fourth = await allocator.acquire('s4');
      expect(fourth!.proxy.port).toBe(first!.proxy.port);
      expect(mockSave).not.toHaveBeenCalled();
      await allocator.release(fourth!.lease.leaseId);
    });

    it('waits for the initial health sweep and only assigns reachable proxies', async () => {
      await writeFile(file, '127.0.0.1:8401\n127.0.0.1:8402\n');
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const pool = new ProxyFilePool({
        filePath: file,
        healthCheck: true,
        check: async (host, port) => { await gate; return { reachable: port === 8401, latencyMs: 1 }; },
      });
      const allocator = new ProxyAllocator(pool);
      let settled = false;
      const pending = allocator.acquire('s1').then(result => { settled = true; return result; });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      release();
      const result = await pending;
      expect(result!.proxy.port).toBe(8401);
      await allocator.release(result!.lease.leaseId);
    });

    it('updates file-pool health from session success and failure', async () => {
      await writeFile(file, '127.0.0.1:8201\n');
      const pool = new ProxyFilePool({ filePath: file, healthCheck: false });
      const allocator = new ProxyAllocator(pool);
      const first = await allocator.acquire('s1');
      await allocator.reportSuccess(first!.lease.leaseId);
      expect(pool.stats()).toMatchObject({ healthy: 1, available: 1 });
      expect((await pool.records())[0].successRate).toBe(1);
      await allocator.reportFailure((await allocator.acquire('s2'))!.lease.leaseId);
      await allocator.reportFailure((await allocator.acquire('s3'))!.lease.leaseId);
      expect(pool.stats()).toMatchObject({ degraded: 1, available: 1 });
      for (let index = 0; index < 3; index++) {
        await allocator.reportFailure((await allocator.acquire(`extra-${index}`))!.lease.leaseId);
      }
      expect(pool.stats()).toMatchObject({ unavailable: 1, available: 0 });
      await expect(allocator.acquire('none')).rejects.toThrow('no available proxies');
    });

    it('never falls back to direct when a configured proxy file is empty or exhausted', async () => {
      await writeFile(file, '# no proxies yet\ninvalid\n');
      const emptyPool = new ProxyFilePool({ filePath: file, healthCheck: false });
      await expect(new ProxyAllocator(emptyPool).acquire('s')).rejects.toThrow('no available proxies');

      await writeFile(file, '127.0.0.1:8301\n');
      const deadPool = new ProxyFilePool({
        filePath: file, healthCheck: true, timeoutMs: 50, concurrency: 1,
        check: async () => ({ reachable: false }),
      });
      await deadPool.healthCheck();
      await expect(new ProxyAllocator(deadPool).acquire('s')).rejects.toThrow('no available proxies');
    });
  });
});
