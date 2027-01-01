#!/usr/bin/env node
// Asks the live site how many full days of questions are ready, from today.
//   node scripts/check-stock.js [--days=14]   how many days to look ahead
// Prints left=N, last=DATE and first_gap=DATE (first_gap is empty if none found).
const arg = process.argv.find(a => a.startsWith('--days='));
const DAYS = arg ? parseInt(arg.slice(7), 10) : 14;
const BASE = 'https://pubquizdaily.com/.netlify/functions/question?date=';
(async () => {
  let left = 0, last = '', gap = '';
  for (let i = 0; i < DAYS; i++) {
    const date = new Date(Date.now() + i * 864e5).toISOString().slice(0, 10);
    const res = await fetch(BASE + date);
    // 404 and 422 mean "no questions"; anything else is the site being ill.
    if (!res.ok && res.status !== 404 && res.status !== 422) throw new Error(`Site answered ${res.status} for ${date}`);
    const n = res.ok ? ((await res.json()).questions || []).length : 0;
    if (n < 3) { gap = date; break; }
    left++; last = date;
  }
  console.log(`left=${left}\nlast=${last || 'none'}\nfirst_gap=${gap}`);
})().catch(e => { console.error(e.message); process.exit(1); });
