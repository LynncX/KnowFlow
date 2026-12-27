import assert from 'node:assert/strict';
import test from 'node:test';
import { poles, mountRootLocus } from '../public/root-locus.mjs';

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, expected + ' != ' + actual);
}
function pair(K, a, b) {
  const roots = poles(K);
  assert.equal(roots.length, 2);
  near(roots[0].re, a.re); near(roots[0].im, a.im);
  near(roots[1].re, b.re); near(roots[1].im, b.im);
}

test('poles: K=0, 0.75, 1, 5, 10 and characteristic equation invariant', () => {
  pair(0, { re: 0, im: 0 }, { re: -2, im: 0 });
  pair(0.75, { re: -0.5, im: 0 }, { re: -1.5, im: 0 });
  pair(1, { re: -1, im: 0 }, { re: -1, im: 0 });
  pair(5, { re: -1, im: 2 }, { re: -1, im: -2 });
  pair(10, { re: -1, im: 3 }, { re: -1, im: -3 });
  for (const K of [0, 0.25, 1, 3.7, 10]) {
    for (const root of poles(K)) {
      // s² + 2s + K == 0 in complex arithmetic
      const re = root.re ** 2 - root.im ** 2 + 2 * root.re + K;
      const im = 2 * root.re * root.im + 2 * root.im;
      near(re, 0); near(im, 0);
    }
  }
});

test('poles rejects non-numeric, non-finite and out-of-range K', () => {
  for (const value of [NaN, Infinity, -Infinity, -0.01, 10.01, '1', null, undefined, {}, []]) {
    assert.throws(() => poles(value), /K 必须/);
  }
});

test('module exports mountRootLocus without touching DOM at import time', () => {
  assert.equal(typeof document, 'undefined');
  assert.equal(typeof mountRootLocus, 'function');
});
