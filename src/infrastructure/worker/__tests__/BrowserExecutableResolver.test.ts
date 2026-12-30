import { BrowserExecutableResolver } from '../../browser/BrowserExecutableResolver';
import { WorkerCapabilities } from '../../../domain/entities/WorkerContract';

describe('BrowserExecutableResolver', () => {
  const workerCaps: WorkerCapabilities = {
    workerId: 'test',
    platform: 'windows',
    architecture: 'x64',
    containerized: false,
    mobile: false,
    gpuAvailable: true,
    maxConcurrentSessions: 5,
    browsers: [
      { browser: 'chrome', version: '140', executablePath: 'C:\\chrome.exe' },
      { browser: 'edge', version: '140', executablePath: 'C:\\edge.exe' }
    ]
  };

  it('resolves chrome correctly if specified in device profile', () => {
    const path = BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'windows', workerCaps);
    expect(path).toBe('C:\\chrome.exe');
  });

  it('resolves edge correctly if specified in device profile', () => {
    const path = BrowserExecutableResolver.resolveExecutable('windows-edge-1440', 'windows', workerCaps);
    expect(path).toBe('C:\\edge.exe');
  });

  it('defaults to chrome if no device profile provided', () => {
    const path = BrowserExecutableResolver.resolveExecutable(undefined, 'windows', workerCaps);
    expect(path).toBe('C:\\chrome.exe');
  });

  it('throws error if required browser is not installed', () => {
    const capsWithoutEdge: WorkerCapabilities = {
      ...workerCaps,
      browsers: [{ browser: 'chrome', version: '140', executablePath: 'C:\\chrome.exe' }]
    };
    expect(() => BrowserExecutableResolver.resolveExecutable('windows-edge-1440', 'windows', capsWithoutEdge))
      .toThrow(/not supported on this worker/);
  });

  it('returns undefined if executablePath is not set in worker caps', () => {
    const capsWithoutPath: WorkerCapabilities = {
      ...workerCaps,
      browsers: [{ browser: 'chrome', version: '140' }]
    };
    const path = BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'linux', capsWithoutPath);
    expect(path).toBeUndefined();
  });

  describe('local mode (no worker capabilities)', () => {
    const original = process.env.PUPPETEER_EXECUTABLE_PATH;
    afterEach(() => {
      if (original === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
      else process.env.PUPPETEER_EXECUTABLE_PATH = original;
      jest.restoreAllMocks();
    });

    it('prefers PUPPETEER_EXECUTABLE_PATH when set and existing', () => {
      process.env.PUPPETEER_EXECUTABLE_PATH = 'C:\\custom\\chrome.exe';
      const fs = require('fs') as typeof import('fs');
      const spy = jest.spyOn(fs, 'existsSync').mockImplementation((candidate: any) => String(candidate) === 'C:\\custom\\chrome.exe');
      expect(BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'windows', null)).toBe('C:\\custom\\chrome.exe');
      expect(spy).toHaveBeenCalledWith('C:\\custom\\chrome.exe');
    });

    it('strips surrounding quotes and whitespace from PUPPETEER_EXECUTABLE_PATH', () => {
      process.env.PUPPETEER_EXECUTABLE_PATH = '  "C:\\Program Files\\Custom\\chrome.exe"  ';
      const fs = require('fs') as typeof import('fs');
      jest.spyOn(fs, 'existsSync').mockImplementation((candidate: any) => String(candidate) === 'C:\\Program Files\\Custom\\chrome.exe');
      expect(BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'windows', null)).toBe('C:\\Program Files\\Custom\\chrome.exe');
    });

    it('ignores empty or missing PUPPETEER_EXECUTABLE_PATH and falls back to system browsers', () => {
      process.env.PUPPETEER_EXECUTABLE_PATH = '""';
      const fs = require('fs') as typeof import('fs');
      jest.spyOn(fs, 'existsSync').mockImplementation((candidate: any) => String(candidate).endsWith('chrome.exe') && String(candidate).includes('Program Files'));
      expect(BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'windows', null)).toMatch(/Program Files.*Google[\\/]Chrome[\\/]Application[\\/]chrome\.exe$/);
    });

    it('falls back to system browser when PUPPETEER_EXECUTABLE_PATH does not exist', () => {
      process.env.PUPPETEER_EXECUTABLE_PATH = 'C:\\missing\\chrome.exe';
      const fs = require('fs') as typeof import('fs');
      jest.spyOn(fs, 'existsSync').mockImplementation((candidate: any) => String(candidate).includes('Program Files') && String(candidate).endsWith('chrome.exe'));
      expect(BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'windows', null)).toMatch(/Program Files.*Google[\\/]Chrome[\\/]Application[\\/]chrome\.exe$/);
    });

    it('finds installed system Chrome and Edge on Windows', () => {
      delete process.env.PUPPETEER_EXECUTABLE_PATH;
      const fs = require('fs') as typeof import('fs');
      const spy = jest.spyOn(fs, 'existsSync').mockImplementation((candidate: any) => String(candidate).endsWith('chrome.exe') && String(candidate).includes('Program Files'));
      const chrome = BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'windows', null);
      expect(chrome).toMatch(/Program Files.*Google[\\/]Chrome[\\/]Application[\\/]chrome\.exe$/);
      // Engine passes process.platform() ('win32') rather than 'windows'.
      expect(BrowserExecutableResolver.resolveExecutable(undefined, 'win32', null)).toMatch(/chrome\.exe$/i);
      const edgeSpy = spy.mockImplementation((candidate: any) => String(candidate).endsWith('msedge.exe'));
      const edge = BrowserExecutableResolver.resolveExecutable('windows-edge-1440', 'windows', null);
      expect(edge).toMatch(/Program Files.*Microsoft[\\/]Edge[\\/]Application[\\/]msedge\.exe$/);
      edgeSpy.mockRestore();
    });

    it('finds per-user Chrome under LOCALAPPDATA on Windows', () => {
      delete process.env.PUPPETEER_EXECUTABLE_PATH;
      const localAppData = process.env.LOCALAPPDATA;
      process.env.LOCALAPPDATA = 'C:\\Users\\tester\\AppData\\Local';
      try {
        const fs = require('fs') as typeof import('fs');
        const expected = 'C:\\Users\\tester\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
        jest.spyOn(fs, 'existsSync').mockImplementation((candidate: any) => String(candidate) === expected);
        expect(BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'win32', null)).toBe(expected);
      } finally {
        if (localAppData === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = localAppData;
      }
    });

    it('returns undefined when no system browser exists so Puppeteer cache can be used', () => {
      delete process.env.PUPPETEER_EXECUTABLE_PATH;
      const fs = require('fs') as typeof import('fs');
      jest.spyOn(fs, 'existsSync').mockReturnValue(false);
      expect(BrowserExecutableResolver.resolveExecutable('windows-chrome-1440', 'windows', null)).toBeUndefined();
    });
  });
});