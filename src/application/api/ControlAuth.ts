import { randomBytes, timingSafeEqual } from 'crypto';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

export async function loadControlToken(directory = process.env.TRAFFICBOT_CONTROL_DIR || join(homedir(), '.trafficbot')): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'control-token');
  try { await writeFile(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const token = (await readFile(path, 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid controller token file');
  return token;
}
export function validToken(value: string | undefined, token: string): boolean {
  const candidate = Buffer.from(value || ''); const expected = Buffer.from(token);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/** HttpOnly loopback session cookie issued when the dashboard HTML is loaded. */
export const CONTROL_COOKIE = 'tb_control';
export function controlCookieHeader(token: string): string {
  return `${CONTROL_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`;
}
export function tokenFromCookie(header: string | undefined, name = CONTROL_COOKIE): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const raw = part.slice(separator + 1).trim();
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  return undefined;
}

/** Loopback origins of the same-process web dashboard, plus explicit CONTROL_WEB_ORIGINS overrides. */
export function allowedControlOrigins(env = process.env): Set<string> {
  const origins = new Set<string>();
  const ports = new Set<string>(['4782']);
  const configuredPort = (env.CONTROL_PORT || '').trim();
  if (/^\d+$/.test(configuredPort)) ports.add(configuredPort);
  for (const port of ports) {
    origins.add(`http://localhost:${port}`);
    origins.add(`http://127.0.0.1:${port}`);
  }
  // Vite dev server for the web dashboard (see web/vite.config.ts).
  origins.add('http://localhost:5173');
  origins.add('http://127.0.0.1:5173');
  for (const raw of (env.CONTROL_WEB_ORIGINS || '').split(',')) {
    const origin = raw.trim().replace(/\/$/, '');
    if (/^https?:\/\/[^/\s]+$/i.test(origin)) origins.add(origin);
  }
  return origins;
}

export const controlOrigins = allowedControlOrigins();

export function validOrigin(origin?: string): boolean {
  if (!origin) return true;
  return allowedControlOrigins().has(origin) || controlOrigins.has(origin);
}
