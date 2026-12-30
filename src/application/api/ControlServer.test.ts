import { WebSocket } from 'ws';
import { get } from 'http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { ControlServer } from './ControlServer';
import { ControlSnapshot, ControlEvent } from '../../domain/control/ControlContract';
import { controlCookieHeader, loadControlToken, tokenFromCookie, validOrigin, validToken } from './ControlAuth';
import { publicUrl } from './ControlState';
import { QueueService } from '../../infrastructure/queue/QueueService';
import { EnrollmentService } from '../../infrastructure/worker/EnrollmentService';
import { proxyStore } from '../proxies/ProxyStore';
import { campaignStore } from '../campaigns/CampaignStore';

test('installation token is persistent, private, and compared safely', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trafficbot-auth-'));
  const first = await loadControlToken(directory);
  expect(first).toMatch(/^[a-f0-9]{64}$/); expect(await loadControlToken(directory)).toBe(first);
  expect(await readFile(join(directory, 'control-token'), 'utf8')).toBe(first);
  if (process.platform !== 'win32') expect((await stat(join(directory, 'control-token'))).mode & 0o777).toBe(0o600);
  expect(validToken(first, first)).toBe(true); expect(validToken('x', first)).toBe(false);
  expect(validOrigin('https://evil.example')).toBe(false); expect(validOrigin('http://127.0.0.1:4782')).toBe(true);
  expect(validOrigin('http://127.0.0.1:1420')).toBe(false);
  expect(controlCookieHeader('abc123')).toBe('tb_control=abc123; HttpOnly; SameSite=Strict; Path=/');
  expect(tokenFromCookie('other=1; tb_control=abc123; x=2')).toBe('abc123');
  expect(tokenFromCookie('other=1')).toBeUndefined();
  expect(publicUrl('https://name:secret@example.com/page?token=secret#secret')).toBe('https://example.com/page');
});

