import { EventEmitter } from 'events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { resolveAutomationConfig, parseEnvFlag } from './AutomationConfig';
import {
  buildBrowserOpenCommand,
  findRedisServerPath,
  LocalServices,
  openDashboardBrowser,
  parseLocalRedisUrl,
  spawnDetachedRedis,
} from './LocalServices';
import {
  discoverProxyImportFile,
  importProxiesFromFile,
  ProxyImportError,
  validateProxyImportFile,
  type ProxyImportStore,
} from './ProxyImporter';
import { WorkerSupervisor, workerPlatformFor } from './WorkerSupervisor';
import { WorkerRegistry } from '../worker/WorkerRegistry';

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function fakeChild(pid = 1000) {
  const child = new EventEmitter() as any;
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = jest.fn();
  child.unref = jest.fn();
  return child;
}

describe('automation configuration', () => {
  test('defaults enable local automation and leave browser open opt-in', () => {
    const config = resolveAutomationConfig({}, [], 'C:\\Users\\tester');
    expect(config).toMatchObject({
      autoRedis: true,
      autoWorker: true,
      autoImportProxies: true,
      autoOpenBrowser: false,
      workerCapacity: 2,
      defaultProxyImportFile: join('C:\\Users\\tester', 'Desktop', 'proxy.txt'),
    });
  });

  test('supports documented env toggles and --open flag', () => {
    expect(parseEnvFlag('false', true)).toBe(false);
    expect(parseEnvFlag('0', true)).toBe(false);
    expect(parseEnvFlag('yes', false)).toBe(true);
    expect(parseEnvFlag('on', false)).toBe(true);
    expect(parseEnvFlag('maybe', true)).toBe(true);
    const config = resolveAutomationConfig({
      AUTO_START_REDIS: 'false',
      AUTO_WORKER: '0',
      AUTO_IMPORT_PROXIES: 'no',
      AUTO_WORKER_CAPACITY: '5',
      PROXY_IMPORT_FILE: 'C:\\lists\\proxies.txt',
      REDIS_SERVER_PATH: 'C:\\redis\\redis-server.exe',
    }, ['--open'], 'C:\\Users\\tester');
    expect(config).toMatchObject({
      autoRedis: false,
      autoWorker: false,
      autoImportProxies: false,
      autoOpenBrowser: true,
      workerCapacity: 5,
      proxyImportFile: 'C:\\lists\\proxies.txt',
      redisServerPath: 'C:\\redis\\redis-server.exe',
    });
  });

  test('explicit AUTO_OPEN_BROWSER=false beats --open and invalid capacity falls back', () => {
    expect(resolveAutomationConfig({ AUTO_OPEN_BROWSER: 'false' }, ['--open']).autoOpenBrowser).toBe(false);
    expect(resolveAutomationConfig({ AUTO_OPEN_BROWSER: 'true' }, []).autoOpenBrowser).toBe(true);
    expect(resolveAutomationConfig({ AUTO_WORKER_CAPACITY: 'abc' }).workerCapacity).toBe(2);
    expect(resolveAutomationConfig({ AUTO_WORKER_CAPACITY: '0' }).workerCapacity).toBe(2);
    expect(resolveAutomationConfig({}, ['--open', '--no-open']).autoOpenBrowser).toBe(false);
  });
});

