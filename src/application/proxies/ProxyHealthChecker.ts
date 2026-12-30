import { connect } from 'net';

export interface ProxyHealthTarget {
  host: string;
  port: number;
}

export interface ProxyHealthResult {
  reachable: boolean;
  latencyMs?: number;
}

export interface ProxyHealthCheckOptions {
  timeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
  check?: (host: string, port: number, timeoutMs: number, signal?: AbortSignal) => Promise<ProxyHealthResult>;
}

function unbracket(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/** TCP connectivity check used for fast dead-proxy elimination. It never sends proxy credentials. */
export function checkTcpEndpoint(host: string, port: number, timeoutMs = 2000, signal?: AbortSignal): Promise<ProxyHealthResult> {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve({ reachable: false });
      return;
    }
    const startedAt = Date.now();
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const socket = connect({ host: unbracket(host), port });
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.removeAllListeners();
      socket.on('error', () => undefined);
      socket.destroy();
      resolve(reachable ? { reachable: true, latencyMs: Date.now() - startedAt } : { reachable: false });
    };
    const onAbort = () => finish(false);
    timer = setTimeout(() => finish(false), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** Checks targets with bounded concurrency while preserving input order in the result. */
export async function checkProxiesConcurrently<T extends ProxyHealthTarget>(
  targets: T[],
  options: ProxyHealthCheckOptions = {},
): Promise<Array<{ target: T; reachable: boolean; latencyMs?: number }>> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? 2000);
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 128, targets.length || 1));
  const checker = options.check ?? checkTcpEndpoint;
  const results = new Array<{ target: T; reachable: boolean; latencyMs?: number }>(targets.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (true) {
      if (options.signal?.aborted) return;
      const index = next++;
      if (index >= targets.length) return;
      const target = targets[index];
      try {
        const result = await checker(target.host, target.port, timeoutMs, options.signal);
        results[index] = { target, reachable: !!result.reachable, latencyMs: result.latencyMs };
      } catch {
        results[index] = { target, reachable: false };
      }
    }
  });
  await Promise.all(workers);
  return results.filter(Boolean);
}
