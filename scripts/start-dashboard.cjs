#!/usr/bin/env node
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Minimal build plan for a one-command dashboard start: only build artifacts
 * that are missing, so repeat starts skip dependency installs and rebuilds.
 */
function buildPlan({ root, existsSync = fs.existsSync }) {
  const steps = [];
  const backendArtifacts = ['controller.js', 'main.js'];
  if (!backendArtifacts.every(file => existsSync(path.join(root, 'dist', file)))) {
    steps.push({ label: 'Build backend', args: ['run', 'build'] });
  }
  if (!existsSync(path.join(root, 'web', 'dist', 'index.html'))) {
    if (!existsSync(path.join(root, 'web', 'node_modules'))) {
      steps.push({ label: 'Install web dependencies', args: ['--prefix', 'web', 'ci'] });
    }
    steps.push({ label: 'Build web dashboard', args: ['--prefix', 'web', 'run', 'build'] });
  }
  return steps;
}

function dashboardEnv(env = process.env) {
  return {
    ...env,
    AUTO_START_REDIS: env.AUTO_START_REDIS ?? 'true',
    AUTO_WORKER: env.AUTO_WORKER ?? 'true',
    AUTO_IMPORT_PROXIES: env.AUTO_IMPORT_PROXIES ?? 'true',
    AUTO_OPEN_BROWSER: env.AUTO_OPEN_BROWSER ?? 'true',
  };
}

function runNpm(args, root) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return spawnSync(npm, args, {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
}

function main() {
  const root = path.resolve(__dirname, '..');
  for (const step of buildPlan({ root })) {
    console.log(`[trafficbot] ${step.label}...`);
    const result = runNpm(step.args, root);
    if (result.error) {
      console.error(`[trafficbot] ${step.label} failed: ${result.error.message}`);
      process.exit(1);
    }
    if (result.status !== 0) process.exit(result.status ?? 1);
  }

  const controller = path.join(root, 'dist', 'controller.js');
  const child = spawn(process.execPath, [controller, '--open'], {
    cwd: root,
    stdio: 'inherit',
    env: dashboardEnv(process.env),
  });
  // On Windows Ctrl+C is delivered to every process sharing the console, so
  // let the controller handle it rather than forcing termination from here.
  process.on('SIGINT', () => { if (process.platform !== 'win32') child.kill('SIGINT'); });
  process.on('SIGTERM', () => { if (process.platform !== 'win32') child.kill('SIGTERM'); });
  child.on('error', error => {
    console.error(`[trafficbot] Failed to start controller: ${error.message}`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
}

if (require.main === module) main();
module.exports = { buildPlan, dashboardEnv };
