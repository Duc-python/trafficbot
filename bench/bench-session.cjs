#!/usr/bin/env node
'use strict';

// Local-only session benchmark for PuppeteerStealthEngine.
// Usage: node bench/bench-session.cjs [sessions]
// Requires `npm run build` first. Set PUPPETEER_EXECUTABLE_PATH to use a local Chrome.
// Measures init/navigate/close against a local HTTP server only; no external targets.

const http = require('http');
const path = require('path');

if (!process.env.PUPPETEER_EXECUTABLE_PATH) {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const fs = require('fs');
  const found = candidates.find(p => fs.existsSync(p));
  if (found) process.env.PUPPETEER_EXECUTABLE_PATH = found;
}

const { PuppeteerStealthEngine } = require(path.join(process.cwd(), 'dist/infrastructure/browser/PuppeteerStealthEngine'));

(async () => {
  const sessions = Number(process.argv[2] || 3);
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<html><body><h1>local</h1><a href="/next">Next</a></body></html>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const times = [];
  try {
    for (let i = 0; i < sessions; i++) {
      const engine = new PuppeteerStealthEngine();
      const t0 = Date.now();
      await engine.init({ headless: true, allowedOrigin: origin });
      const t1 = Date.now();
      await engine.navigate(origin + '/');
      const t2 = Date.now();
      await engine.close();
      const t3 = Date.now();
      const row = { i, initMs: t1 - t0, navMs: t2 - t1, closeMs: t3 - t2, totalMs: t3 - t0 };
      times.push(row);
      console.log(JSON.stringify(row));
    }
    const avg = k => Math.round(times.reduce((s, t) => s + t[k], 0) / times.length);
    console.log('AVG', JSON.stringify({ initMs: avg('initMs'), navMs: avg('navMs'), closeMs: avg('closeMs'), totalMs: avg('totalMs') }));
  } finally {
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
