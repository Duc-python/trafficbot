import { existsSync } from 'fs';
import { join } from 'path';
import { WorkerCapabilities } from '../../domain/entities/WorkerContract';

function cleanEnvPath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const unquoted = value.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  return unquoted || undefined;
}

export function localExecutableCandidates(browser: 'chrome' | 'edge', hostOS: string): string[] {
  if (hostOS === 'windows' || hostOS === 'win32') {
    const programFiles = cleanEnvPath(process.env.PROGRAMFILES) || 'C:\\Program Files';
    const programFilesX86 = cleanEnvPath(process.env['PROGRAMFILES(X86)']) || 'C:\\Program Files (x86)';
    const roots = [programFiles, programFilesX86].filter(Boolean);
    const localAppData = cleanEnvPath(process.env.LOCALAPPDATA);
    if (browser === 'edge') {
      const edge = roots.map(root => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      if (localAppData) edge.push(join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      return edge;
    }
    const chrome = roots.map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    if (localAppData) chrome.push(join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    return chrome;
  }
  if (hostOS === 'darwin' || hostOS === 'macos') {
    return browser === 'edge'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  }
  if (browser === 'edge') return ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'];
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
}

export class BrowserExecutableResolver {
  static resolveExecutable(deviceId: string | undefined, hostOS: string, workerCaps: WorkerCapabilities | null): string | undefined {
    if (!workerCaps) return this.resolveLocalExecutable(deviceId, hostOS);

    // Default to chrome if not explicitly requested
    const requestedBrowser = (deviceId && deviceId.includes('-edge-')) ? 'edge' : 'chrome';

    const workerBrowser = workerCaps.browsers.find(b => b.browser === requestedBrowser);
    if (!workerBrowser) {
      throw new Error(`Browser '${requestedBrowser}' is not supported on this worker`);
    }

    if (workerBrowser.executablePath) {
      return workerBrowser.executablePath;
    }

    return undefined;
  }

  /**
   * Local/standalone mode has no worker registry: prefer an explicit
   * PUPPETEER_EXECUTABLE_PATH, then a browser installed on the host. Falling
   * back to undefined lets Puppeteer use its own downloaded cache.
   */
  static resolveLocalExecutable(deviceId: string | undefined, hostOS: string): string | undefined {
    const override = cleanEnvPath(process.env.PUPPETEER_EXECUTABLE_PATH);
    if (override && existsSync(override)) return override;
    const requestedBrowser = (deviceId && deviceId.includes('-edge-')) ? 'edge' : 'chrome';
    return localExecutableCandidates(requestedBrowser, hostOS).find(candidate => existsSync(candidate));
  }
}