import { existsSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';

export interface AutomationConfig {
  autoRedis: boolean;
  autoWorker: boolean;
  autoImportProxies: boolean;
  autoOpenBrowser: boolean;
  workerCapacity: number;
  redisServerPath?: string;
  proxyImportFile?: string;
  defaultProxyImportFile: string;
}

const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on']);
const FALSE_VALUES = new Set(['0', 'false', 'no', 'off']);

/** Parse an opt-in/opt-out environment flag. Unknown values fall back to the default. */
export function parseEnvFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;
  return fallback;
}

function parseCapacity(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value.trim())) return 2;
  const parsed = Number(value.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) return 2;
  return parsed;
}

/**
 * Deterministic proxy.txt lookup order: regular Desktop first, then a
 * OneDrive-redirected Desktop (OneDrive, OneDriveConsumer, OneDriveCommercial).
 */
export function defaultProxyImportCandidates(
  env: NodeJS.ProcessEnv = process.env,
  homeDirectory: string = homedir(),
): string[] {
  const oneDrive = env.OneDrive?.trim() || join(homeDirectory, 'OneDrive');
  const raw = [
    join(homeDirectory, 'Desktop', 'proxy.txt'),
    join(oneDrive, 'Desktop', 'proxy.txt'),
  ];
  const consumer = env.OneDriveConsumer?.trim();
  if (consumer) raw.push(join(consumer, 'Desktop', 'proxy.txt'));
  const commercial = env.OneDriveCommercial?.trim();
  if (commercial) raw.push(join(commercial, 'Desktop', 'proxy.txt'));
  const seen = new Set<string>();
  return raw.filter(candidate => {
    const key = resolve(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** First existing default candidate, falling back to the regular Desktop path. */
export function resolveDefaultProxyImportFile(
  options: { env?: NodeJS.ProcessEnv; homeDirectory?: string; exists?: (path: string) => boolean } = {},
): string {
  const candidates = defaultProxyImportCandidates(options.env, options.homeDirectory);
  const exists = options.exists ?? existsSync;
  return candidates.find(candidate => exists(candidate)) ?? candidates[0];
}

/**
 * Resolves the local automation toggles used by the controller.
 * AUTO_OPEN_BROWSER, when explicitly set, wins over the --open flag so the
 * launcher can always pass --open while operators can still disable it.
 */
export function resolveAutomationConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = [],
  homeDirectory: string = homedir(),
): AutomationConfig {
  const explicitBrowser = env.AUTO_OPEN_BROWSER;
  const autoOpenBrowser = explicitBrowser !== undefined && explicitBrowser.trim() !== ''
    ? parseEnvFlag(explicitBrowser, false)
    : argv.includes('--open') && !argv.includes('--no-open');
  return {
    autoRedis: parseEnvFlag(env.AUTO_START_REDIS, true),
    autoWorker: parseEnvFlag(env.AUTO_WORKER, true),
    autoImportProxies: parseEnvFlag(env.AUTO_IMPORT_PROXIES, true),
    autoOpenBrowser,
    workerCapacity: parseCapacity(env.AUTO_WORKER_CAPACITY),
    redisServerPath: env.REDIS_SERVER_PATH?.trim() || undefined,
    proxyImportFile: env.PROXY_IMPORT_FILE?.trim() || undefined,
    defaultProxyImportFile: resolveDefaultProxyImportFile({ env, homeDirectory }),
  };
}

/** Resolve the configured or default proxy import file path without checking existence. */
export function configuredProxyImportFile(config: Pick<AutomationConfig, 'proxyImportFile' | 'defaultProxyImportFile'>): string {
  return config.proxyImportFile ? resolve(config.proxyImportFile) : config.defaultProxyImportFile;
}
