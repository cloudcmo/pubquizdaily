#!/usr/bin/env node
// Copies Pub Quiz Daily's private settings from Netlify to the Cloudflare Worker.
// Values go straight from one command to the other: never printed, never saved
// to a file. Run from this folder, after the Worker's first deploy:
//   node scripts/move-secrets.mjs
import { spawnSync } from 'node:child_process';

const SITE = '82799e38-5096-43d7-8df1-bf0aae7e9210';
const NEEDED = ['GOOGLE_SHEET_ID', 'RESEND_API_KEY', 'RESEND_SEGMENT_ID', 'DAILY_REPORT_EMAIL', 'STATS_PASSWORD', 'WEEKLY_CANCEL_TOKEN', 'NETLIFY_API_TOKEN'];
const OPTIONAL = ['WEEKLY_SEND_TOKEN', 'WEEKLY_REBUILD_TOKEN', 'WEEKLY_DRY_RUN', 'CUTOFF_DAYS', 'WHENLY_CSV_URL', 'WHENLY_SITE_ID',
  'WHATWORD_ADMIN_TOKEN', 'GROUPIE_ADMIN_TOKEN', 'WAGDAILY_ADMIN_TOKEN', 'SPELLBOUND_ADMIN_TOKEN', 'GUFFINOES_ADMIN_TOKEN', 'HEXADEC_ADMIN_TOKEN',
  'WHATWORD_URL', 'GROUPIE_URL', 'WAGDAILY_URL', 'SPELLBOUND_URL', 'GUFFINOES_URL', 'HEXADEC_URL', 'WORDMINER_URL', 'GUFFITAIRE_URL', 'HELMET_URL', 'WORDRAVER_URL', 'GUFFTUMBLE_URL'];
// ANTHROPIC_API_KEY is left behind on purpose: nothing here should spend API credit.

const run = (args, options = {}) => spawnSync('npx', ['-y', ...args], { encoding: 'utf8', maxBuffer: 1e8, ...options });
const list = run(['netlify-cli', 'env:list', '--json', '--context', 'production', '--site', SITE], { stdio: ['inherit', 'pipe', 'inherit'] });
let all;
try {
  all = JSON.parse(list.stdout.slice(list.stdout.indexOf('{')));
} catch {
  console.error('Could not read the settings from Netlify. Run "npx netlify-cli login" and try again.');
  process.exit(1);
}
const hidden = (v) => /^\*+/.test(v) || /\*{6,}/.test(v);
const out = {};
const problems = [];
for (const name of [...NEEDED, ...OPTIONAL]) {
  const value = all[name];
  if (typeof value === 'string' && value && !hidden(value)) out[name] = value;
  else if (value || NEEDED.includes(name)) problems.push(`${name} ${value ? '(hidden by Netlify)' : '(not set on Netlify)'}`);
}
const missing = NEEDED.filter((n) => !out[n]);
const put = run(['wrangler@4', 'secret', 'bulk'], { input: JSON.stringify(out), stdio: ['pipe', 'inherit', 'inherit'] });
if (put.status !== 0) process.exit(put.status || 1);
console.log(`\nCopied ${Object.keys(out).length} settings: ${Object.keys(out).join(', ')}`);
if (problems.length) console.log(`Could not copy: ${problems.join(', ')}`);
console.log(missing.length ? 'NOT READY: send Claude the "Could not copy" line (names only, no values).' : 'ALL SET.');
