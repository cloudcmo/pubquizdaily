// Storage for Pub Quiz Daily on Cloudflare.
//
// The functions in netlify/functions keep their numbers in Netlify Blobs through
// its web API (https://api.netlify.com/api/v1/blobs/<site>/<store>/<key>). Rather
// than rewrite each one, this answers those exact calls from the D1 table `kv`,
// so the same code runs on both hosts and can't drift during the move.
//
// STORE_MODE (wrangler.jsonc):
//   "netlify"  calls go to Netlify's real storage. Used while both hosts are
//              live, so they share one set of numbers.
//   "d1"       calls are answered here. The finished state.
import { AsyncLocalStorage } from 'node:async_hooks';

const PREFIX = 'https://api.netlify.com/api/v1/blobs/';
export const STORES = ['quiz-stats', 'quiz-shares', 'quiz-scores', 'quiz-meta', 'weekly-picks'];
globalThis.PQD_ON_CLOUDFLARE = true; // see netlify/lib/host.js

// The functions refuse to run without a Netlify token. Once storage lives here
// there is nothing for it to open, so a placeholder keeps them happy.
if (process.env.STORE_MODE === 'd1') process.env.NETLIFY_API_TOKEN ||= 'not-needed';

const scope = new AsyncLocalStorage();
const realFetch = globalThis.fetch.bind(globalThis);
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function withStore(env, fn) {
  return scope.run({ env, reads: {}, loaded: {} }, fn);
}

globalThis.fetch = (input, init) => {
  const ctx = scope.getStore();
  const url = typeof input === 'string' ? input : input.url || String(input);
  if (ctx && ctx.env.STORE_MODE === 'd1' && url.startsWith(PREFIX)) {
    const [site, store, ...rest] = url.slice(PREFIX.length).split('?')[0].split('/');
    // Another site's numbers (Whenly's, in the daily report) are still on Netlify.
    if (site === process.env.NETLIFY_SITE_ID) {
      return answer(ctx, (init?.method || 'GET').toUpperCase(), store, decodeURIComponent(rest.join('/')), init?.body);
    }
  }
  return realFetch(input, init);
};

async function answer(ctx, method, store, key, body) {
  const db = ctx.env.DB;
  if (method === 'PUT') {
    JSON.parse(body); // never store something the readers can't read back
    await db.prepare('INSERT INTO kv (store, key, value, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (store, key) DO UPDATE SET value = ?3, updated_at = ?4')
      .bind(store, key, body, new Date().toISOString()).run();
    delete ctx.loaded[store];
    return json({ ok: true });
  }
  if (method === 'DELETE') {
    await db.prepare('DELETE FROM kv WHERE store = ? AND key = ?').bind(store, key).run();
    delete ctx.loaded[store];
    return json({ ok: true });
  }
  if (!key) {
    const all = await loadAll(ctx, store);
    return json({ blobs: [...all.keys()].map((k) => ({ key: k })) });
  }
  // The stats page reads hundreds of keys one at a time. After a few reads of a
  // store in one request, fetch the lot in a single query instead.
  ctx.reads[store] = (ctx.reads[store] || 0) + 1;
  let value;
  if (ctx.loaded[store] || ctx.reads[store] > 20) {
    value = (await loadAll(ctx, store)).get(key);
  } else {
    value = (await db.prepare('SELECT value FROM kv WHERE store = ? AND key = ?').bind(store, key).first())?.value;
  }
  return value === undefined ? json({ error: 'Not found' }, 404) : new Response(value, { headers: { 'Content-Type': 'application/json' } });
}

function loadAll(ctx, store) {
  return (ctx.loaded[store] ||= ctx.env.DB.prepare('SELECT key, value FROM kv WHERE store = ? ORDER BY key').bind(store).all()
    .then((r) => new Map(r.results.map((x) => [x.key, x.value]))));
}

// Copies everything from Netlify into D1. Only works while Netlify is still the
// one in charge, so it can never overwrite newer numbers. Safe to repeat.
// Returns counts only.
export async function copyStore(env, store, offset, limit) {
  if (env.STORE_MODE !== 'netlify') return json({ error: 'The move is finished; nothing to copy.' }, 409);
  if (!STORES.includes(store)) return json({ stores: STORES }, 400);
  const base = `${PREFIX}${process.env.NETLIFY_SITE_ID}/${store}`;
  const headers = { Authorization: `Bearer ${process.env.NETLIFY_API_TOKEN}` };
  const keys = [];
  let cursor = '';
  do {
    const res = await realFetch(base + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''), { headers });
    if (!res.ok) return json({ error: `Netlify list answered ${res.status}` }, 502);
    const page = await res.json();
    keys.push(...(page.blobs || []).map((b) => b.key));
    cursor = page.next_cursor || '';
  } while (cursor);
  keys.sort();

  const slice = keys.slice(offset, offset + limit);
  const rows = [];
  const failed = [];
  for (let i = 0; i < slice.length; i += 6) {
    await Promise.all(slice.slice(i, i + 6).map(async (key) => {
      try {
        const res = await realFetch(`${base}/${encodeURIComponent(key)}`, { headers });
        const value = await res.text();
        if (!res.ok) throw new Error(String(res.status));
        JSON.parse(value);
        rows.push([key, value]);
      } catch (e) {
        failed.push(`${key}: ${e.message}`);
      }
    }));
  }
  if (rows.length) {
    const put = env.DB.prepare('INSERT INTO kv (store, key, value, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (store, key) DO UPDATE SET value = ?3, updated_at = ?4');
    const now = new Date().toISOString();
    await env.DB.batch(rows.map(([k, v]) => put.bind(store, k, v, now)));
  }
  const next = offset + slice.length;
  const { n } = await env.DB.prepare('SELECT count(*) n FROM kv WHERE store = ?').bind(store).first();
  return json({ store, onNetlify: keys.length, copiedNow: rows.length, inD1: n, failed, next: next < keys.length ? next : null });
}
