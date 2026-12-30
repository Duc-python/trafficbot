import { spawn as nodeSpawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { hostname as osHostname } from 'os';
import { logger } from '../logging/logger';
import { redactUrls } from '../logging/redact';

export interface LocalWorkerStatus {
  enabled: boolean;
  running: boolean;
  pid: number | null;
  restarts: number;
  capacity: number;
  lastExitCode: number | null;
}

export interface WorkerSupervisorLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

export interface WorkerSupervisorOptions {
  mainPath: string;
  capacity: number;
  enabled?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  execPath?: string;
  spawnFn?: typeof nodeSpawn;
  exists?: (path: string) => boolean;
  log?: WorkerSupervisorLogger;
  backoffMs?: number[];
  stopTimeoutMs?: number;
  hostname?: string;
  /** Remove the exited worker's Redis heartbeat key: receives `<hostname>-<pid>`. */
  removeWorker?: (workerId: string) => Promise<void> | void;
}

export function workerPlatformFor(platform: NodeJS.Platform): 'windows' | 'macos' | 'linux' {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  return 'linux';
}

const DEFAULT_BACKOFF_MS = [1000, 2000, 5000, 10000, 20000, 30000];
const MAX_OUTPUT_LINE = 2000;

/**
 * Supervises the controller-owned local worker process. It restarts the child
 * with capped backoff after unexpected exits and stops it cleanly during
 * controller shutdown.
 */
export class WorkerSupervisor {
  private readonly options: WorkerSupervisorOptions;
  private enabled: boolean;
  private readonly spawnFn: typeof nodeSpawn;
  private readonly exists: (path: string) => boolean;
  private readonly log: WorkerSupervisorLogger;
  private readonly backoffMs: number[];
  private readonly stopTimeoutMs: number;
  private readonly hostname: string;
  private readonly removeWorker?: (workerId: string) => Promise<void> | void;
  private child: ChildProcess | null = null;
  private restartTimer?: NodeJS.Timeout;
  private started = false;
  private stopping = false;
  private restarts = 0;
  private lastExitCode: number | null = null;
  private stopResolvers: Array<() => void> = [];

  constructor(options: WorkerSupervisorOptions) {
    this.options = options;
    this.enabled = options.enabled ?? true;
    this.spawnFn = options.spawnFn ?? nodeSpawn;
    this.exists = options.exists ?? existsSync;
    this.log = options.log ?? {
      info: (message, meta) => logger.info(message, meta),
      warn: (message, meta) => logger.warn(message, meta),
    };
    this.backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 5000;
    this.hostname = options.hostname ?? osHostname();
    this.removeWorker = options.removeWorker;
  }

  status(): LocalWorkerStatus {
    return {
      enabled: this.enabled,
      running: !!this.child,
      pid: this.child?.pid ?? null,
      restarts: this.restarts,
      capacity: this.options.capacity,
      lastExitCode: this.lastExitCode,
    };
  }

  start(): void {
    if (!this.enabled || this.started || this.stopping) return;
    if (!this.exists(this.options.mainPath)) {
      this.log.warn('Local worker entry point not found; run npm run build before starting the controller', { mainPath: this.options.mainPath });
      return;
    }
    this.started = true;
    this.spawnChild();
  }

  private workerEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env, ...this.options.env };
    return {
      ...env,
      BOT_ROLE: 'worker',
      WORKER_PLATFORM: workerPlatformFor(this.options.platform ?? process.platform),
      REDIS_URL: env.REDIS_URL || 'redis://127.0.0.1:6379',
      MAX_SESSIONS: String(this.options.capacity),
      CONTROL_API_ENABLED: 'false',
    };
  }

  private spawnChild(): void {
    let child: ChildProcess;
    try {
      child = this.spawnFn(this.options.execPath ?? process.execPath, [this.options.mainPath], {
        env: this.workerEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      this.log.warn('Failed to start local worker process', { error: error instanceof Error ? error.message : 'spawn failed' });
      this.scheduleRestart();
      return;
    }
    this.child = child;
    this.log.info('Local worker started', { pid: child.pid ?? null, platform: workerPlatformFor(this.options.platform ?? process.platform), capacity: this.options.capacity });

    let settled = false;
    const handleExit = (code: number | null) => {
      if (settled) return;
      settled = true;
      this.onChildExit(child, code);
    };
    child.once('exit', code => handleExit(code));
    child.once('error', error => {
      this.log.warn('Local worker process error', { error: error instanceof Error ? error.message : 'unknown' });
      handleExit(null);
    });
    child.stdout?.on('data', chunk => this.logOutput('info', chunk));
    child.stderr?.on('data', chunk => this.logOutput('warn', chunk));
  }

  private logOutput(level: 'info' | 'warn', chunk: unknown): void {
    const text = String(chunk).replace(/\u001b\[[0-9;]*m/g, '');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      this.log[level](`[local-worker] ${redactUrls(trimmed).slice(0, MAX_OUTPUT_LINE)}`);
    }
  }

  private onChildExit(child: ChildProcess, code: number | null): void {
    if (this.child !== child) return;
    this.child = null;
    this.lastExitCode = code;
    const pid = child.pid ?? null;
    if (pid != null && this.removeWorker) {
      const workerId = `${this.hostname}-${pid}`;
      Promise.resolve()
        .then(() => this.removeWorker!(workerId))
        .catch(error => {
          this.log.warn('Failed to remove stale local worker heartbeat', {
            pid,
            error: error instanceof Error ? error.message : 'unknown',
          });
        })
        .finally(() => this.finishChildExit(code));
      return;
    }
    this.finishChildExit(code);
  }

  private finishChildExit(code: number | null): void {
    const resolvers = this.stopResolvers.splice(0);
    if (this.stopping || !this.enabled) {
      for (const resolve of resolvers) resolve();
      return;
    }
    this.log.warn('Local worker exited unexpectedly', { code, restarts: this.restarts + 1 });
    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    if (this.stopping || !this.enabled || !this.started) return;
    this.restarts += 1;
    const delayMs = this.backoffMs[Math.min(this.restarts - 1, this.backoffMs.length - 1)];
    this.log.warn('Restarting local worker', { delayMs, restarts: this.restarts });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      if (!this.stopping && this.enabled && this.started) this.spawnChild();
    }, delayMs);
  }

  /** Enable supervision at runtime (used by POST /api/automation/auto-worker). */
  enable(): void {
    if (this.stopping) return;
    this.enabled = true;
    if (this.child || this.restartTimer) return;
    if (!this.started) { this.start(); return; }
    if (!this.exists(this.options.mainPath)) {
      this.log.warn('Local worker entry point not found; run npm run build before enabling auto-worker', { mainPath: this.options.mainPath });
      return;
    }
    this.spawnChild();
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
  }

  private stopChild(child: ChildProcess): Promise<void> {
    return new Promise<void>(resolve => {
      let done = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve();
      };
      this.stopResolvers.push(finish);
      try { child.kill('SIGTERM'); } catch { finish(); return; }
      if (done) return;
      timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        finish();
      }, this.stopTimeoutMs);
    });
  }

  /** Stop the managed worker without marking the supervisor as permanently stopped. */
  async pause(): Promise<void> {
    this.enabled = false;
    this.clearRestartTimer();
    const child = this.child;
    if (child) await this.stopChild(child);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearRestartTimer();
    const child = this.child;
    if (child) await this.stopChild(child);
  }
}
