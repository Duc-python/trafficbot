import type { ControlSnapshot } from './control'

/** Optional automation block exposed by newer controllers (absent on older backends). */
export interface LocalWorkerAutomation {
  enabled?: boolean
  running?: boolean
  pid?: number | null
  restarts?: number
  capacity?: number
  lastExitCode?: number | null
}

export interface ProxyImportAutomation {
  enabled?: boolean
  file?: string | null
  imported?: number
  skipped?: number
  total?: number
  at?: string | null
}

export interface AutomationView {
  autoRedis?: boolean
  redisManaged?: boolean
  autoWorker?: boolean
  localWorker?: LocalWorkerAutomation
  proxyImport?: ProxyImportAutomation
  browserOpen?: boolean
}

type SnapshotWithAutomation = ControlSnapshot & {
  automation?: AutomationView
  system: ControlSnapshot['system'] & { automation?: AutomationView }
}

/** Reads the automation block from either the snapshot root or system, if present. */
export function getAutomation(data?: ControlSnapshot | null): AutomationView | undefined {
  if (!data) return undefined
  const raw = data as SnapshotWithAutomation
  const candidate = raw.automation ?? raw.system?.automation
  return candidate && typeof candidate === 'object' ? candidate : undefined
}

export interface AutomationState {
  automation?: AutomationView
  hasAutomation: boolean
  redisReady: boolean
  redisStarting: boolean
  autoRedis: boolean
  redisManaged: boolean
  autoWorker: boolean
  localWorker: {
    enabled: boolean
    running: boolean
    pid: number | null
    restarts: number
    capacity: number | null
    lastExitCode: number | null
  }
  proxyImport: {
    enabled: boolean
    file: string | null
    imported: number
    skipped: number
    total: number
    at: string | null
  } | null
  workersOnline: number
  workerOnline: boolean
}

export function deriveAutomation(data?: ControlSnapshot | null): AutomationState {
  const automation = getAutomation(data)
  const lw = automation?.localWorker
  const pi = automation?.proxyImport
  const rawWorkers = data?.workers ?? []
  const now = Date.now()
  const eligibleWorkers = rawWorkers.filter(w => {
    if (w.status === 'disabled' || w.status === 'draining' || w.status === 'offline') return false
    if (w.heartbeatAt) {
      const age = now - new Date(w.heartbeatAt).getTime()
      if (Number.isFinite(age) && age > 30_000) return false
    }
    return true
  })
  const countsWorkers = data?.system?.counts?.workers ?? 0
  const workersOnline = rawWorkers.length > 0 ? eligibleWorkers.length : countsWorkers
  const autoWorker = automation?.autoWorker === true
  const redisReady = data?.system?.redis === 'ready'
  return {
    automation,
    hasAutomation: !!automation,
    redisReady,
    redisStarting: !redisReady && data != null && (automation?.autoRedis === true || automation?.redisManaged === true),
    autoRedis: automation?.autoRedis === true,
    redisManaged: automation?.redisManaged === true,
    autoWorker,
    localWorker: {
      enabled: lw?.enabled ?? autoWorker,
      running: lw?.running === true,
      pid: typeof lw?.pid === 'number' ? lw.pid : null,
      restarts: typeof lw?.restarts === 'number' ? lw.restarts : 0,
      capacity: typeof lw?.capacity === 'number' ? lw.capacity : null,
      lastExitCode: typeof lw?.lastExitCode === 'number' ? lw.lastExitCode : null,
    },
    proxyImport: pi
      ? {
          enabled: pi.enabled === true,
          file: typeof pi.file === 'string' && pi.file ? pi.file : null,
          imported: typeof pi.imported === 'number' ? pi.imported : 0,
          skipped: typeof pi.skipped === 'number' ? pi.skipped : 0,
          total: typeof pi.total === 'number' ? pi.total : typeof pi.imported === 'number' ? pi.imported : 0,
          at: typeof pi.at === 'string' && pi.at ? pi.at : null,
        }
      : null,
    workersOnline,
    workerOnline: workersOnline > 0,
  }
}

/** Last path segment of a Windows/POSIX path, safe for display. */
export function fileName(path?: string | null): string {
  if (!path) return ''
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}
