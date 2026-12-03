// Ezoic declined the site (2026-12-03): no Ezoic scripts are loaded, and ads.txt keeps the AdSense line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';

test('no Ezoic scripts in index.html; AdSense loader still present', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  assert.ok(!/ezojs|gatekeeperconsent|ezoicanalytics/.test(html));
  assert.ok(html.includes('adsbygoogle.js?client=ca-pub-1028347766914752'));
});

test('ads.txt serves the AdSense line', async () => {
  const { onRequestGet } = await import(new URL(`file://${join(ROOT, 'functions/ads.txt.js')}`).href);
  const t = await (await onRequestGet()).text();
  assert.equal(t, 'google.com, pub-1028347766914752, DIRECT, f08c47fec0942fa0\n');
});
