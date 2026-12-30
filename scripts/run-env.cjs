#!/usr/bin/env node
'use strict';

// Cross-platform helper for npm scripts that need inline environment variables.
// Usage: node scripts/run-env.cjs KEY=value KEY2=value -- command arg...
const { spawnSync } = require('node:child_process');

const separator = process.argv.indexOf('--');
if (separator < 2 || separator === process.argv.length - 1) {
  console.error('Usage: node scripts/run-env.cjs KEY=value -- command arg...');
  process.exit(2);
}
const env = { ...process.env };
for (const assignment of process.argv.slice(2, separator)) {
  const index = assignment.indexOf('=');
  if (index <= 0) {
    console.error('Invalid environment assignment');
    process.exit(2);
  }
  env[assignment.slice(0, index)] = assignment.slice(index + 1);
}
const [command, ...args] = process.argv.slice(separator + 1);
const result = spawnSync(command, args, {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
