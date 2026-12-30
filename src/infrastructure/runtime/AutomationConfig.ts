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
    defaultProxyImportFile: join(homeDirectory, 'Desktop', 'proxy.txt'),
  };
}

/** Resolve the configured or default proxy import file path without checking existence. */
export function configuredProxyImportFile(config: Pick<AutomationConfig, 'proxyImportFile' | 'defaultProxyImportFile'>): string {
  return config.proxyImportFile ? resolve(config.proxyImportFile) : config.defaultProxyImportFile;
}
