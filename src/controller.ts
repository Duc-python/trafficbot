import { join, resolve } from 'path';
import { hostname } from 'os';
import { ControlServer } from './application/api/ControlServer';
import { QueueService } from './infrastructure/queue/QueueService';
import { Config } from './infrastructure/config/config';
import { logger, setLogCallback } from './infrastructure/logging/logger';
import { LocalServices } from './infrastructure/runtime/LocalServices';

/** Management process. Existing workers continue to own all execution logic. */
async function start() {
  let stopping = false;
  let retry: NodeJS.Timeout | undefined;
  const rootDir = resolve(__dirname, '..');
  const services = new LocalServices({
    env: process.env,
    argv: process.argv.slice(2),
    rootDir,
    mainPath: join(__dirname, 'main.js'),
    webDist: join(rootDir, 'web', 'dist'),
    hostname: hostname(),
    removeWorker: async workerId => {
      const redis = QueueService.getRedis();
      if (redis && redis.status === 'ready') await redis.del(`traffic:workers:${workerId}`);
    },
  });
  const server = new ControlServer(undefined, {
    shutdown: stop,
    automation: () => services.automation,
    setAutoWorker: enabled => services.setAutoWorker(enabled),
    recordProxyImport: result => services.recordProxyImport(result),
  });
  setLogCallback(info => {
    server.pushLog({
      ts: info.timestamp || new Date().toISOString(),
      level: info.level,
      message: info.message,
      service: info.service,
      meta: Object.fromEntries(Object.entries(info).filter(([k]) => !['level', 'message', 'timestamp', 'service', Symbol.for('level'), Symbol.for('message'), Symbol.for('splat')].includes(k)))
    });
  });
  async function stop() {
    if (stopping) return; stopping = true;
    if (retry) clearTimeout(retry);
    const workerPid = services.localWorkerPid;
    await services.stop();
    if (workerPid) {
      const redis = QueueService.getRedis();
      if (redis && redis.status === 'ready') await redis.del(`traffic:workers:${hostname()}-${workerPid}`).catch(() => undefined);
    }
    await server.stop();
    await QueueService.close(10000);
    // All owned resources have drained; compiled runtimes may retain HTTP internals.
    process.exit(0);
  }
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  const port = await server.start(Number(process.env.CONTROL_PORT || 4782));
  logger.info(`Controller and web dashboard listening on http://127.0.0.1:${port} (authenticate with the token in ~/.trafficbot/control-token)`);
  async function connect() {
    if (stopping) return;
    try { await QueueService.initialize(Config.REDIS_URL, 3000); if (stopping) await QueueService.close(1000); }
    catch { if (!stopping) retry = setTimeout(() => { void connect(); }, 5000); }
  }
  void (async () => {
    await services.startRedis();
    if (stopping) return;
    void connect();
    await services.start(port);
  })().catch(error => logger.warn('Local automation startup failed', { error: error instanceof Error ? error.message : 'unexpected error' }));
}
if (require.main === module) void start().catch(() => { console.error('Controller startup failed; check port and token directory permissions.'); process.exitCode = 1; });