(process.env.RUN_CONTROL_TESTS === '1' ? describe : describe.skip)('loopback Control API', () => {
  let server: ControlServer, url: string, state: ControlSnapshot;
  const token = 'a'.repeat(64), shutdown = jest.fn(async () => undefined), submit = jest.fn(async () => 'session-1');
  const headers = { Authorization: `Bearer ${token}` };
  beforeEach(async () => {
    shutdown.mockClear(); submit.mockClear();
    state = { system: { application: 'trafficbot', apiVersion: 1, status: 'healthy', redis: 'ready', uptimeSeconds: 1, platform: 'darwin', updatedAt: new Date().toISOString(), counts: { active: 0, queued: 0, completedToday: 0, failed: 0, workers: 1, capacity: 2 } }, workers: [{ id: 'mac-1', platform: 'macos', architecture: 'arm64', runtime: 'native', browsers: [{ browser: 'chrome', version: '140' }], capacity: 2, active: 0, heartbeatAt: null, health: 'healthy', status: 'online', version: '2.0.1', protocolVersion: 1, compatibility: 'compatible', rollbackAvailable: false, rollbackVersion: null }], sessions: [], queues: [{ id: 'q1', platform: 'macos', label: 'macOS', waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 }] };
    server = new ControlServer({ snapshot: async () => structuredClone(state), submit }, { token, shutdown, intervalMs: 60000 });
    url = `http://127.0.0.1:${await server.start(0)}`;
  });
  afterEach(async () => { await server.stop(); jest.restoreAllMocks(); });
  test('enrollment accepts its single-use capability without exposing management routes', async () => {
    jest.spyOn(QueueService, 'getRedis').mockReturnValue({} as ReturnType<typeof QueueService.getRedis>);
    jest.spyOn(EnrollmentService, 'initialize').mockImplementation(() => undefined);
    const consume = jest.spyOn(EnrollmentService, 'consumeToken').mockResolvedValue(true);
    const response = await fetch(`${url}/api/workers/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'b'.repeat(64) }) });
    expect(response.status).toBe(200); expect(consume).toHaveBeenCalledWith('b'.repeat(64));
    expect((await fetch(`${url}/api/workers`)).status).toBe(401);
  });
  test('exposes local automation status in system and snapshot responses', async () => {
    const automation = {
      autoRedis: true,
      redisManaged: true,
      autoWorker: true,
      localWorker: { enabled: true, running: true, pid: 1234, restarts: 1, capacity: 2, lastExitCode: 0 },
      proxyImport: { enabled: true, file: null, imported: 0, skipped: 0, total: 0, at: null },
      browserOpen: false,
    };
    const scoped = new ControlServer({ snapshot: async () => structuredClone(state), submit }, { token, automation: () => automation, intervalMs: 60000 });
    const scopedUrl = `http://127.0.0.1:${await scoped.start(0)}`;
    try {
      const system = await (await fetch(`${scopedUrl}/api/system`, { headers })).json();
      expect(system.automation).toEqual(automation);
      expect(system.application).toBe('trafficbot');
      expect(system.counts).toEqual(state.system.counts);
      const snapshot = await (await fetch(`${scopedUrl}/api/snapshot`, { headers })).json();
      expect(snapshot.system.automation).toEqual(automation);
    } finally {
      await scoped.stop();
    }
  });
  test('supports optional runtime auto-worker toggle and returns JSON error details', async () => {
    const setAutoWorker = jest.fn(async (enabled: boolean) => {
      state.system.counts.workers = enabled ? 1 : 0;
      return enabled;
    });
    const automation = {
      autoRedis: true, redisManaged: false, autoWorker: false,
      localWorker: { enabled: false, running: false, pid: null, restarts: 0, capacity: 2, lastExitCode: null },
      proxyImport: { enabled: true, file: null, imported: 0, skipped: 0, total: 0, at: null },
      browserOpen: false,
    };
    const scoped = new ControlServer({ snapshot: async () => structuredClone(state), submit }, { token, automation: () => automation, setAutoWorker, intervalMs: 60000 });
    const scopedUrl = `http://127.0.0.1:${await scoped.start(0)}`;
    try {
      expect((await fetch(`${scopedUrl}/api/automation/auto-worker`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) })).status).toBe(401);
      const invalid = await fetch(`${scopedUrl}/api/automation/auto-worker`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: 'yes' }) });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ error: expect.any(String), detail: expect.any(String) });
      const enabled = await fetch(`${scopedUrl}/api/automation/auto-worker`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
      expect(enabled.status).toBe(200);
      expect(await enabled.json()).toEqual({ enabled: true });
      expect(setAutoWorker).toHaveBeenCalledWith(true);
      expect((await (await fetch(`${scopedUrl}/api/system`, { headers })).json()).counts.workers).toBe(1);
      const disabled = await fetch(`${scopedUrl}/api/automation/auto-worker`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
      expect(await disabled.json()).toEqual({ enabled: false });
      expect((await (await fetch(`${scopedUrl}/api/system`, { headers })).json()).counts.workers).toBe(0);
      const missing = await fetch(`${url}/api/automation/auto-worker`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ error: expect.any(String), detail: expect.any(String) });
      const badImport = await fetch(`${url}/api/proxies/import-local`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ file: 42 }) });
      expect(await badImport.json()).toMatchObject({ error: expect.any(String), detail: expect.any(String) });
    } finally {
      await scoped.stop();
    }
  });
  test('updates automation proxyImport after manual import-local', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'trafficbot-proxy-status-'));
    const file = join(dir, 'proxy.txt');
    await writeFile(file, '1.2.3.4:8080\nbad-line\n');
    const records: any[] = [];
    jest.spyOn(proxyStore, 'list').mockImplementation(async () => records.map(({ password: _password, ...record }) => record));
    jest.spyOn(proxyStore, 'add').mockImplementation(async record => {
      const saved = { ...record, id: `proxy-${records.length + 1}` };
      records.push(saved);
      return saved as any;
    });
    let automation: any = {
      autoRedis: true, redisManaged: true, autoWorker: true,
      localWorker: { enabled: true, running: true, pid: 100, restarts: 0, capacity: 2, lastExitCode: null },
      proxyImport: { enabled: true, file: null, imported: 0, skipped: 0, total: 0, at: null },
      browserOpen: false,
    };
    const recordProxyImport = jest.fn((result: { source: string; imported: number; skipped: number; total: number }) => {
      automation = {
        ...automation,
        proxyImport: { enabled: true, file: result.source, imported: result.imported, skipped: result.skipped, total: result.total, at: new Date().toISOString() },
      };
    });
    const scoped = new ControlServer({ snapshot: async () => structuredClone(state), submit }, { token, automation: () => automation, recordProxyImport, intervalMs: 60000 });
    const scopedUrl = `http://127.0.0.1:${await scoped.start(0)}`;
    try {
      const response = await fetch(`${scopedUrl}/api/proxies/import-local`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ file }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ imported: 1, skipped: 1, total: 2, source: file });
      expect(recordProxyImport).toHaveBeenCalledWith({ imported: 1, skipped: 1, total: 2, source: file });
      const system = await (await fetch(`${scopedUrl}/api/system`, { headers })).json();
      expect(system.automation.proxyImport).toMatchObject({ enabled: true, file, imported: 1, skipped: 1, total: 2 });
      expect(system.automation.proxyImport.at).toEqual(expect.any(String));
    } finally {
      await scoped.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
  test('imports local proxy files idempotently and rejects invalid paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'trafficbot-proxy-api-'));
    const file = join(dir, 'proxy.txt');
    await writeFile(file, '1.2.3.4:8080\n5.6.7.8:3128:user:pass\nbad-line\n');
    const records: any[] = [];
    jest.spyOn(proxyStore, 'list').mockImplementation(async () => records.map(({ password: _password, ...record }) => record));
    jest.spyOn(proxyStore, 'add').mockImplementation(async record => {
      const saved = { ...record, id: `proxy-${records.length + 1}` };
      records.push(saved);
      return saved as any;
    });
    const importLocal = (body?: unknown) => fetch(`${url}/api/proxies/import-local`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    try {
      expect((await fetch(`${url}/api/proxies/import-local`, { method: 'POST' })).status).toBe(401);
      const first = await importLocal({ file });
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ imported: 2, skipped: 1, total: 3, source: file });
      const second = await importLocal({ file });
      expect(await second.json()).toEqual({ imported: 0, skipped: 3, total: 3, source: file });
      const bulk = await fetch(`${url}/api/proxies/bulk`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify([
          { protocol: 'http', host: '1.2.3.4', port: 8080 },
          { protocol: 'http', host: '9.9.9.9', port: 80, username: 'u2', password: 'p2' },
        ]),
      });
      expect(bulk.status).toBe(200);
      expect(await bulk.json()).toEqual({ added: 1, skipped: 1 });
      expect((await importLocal({ file: 'http://example.com/proxy.txt' })).status).toBe(400);
      expect((await importLocal({ file: dir })).status).toBe(400);
      expect((await importLocal({ file: join(dir, 'missing.txt') })).status).toBe(400);
      expect((await importLocal({ file: 42 })).status).toBe(400);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test('settings reject arbitrary keys and profile deletion rejects traversal', async () => {
    expect((await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeOptions: '--inspect' }) })).status).toBe(400);
    expect((await fetch(`${url}/api/profiles/${encodeURIComponent('../outside')}`, { method: 'DELETE', headers })).status).toBe(400);
  });
  test('requires authentication, rejects foreign origins and DNS rebinding', async () => {
    expect((await fetch(`${url}/api/system`)).status).toBe(401);
    expect((await fetch(`${url}/api/system`, { headers: { ...headers, Origin: 'https://evil.example' } })).status).toBe(403);
    const rebound = await new Promise<number | undefined>((resolve, reject) => { get(`${url}/api/system`, { headers: { ...headers, Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
    expect(rebound).toBe(403);
    expect((await fetch(`${url}/api/system`, { headers })).status).toBe(200);
    await expect(server.start(0, '0.0.0.0')).rejects.toThrow('127.0.0.1');
  });
  test('campaigns accept all-enabled proxy pools without proxyIds and validate availability', async () => {
    const baseCampaign = {
      name: 'Large pool', url: 'http://127.0.0.1/fixture', targets: ['http://127.0.0.1/fixture'],
      concurrency: 2, totalSessions: 5, durationMinutes: 3, intensity: 'medium', behaviorModel: 'generic',
      persistent: false, proxyMode: 'pool', proxySelection: 'all-enabled', schedule: { mode: 'immediate' },
    };
    const create = jest.spyOn(campaignStore, 'create').mockImplementation(async options => ({
      id: 'bda6f878-b1d9-4f18-8d4f-3d08c1d00651', status: 'draft',
      stats: { totalQueued: 0, totalCompleted: 0, totalFailed: 0, lastRunAt: null },
      createdAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T00:00:00.000Z', ...options,
    }) as any);
    const list = jest.spyOn(proxyStore, 'list').mockResolvedValue([]);
    const denied = await fetch(`${url}/api/campaigns`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(baseCampaign) });
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ error: 'No enabled proxies available', detail: expect.stringContaining('proxy') });
    expect(create).not.toHaveBeenCalled();

    list.mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000001', protocol: 'http', host: '127.0.0.1', port: 8080, enabled: true, status: 'healthy', consecutiveFailures: 0 }]);
    const created = await fetch(`${url}/api/campaigns`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(baseCampaign) });
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody).toMatchObject({ proxyMode: 'pool', proxySelection: 'all-enabled' });
    expect(createdBody.proxyIds).toBeUndefined();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ proxySelection: 'all-enabled' }));
    expect(create.mock.calls[0][0].proxyIds).toBeUndefined();

    const legacy = await fetch(`${url}/api/campaigns`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...baseCampaign, proxySelection: undefined, proxyIds: ['00000000-0000-4000-8000-000000000001'] }),
    });
    expect(legacy.status).toBe(201);
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ proxySelection: 'ids', proxyIds: ['00000000-0000-4000-8000-000000000001'] }));

    const previous = {
      ...createdBody, id: 'c0ffee00-0000-4000-8000-000000000001', status: 'draft', proxySelection: 'ids',
      proxyIds: ['00000000-0000-4000-8000-000000000001'],
      stats: { totalQueued: 0, totalCompleted: 0, totalFailed: 0, lastRunAt: null },
      createdAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T00:00:00.000Z',
    };
    jest.spyOn(campaignStore, 'get').mockResolvedValue(previous as any);
    const update = jest.spyOn(campaignStore, 'update').mockImplementation(async (_id, patch) => ({ ...previous, ...patch }));
    const put = await fetch(`${url}/api/campaigns/${previous.id}`, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ proxySelection: 'all-enabled' }),
    });
    expect(put.status).toBe(200);
    const updatedBody = await put.json();
    expect(updatedBody).toMatchObject({ proxySelection: 'all-enabled' });
    expect(updatedBody.proxyIds).toBeUndefined();
    expect(update).toHaveBeenCalledWith(previous.id, expect.objectContaining({ proxySelection: 'all-enabled' }));
    expect(update.mock.calls[0][1].proxyIds).toBeUndefined();
  });
  test('PATCH active rejects an empty or unavailable all-enabled pool with JSON detail', async () => {
    const redis = { status: 'ready', hsetnx: jest.fn(async () => 1), set: jest.fn(async () => 'OK'), del: jest.fn(async () => 1) };
    jest.spyOn(QueueService, 'getRedis').mockReturnValue(redis as unknown as ReturnType<typeof QueueService.getRedis>);
    const previous = {
      id: 'bda6f878-b1d9-4f18-8d4f-3d08c1d00651', name: 'Large pool', status: 'draft', url: 'http://127.0.0.1/fixture',
      targets: ['http://127.0.0.1/fixture'], concurrency: 2, totalSessions: 5, durationMinutes: 3, intensity: 'medium',
      behaviorModel: 'generic', persistent: false, proxyMode: 'pool', proxySelection: 'all-enabled',
      schedule: { mode: 'immediate' }, stats: { totalQueued: 0, totalCompleted: 0, totalFailed: 0, lastRunAt: null },
      createdAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T00:00:00.000Z',
    } as any;
    jest.spyOn(campaignStore, 'get').mockResolvedValue(previous);
    const update = jest.spyOn(campaignStore, 'update').mockImplementation(async (_id, patch) => ({ ...previous, ...patch }));
    const list = jest.spyOn(proxyStore, 'list').mockResolvedValue([]);
    const patchStatus = (status: string) => fetch(`${url}/api/campaigns/${previous.id}/status`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
    });
    for (const proxies of [[], [{ id: '00000000-0000-4000-8000-000000000001', protocol: 'http', host: '127.0.0.1', port: 8080, enabled: false, status: 'healthy', consecutiveFailures: 0 }, { id: '00000000-0000-4000-8000-000000000002', protocol: 'http', host: '127.0.0.1', port: 8081, enabled: true, status: 'unavailable', consecutiveFailures: 5 }]]) {
      list.mockResolvedValue(proxies as any);
      const response = await patchStatus('active');
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: 'No enabled proxies available', detail: expect.any(String) });
      expect(update).not.toHaveBeenCalled();
    }
    list.mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000001', protocol: 'http', host: '127.0.0.1', port: 8080, enabled: true, status: 'healthy', consecutiveFailures: 0 }] as any);
    const ok = await patchStatus('active');
    expect(ok.status).toBe(200);
    expect(update).toHaveBeenCalledWith(previous.id, expect.objectContaining({ status: 'active' }));
    expect(redis.set).toHaveBeenCalledWith(`traffic:campaign-status:${previous.id}`, 'active');
  });
  test('returns actionable JSON details for oversized and malformed request bodies', async () => {
    const malformed = await fetch(`${url}/api/campaigns`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{"name":',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: 'Malformed JSON body', detail: expect.any(String) });

    const oversized = await fetch(`${url}/api/campaigns`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'x'.repeat(1024 * 1024 + 100) }),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ error: 'Request body too large', detail: expect.stringContaining('1 MB') });
  });
  test('returns workers, sessions, queue stats and details', async () => {
    for (const kind of ['workers', 'sessions', 'queues'] as const) expect(await (await fetch(`${url}/api/${kind}`, { headers })).json()).toEqual(state[kind]);
    expect(await (await fetch(`${url}/api/workers/mac-1`, { headers })).json()).toEqual(state.workers[0]);
    expect((await fetch(`${url}/api/sessions/missing`, { headers })).status).toBe(404);
  });
  test('validates scheduling commands and refuses unsafe shutdown', async () => {
    expect((await fetch(`${url}/api/sessions`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'file:///etc/passwd' }) })).status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
    state.system.counts.active = 1;
    expect((await fetch(`${url}/api/engine/shutdown`, { method: 'POST', headers })).status).toBe(409);
    state.system.counts.active = 0; state.system.redis = 'unavailable';
    expect((await fetch(`${url}/api/engine/shutdown`, { method: 'POST', headers })).status).toBe(409);
    expect(shutdown).not.toHaveBeenCalled(); state.system.redis = 'ready';
    expect((await fetch(`${url}/api/engine/shutdown`, { method: 'POST', headers })).status).toBe(202);
    await new Promise(resolve => setImmediate(resolve)); expect(shutdown).toHaveBeenCalledTimes(1);
  });
  test('streams an initial snapshot, normalized updates and reconnect snapshots', async () => {
    const events: ControlEvent[] = [];
    const ws = new WebSocket(url.replace('http:', 'ws:') + '/events', ['trafficbot', token]);
    await new Promise<void>((resolve, reject) => { ws.on('error', reject); ws.on('message', raw => { events.push(JSON.parse(raw.toString())); resolve(); }); });
    expect(events[0].type).toBe('snapshot');
    state.workers = []; await server.refresh();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(events.some(e => e.type === 'worker.offline' && e.workerId === 'mac-1')).toBe(true);
    ws.close();
    const reconnect = new WebSocket(url.replace('http:', 'ws:') + '/events', ['trafficbot', token]);
    const snapshot = await new Promise<ControlEvent>((resolve, reject) => { reconnect.on('error', reject); reconnect.once('message', raw => resolve(JSON.parse(raw.toString()))); });
    expect(snapshot).toMatchObject({ type: 'snapshot', data: { workers: [] } }); reconnect.close();
  });
  test('rejects an unauthenticated WebSocket', async () => {
    const ws = new WebSocket(url.replace('http:', 'ws:') + '/events');
    await expect(new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); })).rejects.toThrow('401');
  });
  test('accepts dashboard loopback origins and CONTROL_WEB_ORIGINS overrides', async () => {
    const previousPort = process.env.CONTROL_PORT;
    const previousOrigins = process.env.CONTROL_WEB_ORIGINS;
    try {
      delete process.env.CONTROL_PORT;
      delete process.env.CONTROL_WEB_ORIGINS;
      expect(validOrigin('http://127.0.0.1:4782')).toBe(true);
      expect(validOrigin('http://localhost:4782')).toBe(true);
      expect(validOrigin('http://127.0.0.1:5173')).toBe(true);
      expect(validOrigin('http://localhost:5173')).toBe(true);
      expect(validOrigin('http://127.0.0.1:1420')).toBe(false);
      process.env.CONTROL_PORT = '5000';
      expect(validOrigin('http://127.0.0.1:5000')).toBe(true);
      process.env.CONTROL_WEB_ORIGINS = 'http://127.0.0.1:5173, javascript:alert(1)';
      expect(validOrigin('http://127.0.0.1:5173')).toBe(true);
      expect(validOrigin('javascript:alert(1)')).toBe(false);
      expect((await fetch(`${url}/api/system`, { headers: { ...headers, Origin: 'http://127.0.0.1:4782' } })).status).toBe(200);
      expect((await fetch(`${url}/api/system`, { headers: { ...headers, Origin: 'http://127.0.0.1:1420' } })).status).toBe(403);
    } finally {
      if (previousPort === undefined) delete process.env.CONTROL_PORT; else process.env.CONTROL_PORT = previousPort;
      if (previousOrigins === undefined) delete process.env.CONTROL_WEB_ORIGINS; else process.env.CONTROL_WEB_ORIGINS = previousOrigins;
    }
  });
  test('serves built dashboard assets and SPA fallback while guarding the API', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'trafficbot-web-'));
    await mkdir(join(directory, 'assets'), { recursive: true });
    await writeFile(join(directory, 'index.html'), '<!doctype html><div id="root">dashboard shell</div>');
    await writeFile(join(directory, 'assets', 'app.js'), 'console.log("dashboard bundle");');
    const webServer = new ControlServer({ snapshot: async () => structuredClone(state), submit }, { token, shutdown, intervalMs: 60000, webDist: directory });
    try {
      const webUrl = `http://127.0.0.1:${await webServer.start(0)}`;
      const root = await fetch(`${webUrl}/`);
      expect(root.status).toBe(200);
      expect(await root.text()).toContain('dashboard shell');
      const asset = await fetch(`${webUrl}/assets/app.js`);
      expect(asset.status).toBe(200);
      expect(await asset.text()).toContain('dashboard bundle');
      const route = await fetch(`${webUrl}/campaigns/123?tab=runs`);
      expect(route.status).toBe(200);
      expect(await route.text()).toContain('dashboard shell');
      expect((await fetch(`${webUrl}/api/system`)).status).toBe(401);
      expect((await fetch(`${webUrl}/api/system`, { headers })).status).toBe(200);
      expect((await fetch(`${webUrl}/api/unknown`, { headers })).status).toBe(404);
      expect(await (await fetch(`${webUrl}/..%2f..%2fpackage.json`)).text()).not.toContain('"name"');
    } finally {
      await webServer.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('explains how to build the dashboard when web/dist is missing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'trafficbot-web-empty-'));
    const webServer = new ControlServer({ snapshot: async () => structuredClone(state), submit }, { token, shutdown, intervalMs: 60000, webDist: directory });
    try {
      const webUrl = `http://127.0.0.1:${await webServer.start(0)}`;
      const response = await fetch(`${webUrl}/`);
      expect(response.status).toBe(503);
      const text = await response.text();
      expect(text).toContain('web dashboard is not built');
      expect(text).toContain('build:web');
    } finally {
      await webServer.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
  test('sets an HttpOnly loopback session cookie and accepts cookie or Bearer auth', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'trafficbot-web-cookie-'));
    await mkdir(join(directory, 'assets'), { recursive: true });
    await writeFile(join(directory, 'index.html'), '<!doctype html><div id="root">cookie dashboard</div>');
    await writeFile(join(directory, 'assets', 'app.js'), 'console.log("cookie bundle");');
    const webServer = new ControlServer({ snapshot: async () => structuredClone(state), submit }, { token, shutdown, intervalMs: 60000, webDist: directory });
    try {
      const webUrl = `http://127.0.0.1:${await webServer.start(0)}`;
      const blockedPage = await fetch(`${webUrl}/`, { headers: { Origin: 'https://evil.example' } });
      expect(blockedPage.status).toBe(403);
      expect(blockedPage.headers.get('set-cookie')).toBeNull();
      const root = await fetch(`${webUrl}/`);
      expect(root.status).toBe(200);
      const setCookie = root.headers.get('set-cookie') || '';
      expect(setCookie).toBe(`tb_control=${token}; HttpOnly; SameSite=Strict; Path=/`);
      const cookie = setCookie.split(';')[0];
      const spa = await fetch(`${webUrl}/campaigns/42`);
      expect(spa.status).toBe(200);
      expect(spa.headers.get('set-cookie')).toContain(`tb_control=${token}`);
      const asset = await fetch(`${webUrl}/assets/app.js`);
      expect(asset.status).toBe(200);
      expect(asset.headers.get('set-cookie')).toBeNull();
      expect((await fetch(`${webUrl}/api/system`)).status).toBe(401);
      expect((await fetch(`${webUrl}/api/system`, { headers: { Cookie: 'tb_control=' + 'b'.repeat(64) } })).status).toBe(401);
      expect((await fetch(`${webUrl}/api/system`, { headers: { Cookie: cookie } })).status).toBe(200);
      expect((await fetch(`${webUrl}/api/system`, { headers })).status).toBe(200);
      expect((await fetch(`${webUrl}/api/system`, { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:4782' } })).status).toBe(200);
      const hostile = await fetch(`${webUrl}/api/settings`, { method: 'PATCH', headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ logLevel: 'debug' }) });
      expect(hostile.status).toBe(403);
      const events: ControlEvent[] = [];
      const ws = new WebSocket(webUrl.replace('http:', 'ws:') + '/events', ['trafficbot'], { headers: { Cookie: cookie } });
      await new Promise<void>((resolve, reject) => { ws.on('error', reject); ws.on('message', raw => { events.push(JSON.parse(raw.toString())); resolve(); }); });
      expect(events[0].type).toBe('snapshot');
      ws.close();
    } finally {
      await webServer.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
