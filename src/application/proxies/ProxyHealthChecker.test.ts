import { createServer, Server } from 'net';
import { AddressInfo } from 'net';
import { checkProxiesConcurrently, checkTcpEndpoint } from './ProxyHealthChecker';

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

describe('proxy health checks', () => {
  it('reports reachable listening endpoints with latency and closed ports as unreachable', async () => {
    const server = createServer(socket => socket.end());
    const port = await listen(server);
    try {
      const live = await checkTcpEndpoint('127.0.0.1', port, 1000);
      expect(live.reachable).toBe(true);
      expect(typeof live.latencyMs).toBe('number');
      const dead = await checkTcpEndpoint('127.0.0.1', await closedPort(), 1000);
      expect(dead).toEqual({ reachable: false });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('bounds concurrency, preserves order and forwards the timeout', async () => {
    let active = 0;
    let maxActive = 0;
    const seenTimeouts: number[] = [];
    const targets = Array.from({ length: 12 }, (_, index) => ({ host: '127.0.0.1', port: 9000 + index }));
    const results = await checkProxiesConcurrently(targets, {
      timeoutMs: 1234,
      concurrency: 3,
      check: async (host, port, timeoutMs) => {
        seenTimeouts.push(timeoutMs);
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return { reachable: port % 2 === 0, latencyMs: 5 };
      },
    });
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(seenTimeouts.every(timeoutMs => timeoutMs === 1234)).toBe(true);
    expect(results).toHaveLength(12);
    expect(results.map(result => result.target.port)).toEqual(targets.map(target => target.port));
    expect(results.filter(result => result.reachable)).toHaveLength(6);
  });

  it('treats checker errors as unreachable and stops when aborted', async () => {
    const controller = new AbortController();
    const results = await checkProxiesConcurrently([{ host: '127.0.0.1', port: 1 }, { host: '127.0.0.1', port: 2 }], {
      concurrency: 1,
      check: async (_host, port) => {
        if (port === 1) throw new Error('checker failure');
        controller.abort();
        return { reachable: true, latencyMs: 1 };
      },
      signal: controller.signal,
    });
    expect(results).toEqual([
      { target: { host: '127.0.0.1', port: 1 }, reachable: false, latencyMs: undefined },
      { target: { host: '127.0.0.1', port: 2 }, reachable: true, latencyMs: 1 },
    ]);
    expect(await checkTcpEndpoint('127.0.0.1', 1, 100, controller.signal)).toEqual({ reachable: false });
  });
});
