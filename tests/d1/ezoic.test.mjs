// Ezoic integration: header scripts present, ads.txt always keeps the AdSense line, no ads on account/checkout pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadTs } from './helpers.mjs';

test('index.html loads the consent scripts before the Ezoic header script, ahead of AdSense', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const cmp = html.indexOf('data-cfasync="false" src="https://cmp.gatekeeperconsent.com/min.js"');
  const sa = html.indexOf('//www.ezojs.com/ezoic/sa.min.js');
  const ads = html.indexOf('adsbygoogle.js');
  assert.ok(cmp > 0 && sa > cmp && ads > sa);
});

test('ads.txt merges Ezoic lines and always keeps the AdSense line once', async () => {
  const { mergeAdsTxt } = await import(new URL(`file://${join(ROOT, 'functions/ads.txt.js')}`).href);
  const own = 'google.com, pub-1028347766914752, DIRECT, f08c47fec0942fa0';
  assert.equal(mergeAdsTxt(''), own + '\n');
  const merged = mergeAdsTxt('ezoic.ai, 123, DIRECT\ngoogle.com,  pub-1028347766914752, DIRECT, f08c47fec0942fa0\n');
  assert.equal(merged.split('\n').filter((l) => l.includes('pub-1028347766914752')).length, 1);
  assert.ok(merged.includes('ezoic.ai, 123, DIRECT'));
  const routes = JSON.parse(readFileSync(join(ROOT, 'public/_routes.json'), 'utf8'));
  assert.ok(!routes.exclude.includes('/ads.txt'), '/ads.txt must reach the function');
});

test('no Ezoic ads on sign-in, dashboard, checkout, orders and shift pages', async () => {
  const mod = await loadTs('src/components/EzoicAds.tsx');
  for (const p of ['/login', '/register', '/dashboard', '/checkout', '/order/INV-1', '/shift']) assert.equal(mod.adsAllowed(p), false, p);
  for (const p of ['/', '/guide/dis-0001', '/care-plans/scabies', '/travel-questions/medsurg']) assert.equal(mod.adsAllowed(p), true, p);
});
