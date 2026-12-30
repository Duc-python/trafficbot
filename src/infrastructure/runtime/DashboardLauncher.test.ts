const launcher = require('../../../scripts/start-dashboard.cjs');

describe('dashboard launcher', () => {
  const root = 'C:\\repo';
  const exists = (...paths: string[]) => (candidate: string) => paths.includes(candidate);
  const controller = 'C:\\repo\\dist\\controller.js';
  const main = 'C:\\repo\\dist\\main.js';
  const webIndex = 'C:\\repo\\web\\dist\\index.html';
  const webModules = 'C:\\repo\\web\\node_modules';

  test('builds only missing backend and web artifacts', () => {
    expect(launcher.buildPlan({ root, existsSync: exists() })).toEqual([
      { label: 'Build backend', args: ['run', 'build'] },
      { label: 'Install web dependencies', args: ['--prefix', 'web', 'ci'] },
      { label: 'Build web dashboard', args: ['--prefix', 'web', 'run', 'build'] },
    ]);
    expect(launcher.buildPlan({ root, existsSync: exists(controller, main, webModules) })).toEqual([
      { label: 'Build web dashboard', args: ['--prefix', 'web', 'run', 'build'] },
    ]);
    expect(launcher.buildPlan({ root, existsSync: exists(controller, main, webIndex) })).toEqual([]);
  });

  test('rebuilds backend when main.js or controller.js is missing', () => {
    expect(launcher.buildPlan({ root, existsSync: exists(controller, webIndex) })).toEqual([
      { label: 'Build backend', args: ['run', 'build'] },
    ]);
    expect(launcher.buildPlan({ root, existsSync: exists(main, webIndex) })).toEqual([
      { label: 'Build backend', args: ['run', 'build'] },
    ]);
  });

  test('sets automation defaults without overriding explicit toggles', () => {
    const defaults = launcher.dashboardEnv({ PATH: 'x' });
    expect(defaults).toMatchObject({
      AUTO_START_REDIS: 'true',
      AUTO_WORKER: 'true',
      AUTO_IMPORT_PROXIES: 'true',
      AUTO_OPEN_BROWSER: 'true',
    });
    const overrides = launcher.dashboardEnv({
      AUTO_START_REDIS: 'false',
      AUTO_WORKER: 'false',
      AUTO_IMPORT_PROXIES: '0',
      AUTO_OPEN_BROWSER: 'false',
      PROXY_IMPORT_FILE: 'C:\\temp\\proxy.txt',
    });
    expect(overrides).toMatchObject({
      AUTO_START_REDIS: 'false',
      AUTO_WORKER: 'false',
      AUTO_IMPORT_PROXIES: '0',
      AUTO_OPEN_BROWSER: 'false',
      PROXY_IMPORT_FILE: 'C:\\temp\\proxy.txt',
    });
  });
});