describe('local Redis discovery', () => {
  test('parses only loopback redis URLs without leaking credentials', () => {
    expect(parseLocalRedisUrl('redis://127.0.0.1:6380')).toEqual({ host: '127.0.0.1', port: 6380, bindHost: '127.0.0.1', hasAuth: false });
    expect(parseLocalRedisUrl('redis://localhost')).toMatchObject({ host: 'localhost', port: 6379, bindHost: '127.0.0.1' });
    expect(parseLocalRedisUrl('redis://[::1]:6380')).toMatchObject({ host: '::1', port: 6380, bindHost: '::1' });
    expect(parseLocalRedisUrl('redis://:secret@127.0.0.1:6379')).toMatchObject({ hasAuth: true });
    expect(parseLocalRedisUrl('redis://10.0.0.5:6379')).toBeNull();
    expect(parseLocalRedisUrl('rediss://127.0.0.1:6379')).toBeNull();
    expect(parseLocalRedisUrl('not a url')).toBeNull();
  });

  test('finds portable redis under tools/redis and honors REDIS_SERVER_PATH and PATH', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-redis-'));
    try {
      const portable = join(dir, 'tools', 'redis', 'Redis-8.12.2', 'redis-server.exe');
      mkdirSync(join(dir, 'tools', 'redis', 'Redis-8.12.2'), { recursive: true });
      writeFileSync(portable, '');
      expect(findRedisServerPath({ env: {}, homeDirectory: dir, platform: 'win32' })).toBe(portable);

      const explicit = join(dir, 'custom-redis.exe');
      writeFileSync(explicit, '');
      expect(findRedisServerPath({ env: { REDIS_SERVER_PATH: explicit }, homeDirectory: dir, platform: 'win32' })).toBe(explicit);

      const pathDir = join(dir, 'bin');
      mkdirSync(pathDir);
      const onPath = join(pathDir, 'redis-server.exe');
      writeFileSync(onPath, '');
      expect(findRedisServerPath({ env: { PATH: pathDir }, homeDirectory: join(dir, 'nohome'), platform: 'win32' })).toBe(onPath);
      expect(findRedisServerPath({ env: { REDIS_SERVER_PATH: join(dir, 'missing.exe') }, homeDirectory: join(dir, 'nohome'), platform: 'win32' })).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('spawns detached Redis with non-persistent loopback arguments', () => {
    const child = fakeChild(4321);
    const spawnFn = jest.fn(() => child);
    const pid = spawnDetachedRedis('C:\\tools\\redis\\redis-server.exe', { bindHost: '127.0.0.1', port: 6380 }, { spawnFn: spawnFn as any });
    expect(pid).toBe(4321);
    expect(child.unref).toHaveBeenCalled();
    const [command, args, options] = spawnFn.mock.calls[0] as any;
    expect(command).toBe('C:\\tools\\redis\\redis-server.exe');
    expect(args).toEqual(['--bind', '127.0.0.1', '--port', '6380', '--save', '', '--appendonly', 'no', '--protected-mode', 'yes']);
    expect(options).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: true });
  });
});

