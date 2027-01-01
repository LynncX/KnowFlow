// Node 24 and Poppler. --before uses the optional local copy of the pre-optimization app.
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const before = process.argv.includes('--before');
const root = new URL(before ? '../.temp/render-before/' : '../', import.meta.url);
const { makeServer } = await import(new URL('server.mjs', root));
const { pageImage } = await import(new URL(before ? 'media.mjs' : 'legacy/media.mjs', root));
const reference = await pageImage(fileURLToPath(new URL('public/selection-sort.pdf', root)), 1);
assert.ok(reference.length > 0);
const children = channel('child_process');
const round = ms => Number(ms.toFixed(2));
function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

async function measure(parallel) {
  const directory = await mkdtemp(join(tmpdir(), 'kf-bench-pdf-'));
  let server, conversions = 0;
  // Node publishes this channel before assigning spawnfile.
  function track({ process }) {
    process.once('spawn', () => {
      if (/^pdftoppm(?:\.exe)?$/i.test(basename(process.spawnfile))) conversions++;
    });
  }
  try {
    server = await makeServer({ directory, aiEnabled: false });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/api/media/';
    const sample = await fetch(url + 'sample', { method: 'POST' });
    assert.equal(sample.status, 201);
    const { id } = await sample.json();
    const page = url + id + '/page?n=1';
    async function read() {
      const start = performance.now();
      const response = await fetch(page);
      const bytes = Buffer.from(await response.arrayBuffer());
      const elapsed = performance.now() - start;
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('content-type'), 'image/jpeg');
      assert.ok(bytes.equals(reference), 'JPEG differs from direct pageImage output');
      return elapsed;
    }
    children.subscribe(track);
    const times = [];
    if (parallel) times.push(...await Promise.all(Array.from({ length: 5 }, read)));
    else for (let i = 0; i < 11; i++) times.push(await read());
    return { times, conversions };
  } finally {
    children.unsubscribe(track);
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

const serial = await measure(false);
const batches = [];
for (let i = 0; i < 3; i++) batches.push(await measure(true));
const counts = batches.map(b => b.conversions);
console.log(JSON.stringify({
  before, node: process.version, bytes: reference.length,
  serial: { requests: 11, conversions: serial.conversions, firstMs: round(serial.times[0]), warmMs: median(serial.times.slice(1)) },
  parallel: { requestsPerBatch: 5, conversions: counts, medianMs: median(batches.flatMap(b => b.times)) }
}));
assert.equal(serial.conversions, before ? 11 : 1);
assert.deepEqual(counts, before ? [5, 5, 5] : [1, 1, 1]);
