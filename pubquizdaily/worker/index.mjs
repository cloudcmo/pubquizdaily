// Pub Quiz Daily on Cloudflare Workers.
//
// Serves public/, runs the functions in netlify/functions at their old
// /.netlify/functions/ addresses (open tabs, emails and the other games all use
// those), and runs the Friday email timers.
import { withStore, copyStore } from './store.mjs';
import archive from '../netlify/functions/archive.js';
import dailyReport from '../netlify/functions/daily-report.js';
import groupie from '../netlify/functions/groupie.js';
import more from '../netlify/functions/more.js';
import question from '../netlify/functions/question.js';
import recordAnswer from '../netlify/functions/record-answer.js';
import recordScore from '../netlify/functions/record-score.js';
import recordShare from '../netlify/functions/record-share.js';
import stats from '../netlify/functions/stats.js';
import subscribe from '../netlify/functions/subscribe.js';
import weekly from '../netlify/functions/weekly.js';
import weeklyBroadcast from '../netlify/functions/weekly-broadcast.js';
import weeklyCancel from '../netlify/functions/weekly-cancel.js';
import weeklyPreview from '../netlify/functions/weekly-preview.js';
import weeklyRebuild from '../netlify/functions/weekly-rebuild.js';
import weeklySendNow from '../netlify/functions/weekly-send-now.js';
import weeklyWatchdog from '../netlify/functions/weekly-watchdog.js';

const FUNCTIONS = {
  archive, groupie, more, question, stats, subscribe, weekly,
  'daily-report': dailyReport,
  'record-answer': recordAnswer,
  'record-score': recordScore,
  'record-share': recordShare,
  'weekly-cancel': weeklyCancel,
  'weekly-rebuild': weeklyRebuild,
  'weekly-send-now': weeklySendNow,
};

// Each timer fires at two UTC times and the function itself only goes ahead at
// the right UK hour, so it holds through the clocks changing. Keep these keys
// identical to "crons" in wrangler.jsonc.
const TIMERS = {
  '30 17,18 * * THU': weeklyPreview,
  '30 5,6 * * FRI': weeklyBroadcast,
  '0 7,8 * * FRI': weeklyWatchdog,
};

const NEWS = 'https://tomcobleypubquiz.co.uk/news';
const MOVED = {
  '/articles.html': `${NEWS}.html`,
  '/articles/what-makes-a-good-pub-quiz.html': `${NEWS}/what-makes-a-good-pub-quiz.html`,
  '/articles/10-secrets-of-the-tom-cobley-pub-quiz.html': `${NEWS}/10-secrets-of-the-tom-cobley-pub-quiz.html`,
};

const PAGE_HEADERS = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

async function runFunction(fn, request, url) {
  const result = await fn.handler({
    httpMethod: request.method,
    headers: Object.fromEntries(request.headers),
    queryStringParameters: Object.fromEntries(url.searchParams),
    path: url.pathname,
    body: request.method === 'GET' || request.method === 'HEAD' ? null : await request.text(),
    isBase64Encoded: false,
  });
  const headers = new Headers(result.headers || {});
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-cache');
  return new Response(result.body ?? '', { status: result.statusCode || 200, headers });
}

async function page(request, env, url, path) {
  const get = (p) => env.ASSETS.fetch(new Request(new URL(p, url.origin), request));
  let res = await get(path === '/' ? '/index.html' : path);
  // Netlify answers /weekly with weekly.html, so links in that form exist.
  if (res.status === 404 && !/\.[a-z0-9]+$/i.test(path) && path !== '/') res = await get(`${path.replace(/\/$/, '')}.html`);
  const out = res.status === 404
    ? new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found</title><p style="font:18px Georgia,serif;text-align:center;margin:20vh 24px">Nothing on tap here. <a href="/">Today\'s quiz is this way</a>.</p>',
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    : new Response(res.body, res);
  for (const [k, v] of Object.entries(PAGE_HEADERS)) out.headers.set(k, v);
  return out;
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (url.hostname === 'www.pubquizdaily.com' || (url.hostname === 'pubquizdaily.com' && url.protocol === 'http:')) {
    return Response.redirect(`https://pubquizdaily.com${path}${url.search}`, 301);
  }
  if (MOVED[path]) return Response.redirect(MOVED[path], 301);
  if (path.startsWith('/articles/')) return Response.redirect(`${NEWS}.html`, 301);

  if (path.startsWith('/.netlify/functions/')) {
    const name = path.slice('/.netlify/functions/'.length).replace(/\/$/, '');
    if (!Object.hasOwn(FUNCTIONS, name)) return new Response('Not found', { status: 404 });
    return runFunction(FUNCTIONS[name], request, url);
  }

  // Netlify's picture resizer. Only 16 old local pictures ever used it (new ones
  // are full Pexels addresses), so they are simply served as they are.
  if (path === '/.netlify/images') {
    const pic = url.searchParams.get('url') || '';
    if (!/^\/pictures\/[^/\\]+$/.test(pic) || pic.includes('..')) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(new URL(pic, url.origin));
  }

  if (path === '/admin/copy-store' && request.method === 'POST') {
    return copyStore(env, url.searchParams.get('store'), Math.max(0, +url.searchParams.get('offset') || 0), 100);
  }

  // Can the Resend key do everything the Friday email needs? Yes or no only.
  if (path === '/admin/resend-check') {
    const res = await fetch('https://api.resend.com/broadcasts', { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } });
    return Response.json({ ok: res.ok, status: res.status });
  }

  return page(request, env, url, path);
}

export default {
  fetch(request, env) {
    return withStore(env, () => handle(request, env));
  },
  async scheduled(event, env) {
    const fn = TIMERS[event.cron];
    if (!fn) throw new Error(`No timer for "${event.cron}"`);
    // Off until Netlify's own timers are gone, so nobody gets the email twice.
    if (env.EMAIL_TIMERS !== 'on') return console.log(`${event.cron}: email timers are off`);
    const result = await withStore(env, () => fn.handler({}));
    console.log(`${event.cron}: ${result.statusCode} ${result.body}`);
    if (result.statusCode >= 400) throw new Error(`${event.cron} failed: ${result.body}`);
  },
};