describe('local proxy import', () => {
  test('imports valid proxies idempotently, skips duplicates/invalid lines and never logs credentials', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-proxy-'));
    const file = join(dir, 'proxy.txt');
    writeFileSync(file, [
      '# comment',
      '1.2.3.4:8080',
      '5.6.7.8:3128:alice:s3cretPass',
      '1.2.3.4:8080',
      'not-a-proxy',
      '',
    ].join('\n'));
    const records: any[] = [];
    const store: ProxyImportStore = {
      list: async () => records.map(({ password: _password, ...record }) => record),
      add: async record => { const saved = { ...record, id: `p${records.length + 1}` }; records.push(saved); return saved; },
    };
    const log = { info: jest.fn(), warn: jest.fn() };
    try {
      const first = await importProxiesFromFile(file, { store, log });
      expect(first).toEqual({ imported: 2, skipped: 2, total: 4, source: resolve(file) });
      expect(records.map(record => ({ host: record.host, port: record.port, name: record.name, enabled: record.enabled }))).toEqual([
        { host: '1.2.3.4', port: 8080, name: 'default', enabled: true },
        { host: '5.6.7.8', port: 3128, name: 'default', enabled: true },
      ]);
      const second = await importProxiesFromFile(file, { store, log });
      expect(second).toEqual({ imported: 0, skipped: 4, total: 4, source: resolve(file) });
      expect(records).toHaveLength(2);
      const logged = JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls]);
      expect(logged).not.toContain('alice');
      expect(logged).not.toContain('s3cretPass');
      expect(logged).not.toContain('1.2.3.4');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('discovers Desktop/proxy.txt, honors PROXY_IMPORT_FILE and validates API paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-proxy-discovery-'));
    try {
      const desktopDir = join(dir, 'Desktop');
      mkdirSync(desktopDir);
      const desktopFile = join(desktopDir, 'proxy.txt');
      writeFileSync(desktopFile, '1.2.3.4:8080\n');
      expect(discoverProxyImportFile({ env: {}, homeDirectory: dir })).toBe(desktopFile);
      const explicit = join(dir, 'custom.txt');
      writeFileSync(explicit, '2.3.4.5:8080\n');
      expect(discoverProxyImportFile({ env: { PROXY_IMPORT_FILE: explicit }, homeDirectory: dir })).toBe(explicit);
      expect(discoverProxyImportFile({ env: { PROXY_IMPORT_FILE: join(dir, 'missing.txt') }, homeDirectory: dir })).toBeNull();

      await expect(validateProxyImportFile(explicit)).resolves.toBe(resolve(explicit));
      await expect(validateProxyImportFile('http://example.com/proxy.txt')).rejects.toBeInstanceOf(ProxyImportError);
      await expect(validateProxyImportFile('\\\\server\\share\\proxy.txt')).rejects.toBeInstanceOf(ProxyImportError);
      await expect(validateProxyImportFile(dir)).rejects.toBeInstanceOf(ProxyImportError);
      await expect(validateProxyImportFile(join(dir, 'missing.txt'))).rejects.toBeInstanceOf(ProxyImportError);
      await expect(validateProxyImportFile(explicit, { maxBytes: 4 })).rejects.toBeInstanceOf(ProxyImportError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('discovers OneDrive-redirected Desktop/proxy.txt while explicit PROXY_IMPORT_FILE still wins', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-proxy-onedrive-'));
    try {
      const home = join(dir, 'home');
      const desktopDir = join(home, 'Desktop');
      const oneDrive = join(dir, 'OneDrive');
      const oneDriveDesktop = join(oneDrive, 'Desktop');
      mkdirSync(desktopDir, { recursive: true });
      mkdirSync(oneDriveDesktop, { recursive: true });
      const desktopFile = join(desktopDir, 'proxy.txt');
      const oneDriveFile = join(oneDriveDesktop, 'proxy.txt');
      writeFileSync(oneDriveFile, '1.2.3.4:8080\n');

      // Regular Desktop wins whenever it exists, even if OneDrive env is set.
      writeFileSync(desktopFile, '1.2.3.4:8080\n');
      expect(discoverProxyImportFile({ env: { OneDrive: oneDrive }, homeDirectory: home })).toBe(desktopFile);

      // OneDrive env fallback when home Desktop/proxy.txt is missing.
      rmSync(desktopFile);
      expect(discoverProxyImportFile({ env: { OneDrive: oneDrive }, homeDirectory: home })).toBe(oneDriveFile);

      // homedir()/OneDrive fallback when OneDrive env is not set.
      const home2 = join(dir, 'home2');
      const nestedDesktop = join(home2, 'OneDrive', 'Desktop');
      mkdirSync(nestedDesktop, { recursive: true });
      const nestedFile = join(nestedDesktop, 'proxy.txt');
      writeFileSync(nestedFile, '1.2.3.4:8080\n');
      expect(discoverProxyImportFile({ env: {}, homeDirectory: home2 })).toBe(nestedFile);
      expect(resolveAutomationConfig({}, [], home2).defaultProxyImportFile).toBe(nestedFile);

      // OneDriveConsumer / OneDriveCommercial are only used when set and reachable.
      const consumer = join(dir, 'consumer');
      const consumerFile = join(consumer, 'Desktop', 'proxy.txt');
      mkdirSync(join(consumer, 'Desktop'), { recursive: true });
      writeFileSync(consumerFile, '1.2.3.4:8080\n');
      expect(discoverProxyImportFile({
        env: { OneDrive: join(dir, 'missing-onedrive'), OneDriveConsumer: consumer },
        homeDirectory: join(dir, 'missing-home'),
      })).toBe(consumerFile);

      const commercial = join(dir, 'commercial');
      const commercialFile = join(commercial, 'Desktop', 'proxy.txt');
      mkdirSync(join(commercial, 'Desktop'), { recursive: true });
      writeFileSync(commercialFile, '1.2.3.4:8080\n');
      expect(discoverProxyImportFile({
        env: {
          OneDrive: join(dir, 'missing-onedrive'),
          OneDriveConsumer: join(dir, 'missing-consumer'),
          OneDriveCommercial: commercial,
        },
        homeDirectory: join(dir, 'missing-home'),
      })).toBe(commercialFile);

      // Explicit PROXY_IMPORT_FILE wins; a missing explicit path returns null without fallback.
      const explicit = join(dir, 'explicit.txt');
      writeFileSync(explicit, '2.3.4.5:8080\n');
      expect(discoverProxyImportFile({
        env: { OneDrive: oneDrive, PROXY_IMPORT_FILE: explicit },
        homeDirectory: home,
      })).toBe(resolve(explicit));
      expect(discoverProxyImportFile({
        env: { OneDrive: oneDrive, PROXY_IMPORT_FILE: join(dir, 'missing.txt') },
        homeDirectory: home,
      })).toBeNull();

      // Duplicate candidate paths are only probed once.
      const checked: string[] = [];
      expect(discoverProxyImportFile({
        env: { OneDrive: join(home, 'OneDrive') },
        homeDirectory: home,
        exists: path => { checked.push(path); return false; },
      })).toBeNull();
      expect(checked).toEqual([join(home, 'Desktop', 'proxy.txt'), join(home, 'OneDrive', 'Desktop', 'proxy.txt')]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('browser open', () => {
  test('builds platform commands and only opens when the dashboard build exists', () => {
    expect(buildBrowserOpenCommand('http://127.0.0.1:4782/', 'win32')).toEqual({ command: 'cmd', args: ['/c', 'start', '', 'http://127.0.0.1:4782/'] });
    expect(buildBrowserOpenCommand('http://127.0.0.1:4782/', 'darwin')).toEqual({ command: 'open', args: ['http://127.0.0.1:4782/'] });
    expect(buildBrowserOpenCommand('http://127.0.0.1:4782/', 'linux')).toEqual({ command: 'xdg-open', args: ['http://127.0.0.1:4782/'] });
    const dir = mkdtempSync(join(tmpdir(), 'tb-open-'));
    try {
      const index = join(dir, 'index.html');
      const child = fakeChild(555);
      const spawnFn = jest.fn(() => child);
      expect(openDashboardBrowser('http://127.0.0.1:4782/', index, { platform: 'win32', spawnFn: spawnFn as any })).toBe(false);
      expect(spawnFn).not.toHaveBeenCalled();
      writeFileSync(index, '<html></html>');
      expect(openDashboardBrowser('http://127.0.0.1:4782/', index, { platform: 'win32', spawnFn: spawnFn as any })).toBe(true);
      expect((spawnFn.mock.calls[0] as any)[0]).toBe('cmd');
      expect((spawnFn.mock.calls[0] as any)[1]).toEqual(['/c', 'start', '', 'http://127.0.0.1:4782/']);
      expect(child.unref).toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('worker supervisor', () => {
  const originalPlatform = process.platform;
  test('spawns the local worker with mapped platform, capacity and worker role', () => {
    const child = fakeChild(111);
    const spawnFn = jest.fn(() => child);
    const supervisor = new WorkerSupervisor({
      mainPath: 'dist/main.js', capacity: 3, enabled: true, env: { REDIS_URL: 'redis://127.0.0.1:6379' },
      platform: 'win32', spawnFn: spawnFn as any, exists: () => true, log: { info: jest.fn(), warn: jest.fn() }, backoffMs: [1000],
    });
    supervisor.start();
    supervisor.start();
    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [execPath, args, options] = spawnFn.mock.calls[0] as any;
    expect(execPath).toBe(process.execPath);
    expect(args).toEqual(['dist/main.js']);
    expect(options.env).toMatchObject({
      BOT_ROLE: 'worker', WORKER_PLATFORM: 'windows', REDIS_URL: 'redis://127.0.0.1:6379',
      MAX_SESSIONS: '3', CONTROL_API_ENABLED: 'false',
    });
    expect(options).toMatchObject({ windowsHide: true });
    expect(supervisor.status()).toMatchObject({ enabled: true, running: true, pid: 111, restarts: 0, capacity: 3, lastExitCode: null });
    expect(workerPlatformFor('darwin')).toBe('macos');
    expect(workerPlatformFor('linux')).toBe('linux');
    expect(workerPlatformFor(originalPlatform)).toBeTruthy();
  });

  test('restarts on unexpected exit with capped backoff and stops without restarting', async () => {
    jest.useFakeTimers();
    try {
      const children = [fakeChild(201), fakeChild(202), fakeChild(203)];
      let index = 0;
      const spawnFn = jest.fn(() => children[index++]);
      const supervisor = new WorkerSupervisor({
        mainPath: 'dist/main.js', capacity: 2, platform: 'linux', env: {}, spawnFn: spawnFn as any,
        exists: () => true, log: { info: jest.fn(), warn: jest.fn() }, backoffMs: [1000, 2500],
      });
      supervisor.start();
      expect(spawnFn).toHaveBeenCalledTimes(1);
      children[0].emit('exit', 1, null);
      expect(supervisor.status()).toMatchObject({ running: false, restarts: 1, lastExitCode: 1 });
      jest.advanceTimersByTime(999);
      expect(spawnFn).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      expect(spawnFn).toHaveBeenCalledTimes(2);
      expect(supervisor.status()).toMatchObject({ running: true, pid: 202, restarts: 1 });
      children[1].emit('exit', 2, null);
      expect(supervisor.status().restarts).toBe(2);
      jest.advanceTimersByTime(2500);
      expect(spawnFn).toHaveBeenCalledTimes(3);

      const stopping = supervisor.stop();
      children[2].emit('exit', 0, 'SIGTERM');
      await stopping;
      expect(supervisor.status()).toMatchObject({ running: false, lastExitCode: 0 });
      expect(children[2].kill).toHaveBeenCalledWith('SIGTERM');
      jest.advanceTimersByTime(60000);
      expect(spawnFn).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  test('removes stale worker heartbeat on crash before restarting and redacts worker logs', async () => {
    jest.useFakeTimers();
    try {
      const first = fakeChild(401);
      const second = fakeChild(402);
      let spawnCount = 0;
      const spawnFn = jest.fn(() => (++spawnCount === 1 ? first : second));
      const removeWorker = jest.fn();
      const log = { info: jest.fn(), warn: jest.fn() };
      const supervisor = new WorkerSupervisor({
        mainPath: 'dist/main.js', capacity: 2, hostname: 'host-a', removeWorker,
        spawnFn: spawnFn as any, exists: () => true, log, backoffMs: [1000],
      });
      supervisor.start();
      first.emit('exit', 1, null);
      await flushMicrotasks();
      expect(removeWorker).toHaveBeenCalledWith('host-a-401');
      expect(supervisor.status()).toMatchObject({ running: false, restarts: 1, lastExitCode: 1 });
      jest.advanceTimersByTime(1000);
      expect(spawnFn).toHaveBeenCalledTimes(2);
      expect(supervisor.status()).toMatchObject({ running: true, pid: 402 });
      first.stdout.emit('data', Buffer.from('info: Session completed successfully {"id":"s1","status":200,"finalUrl":"http://alice:pw@host.test:8080/path?token=abc#frag","note":"keep"}\n'));
      first.stderr.emit('data', Buffer.from('warn: click -> http://user:pass@other.test/about?secret=1\n'));
      second.kill = jest.fn(() => { second.emit('exit', 0, 'SIGTERM'); });
      await supervisor.stop();
      const infoMessages = log.info.mock.calls.map(call => String(call[0]));
      const warnMessages = log.warn.mock.calls.map(call => String(call[0]));
      const all = [...infoMessages, ...warnMessages].join('\n');
      expect(all).not.toContain('alice');
      expect(all).not.toContain('token=abc');
      expect(all).not.toContain('secret=1');
      expect(all).not.toContain('user:pass');
      expect(all).toContain('http://host.test:8080/path');
      const jsonLine = infoMessages.find(message => message.includes('{'))!;
      const parsed = JSON.parse(jsonLine.slice(jsonLine.indexOf('{')));
      expect(parsed).toEqual({ id: 's1', status: 200, finalUrl: 'http://host.test:8080/path', note: 'keep' });
    } finally {
      jest.useRealTimers();
    }
  });

  test('disabled supervisor does not start and clears pending restart on stop', async () => {
    const spawnFn = jest.fn();
    const disabled = new WorkerSupervisor({ mainPath: 'dist/main.js', capacity: 2, enabled: false, spawnFn: spawnFn as any, exists: () => true, log: { info: jest.fn(), warn: jest.fn() } });
    disabled.start();
    expect(spawnFn).not.toHaveBeenCalled();
    expect(disabled.status()).toMatchObject({ enabled: false, running: false, pid: null });

    jest.useFakeTimers();
    try {
      const child = fakeChild(301);
      const spawn = jest.fn(() => child);
      const supervisor = new WorkerSupervisor({ mainPath: 'dist/main.js', capacity: 2, spawnFn: spawn as any, exists: () => true, log: { info: jest.fn(), warn: jest.fn() }, backoffMs: [1000] });
      supervisor.start();
      child.emit('exit', 9, null);
      expect(supervisor.status().restarts).toBe(1);
      const stopping = supervisor.stop();
      child.emit('exit', 0, null);
      await stopping;
      jest.advanceTimersByTime(5000);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('WorkerRegistry stale heartbeat filtering', () => {
  test('filters workers whose heartbeat is older than the TTL', async () => {
    const base = {
      platform: 'windows', architecture: 'x64', browsers: [], containerized: false, mobile: false,
      gpuAvailable: false, maxConcurrentSessions: 2, version: '2.1.0', protocolVersion: 1,
    };
    const fresh = JSON.stringify({ ...base, workerId: 'host-fresh', heartbeatAt: new Date().toISOString() });
    const stale = JSON.stringify({ ...base, workerId: 'host-stale', heartbeatAt: new Date(Date.now() - 120000).toISOString() });
    const fakeRedis = {
      keys: jest.fn(async () => ['traffic:workers:host-fresh', 'traffic:workers:host-stale']),
      mget: jest.fn(async () => [fresh, stale]),
      pipeline: jest.fn(() => ({ exec: jest.fn(async () => []) })),
    };
    WorkerRegistry.initialize(fakeRedis as any);
    try {
      const workers = await WorkerRegistry.getAvailableWorkers();
      expect(workers.map(worker => worker.workerId)).toEqual(['host-fresh']);
    } finally {
      await WorkerRegistry.close();
    }
  });
});

describe('LocalServices automation status', () => {
  test('manages local Redis, imports proxies and exposes the automation contract', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tb-services-'));
    const proxyFile = join(dir, 'proxy.txt');
    writeFileSync(proxyFile, '1.2.3.4:8080\n5.6.7.8:3128:alice:s3cretPass\n');
    const redisExe = join(dir, 'redis-server.exe');
    writeFileSync(redisExe, '');
    const logs: string[] = [];
    const log = { info: jest.fn((m: string) => logs.push(m)), warn: jest.fn((m: string) => logs.push(m)) };
    const records: any[] = [];
    const store: ProxyImportStore = {
      list: async () => records,
      add: async record => { const saved = { ...record, id: String(records.length + 1) }; records.push(saved); return saved; },
    };
    const redisChild = fakeChild(999);
    const spawnRedis = jest.fn(() => redisChild);
    const ping = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const services = new LocalServices({
      env: {
        REDIS_URL: 'redis://127.0.0.1:6380',
        REDIS_SERVER_PATH: redisExe,
        AUTO_WORKER: 'false',
        AUTO_IMPORT_PROXIES: 'true',
        PROXY_IMPORT_FILE: proxyFile,
        AUTO_OPEN_BROWSER: 'false',
      },
      homeDirectory: dir,
      rootDir: dir,
      store,
      ping,
      spawnRedis: spawnRedis as any,
      log,
      exists: () => true,
    });
    try {
      await services.startRedis();
      expect(services.automation).toMatchObject({ autoRedis: true, redisManaged: true, autoWorker: false, browserOpen: false });
      await services.start(4782);
      await services.stop();
      const status = services.automation;
      expect(status.localWorker).toEqual({ enabled: false, running: false, pid: null, restarts: 0, capacity: 2, lastExitCode: null });
      expect(status.proxyImport).toMatchObject({ enabled: true, file: resolve(proxyFile), imported: 2, skipped: 0, total: 2 });
      expect(status.proxyImport.at).toEqual(expect.any(String));
      services.recordProxyImport({ imported: 4, skipped: 1, total: 5, source: 'C:\\tmp\\manual.txt' });
      expect(services.automation.proxyImport).toMatchObject({
        enabled: true, file: 'C:\\tmp\\manual.txt', imported: 4, skipped: 1, total: 5,
      });
      expect(services.automation.proxyImport.at).toEqual(expect.any(String));
      expect(JSON.stringify(logs)).not.toContain('alice');
      expect(JSON.stringify(logs)).not.toContain('s3cretPass');
      expect(spawnRedis).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('toggles the local worker at runtime without changing Redis settings', async () => {
    const child = fakeChild(777);
    child.kill = jest.fn((signal?: string) => { child.emit('exit', 0, signal ?? null); });
    const spawnWorker = jest.fn(() => child);
    const removeWorker = jest.fn();
    const services = new LocalServices({
      env: { AUTO_WORKER: 'false', AUTO_IMPORT_PROXIES: 'false', AUTO_OPEN_BROWSER: 'false' },
      rootDir: tmpdir(),
      exists: () => true,
      spawnWorker: spawnWorker as any,
      hostname: 'testhost',
      removeWorker,
      log: { info: jest.fn(), warn: jest.fn() },
      store: { list: async () => [], add: async () => undefined },
    });
    await services.start(4782);
    expect(spawnWorker).not.toHaveBeenCalled();
    expect(services.automation).toMatchObject({ autoWorker: false, localWorker: { enabled: false, running: false } });
    await expect(services.setAutoWorker(true)).resolves.toBe(true);
    expect(spawnWorker).toHaveBeenCalledTimes(1);
    expect(services.automation).toMatchObject({ autoWorker: true, localWorker: { enabled: true, running: true, pid: 777 } });
    await expect(services.setAutoWorker(false)).resolves.toBe(false);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(removeWorker).toHaveBeenCalledWith('testhost-777');
    expect(services.automation).toMatchObject({ autoWorker: false, localWorker: { enabled: false, running: false, pid: null } });
    await services.stop();
  });
  test('skips Redis spawn when disabled, non-local or credentials are present', async () => {
    const log = { info: jest.fn(), warn: jest.fn() };
    const spawnRedis = jest.fn();
    const disabled = new LocalServices({
      env: { REDIS_URL: 'redis://127.0.0.1:6380', AUTO_START_REDIS: 'false', AUTO_WORKER: 'false', AUTO_IMPORT_PROXIES: 'false' },
      rootDir: tmpdir(), ping: jest.fn().mockResolvedValue(false), spawnRedis: spawnRedis as any, log,
      store: { list: async () => [], add: async () => undefined },
    });
    await disabled.startRedis();
    expect(disabled.automation.redisManaged).toBe(false);
    expect(disabled.automation.autoRedis).toBe(false);
    expect(spawnRedis).not.toHaveBeenCalled();

    const remote = new LocalServices({
      env: { REDIS_URL: 'redis://10.0.0.2:6379', AUTO_WORKER: 'false', AUTO_IMPORT_PROXIES: 'false' },
      rootDir: tmpdir(), ping: jest.fn().mockResolvedValue(false), spawnRedis: spawnRedis as any, log,
      store: { list: async () => [], add: async () => undefined },
    });
    await remote.startRedis();
    expect(spawnRedis).not.toHaveBeenCalled();
    expect(remote.automation.redisManaged).toBe(false);

    const auth = new LocalServices({
      env: { REDIS_URL: 'redis://:secret@127.0.0.1:6380', AUTO_WORKER: 'false', AUTO_IMPORT_PROXIES: 'false' },
      rootDir: tmpdir(), ping: jest.fn().mockResolvedValue(false), spawnRedis: spawnRedis as any, log,
      store: { list: async () => [], add: async () => undefined },
    });
    await auth.startRedis();
    expect(spawnRedis).not.toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('secret');
  });
});
