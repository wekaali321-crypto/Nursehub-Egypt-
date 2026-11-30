// One URL per guide: /diseases/<id> for the diseases section, /guide/<id> for every other section; the other form is a 301
// (Search Console: "Duplicate, Google chose different canonical than user" for /diseases/... vs /guide/...).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, newDb, mockD1 } from './helpers.mjs';

const { onRequest } = await import(pathToFileURL(join(ROOT, 'functions/[[path]].js')).href);
const { db } = newDb();
const SHELL = '<!doctype html><html><head><title>NurseHub Egypt</title><meta name="description" content="home" /></head><body><div id="root"></div></body></html>';
const env = { DB: mockD1(db), CF_PAGES_COMMIT_SHA: 'test' };
env.ASSETS = { fetch: async (req) => {
  const u = new URL(req.url ?? req);
  if (u.pathname.startsWith('/diseases/') || u.pathname.startsWith('/careplans/')) {
    try { return new Response(readFileSync(join(ROOT, 'public', u.pathname)), { headers: { 'content-type': 'application/json' } }); } catch { return new Response('nf', { status: 404 }); }
  }
  return new Response(SHELL, { headers: { 'content-type': 'text/html' } });
} };
const store = new Map();
globalThis.caches = { default: { async match(r) { return store.get(r.url)?.clone(); }, async put(r, res) { store.set(r.url, res.clone()); } } };
const BOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const get = (path) => onRequest({ request: new Request(`https://nursehubegypt.com${path}`, { headers: { 'user-agent': BOT, accept: 'text/html' } }), env, next: async () => new Response(SHELL, { headers: { 'content-type': 'text/html' } }) });

const items = JSON.parse(readFileSync(join(ROOT, 'public/diseases/index.json'), 'utf8')).items;
const disease = items.find((i) => !i.target || i.target === 'diseases').id;
const other = items.find((i) => i.target && i.target !== 'diseases').id;

test('a guide of another section: /diseases/<id> moves to /guide/<id> (301), which is the canonical page', async () => {
  const r = await get(`/diseases/${other}?x=1`);
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), `https://nursehubegypt.com/guide/${other}?x=1`);
  const ok = await get(`/guide/${other}`);
  assert.equal(ok.status, 200);
  assert.ok((await ok.text()).includes(`<link rel="canonical" href="https://nursehubegypt.com/guide/${other}" />`));
});

test('a diseases-section guide: /guide/<id> moves to /diseases/<id> (301)', async () => {
  const r = await get(`/guide/${disease}`);
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), `https://nursehubegypt.com/diseases/${disease}`);
  assert.equal((await get(`/diseases/${disease}`)).status, 200);
});

test('links between guides in the crawler HTML use the canonical form only', async () => {
  const base = new Map(items.map((i) => [i.id, !i.target || i.target === 'diseases' ? 'diseases' : 'guide']));
  let checked = 0;
  for (const it of items.slice(0, 120)) {
    const r = await get(`/${base.get(it.id)}/${it.id}`);
    if (r.status !== 200) continue;
    for (const [, kind, id] of (await r.text()).matchAll(/href="\/(diseases|guide)\/(dis-\d{3,4})"/g)) {
      if (base.has(id)) { assert.equal(kind, base.get(id), `${it.id} links ${kind}/${id}`); checked++; }
    }
  }
  assert.ok(checked > 0, 'some guides link other guides');
});

test('drug reference hubs have their own title and canonical (they used to get the home page title, a duplicate of /)', async () => {
  for (const p of ['/drugs/antidotes', '/drugs/classifications', '/drugs/interactions', '/drugs/suffixes', '/drugs/otc-guide', '/drugs/cardiac', '/drugs/organ-dose', '/drugs/safety-center', '/drugs/applied-pharm', '/shift']) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    const h = await r.text();
    assert.ok(h.includes(`<link rel="canonical" href="https://nursehubegypt.com${p}" />`), `${p} canonical`);
    assert.ok(!/<title>NurseHub Egypt \| منصة تعليم التمريض<\/title>/.test(h), `${p} still has the home title`);
  }
  const routes = JSON.parse(readFileSync(join(ROOT, 'public/_routes.json'), 'utf8'));
  assert.ok(!routes.exclude.includes('/shift/*'), '/shift must reach the function (the wildcard also matched /shift itself)');
});
