import { createRequire } from 'node:module';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { makeServer } from '../server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

export async function withReader(check, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'kf-browser-'));
  let server, browser;
  try {
    server = await makeServer({ aiEnabled: false, ...options, directory });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const post = async (path, data = {}) => {
      const res = await fetch(base + '/api/' + path, { method: 'POST', body: JSON.stringify(data),
        headers: { 'Content-Type': 'application/json' } });
      assert.ok(res.ok, path + ' ' + res.status);
      return res.json();
    };
    const pdf = await post('media/sample');
    const start = (learner = 'me') => post('practice', { id: pdf.id, learner, ...pdf.suggestedPages });
    browser = await chromium.launch({ channel: process.env.KF_BROWSER || 'chrome' });
    const page = await browser.newPage({ viewport: { width: 1400, height: 912 } });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await check({ base, post, start, pdf, page, directory });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  }
}
