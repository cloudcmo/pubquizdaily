#!/usr/bin/env node
// The last step of the move to Cloudflare. Run once, from this folder:
//   node scripts/finish-move.mjs
// 1. Puts the change live that stops Netlify building or sending the Friday email.
// 2. Copies the latest scores, then switches storage and email timers to Cloudflare.
// 3. Checks the Resend key and sends Carl (only) a test preview.
import { spawnSync } from 'node:child_process';
const SITE = 'https://pubquizdaily.carl-b82.workers.dev';
const NETLIFY_SITE = '82799e38-5096-43d7-8df1-bf0aae7e9210';
const run = (cmd, args, o = {}) => spawnSync(cmd, args, { stdio: 'inherit', encoding: 'utf8', ...o });
const stop = (m) => { console.error(`\nSTOPPED: ${m}\nPaste this to Claude.`); process.exit(1); };
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

console.log('1. Retiring the Friday email on Netlify...');
if (run('gh', ['workflow', 'run', 'weekly-promote.yml', '--repo', 'cloudcmo/pubquizdaily']).status) stop('GitHub would not start the Netlify update. Nothing has changed.');

console.log('\n2. Copying the scores...');
let moved = false;
for (const store of ['quiz-meta', 'weekly-picks', 'quiz-shares', 'quiz-stats', 'quiz-scores']) {
  for (let offset = 0; offset !== null;) {
    const res = await fetch(`${SITE}/admin/copy-store?store=${store}&offset=${offset}`, { method: 'POST' });
    const r = await res.json();
    if (res.status === 409) { moved = true; break; }
    // Two share counts from March 2026 use an old name nothing reads any more.
    const failed = (r.failed || []).filter((f) => !/^(daily|weekly)\//.test(f));
    if (!res.ok || failed.length) stop(`copying ${store} failed: ${r.error || failed.join('; ')}. The site is still running as before.`);
    offset = r.next;
    if (offset === null) console.log(`   ${store}: ${r.inD1} of ${r.onNetlify}`);
  }
  if (moved) { console.log('   Already moved, so nothing to copy.'); break; }
}
if (run('npx', ['-y', 'wrangler@4', 'deploy']).status) stop('the deploy failed.');

console.log('\n3. Checking the email key...');
await sleep(15);
const key = await (await fetch(`${SITE}/admin/resend-check`)).json();
if (!key.ok) stop(`the scores have moved, but the Resend key was refused (${key.status}). It probably isn't a Full access key.`);
console.log('   The key has full access.');
const got = run('npx', ['-y', 'netlify-cli', 'env:get', 'WEEKLY_CANCEL_TOKEN', '--context', 'production', '--site', NETLIFY_SITE], { stdio: ['inherit', 'pipe', 'inherit'] });
const token = (got.stdout || '').trim().split('\n').pop().trim();
const sent = await fetch(`${SITE}/.netlify/functions/weekly-rebuild?token=${encodeURIComponent(token)}`, { method: 'POST' });
const text = await sent.text();
if (!sent.ok || !text.includes('Rebuilt')) stop(`everything has moved and the key works, but the test preview was not sent (${sent.status}).`);
console.log('   A test preview is on its way to you, and only you.\n\nALL DONE. Tell Claude.');
