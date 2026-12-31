#!/usr/bin/env node
// Checks question-drafts.json before anything is written to the sheet.
// Only looks at drafts dated FROM (default: today) onwards; old ones are history.
//   node scripts/check-drafts.js [--from=YYYY-MM-DD]
const fs = require('fs');
const path = require('path');
const arg = process.argv.find(a => a.startsWith('--from='));
const from = arg ? arg.slice(7) : new Date().toISOString().slice(0, 10);
const all = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'question-drafts.json'), 'utf8'));
const drafts = all.filter(d => d.date >= from).sort((a, b) => a.row - b.row);
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const errors = [];
const seen = new Map();
const rows = new Set();
for (const d of all) {
  const k = norm(d.question);
  if (d.date >= from && seen.has(k)) errors.push(`row ${d.row}: repeats the question on ${seen.get(k)}`);
  seen.set(k, d.date);
  if (d.date >= from && rows.has(d.row)) errors.push(`row ${d.row}: used twice`);
  rows.add(d.row);
}
const perDay = {};
drafts.forEach((d, i) => {
  const at = `row ${d.row} (${d.date})`;
  perDay[d.date] = (perDay[d.date] || 0) + 1;
  for (const f of ['question', 'A', 'B', 'C', 'D', 'explainer']) {
    if (typeof d[f] !== 'string' || !d[f].trim()) errors.push(`${at}: ${f} is empty`);
    else if (/[\u2013\u2014]/.test(d[f])) errors.push(`${at}: long dash in ${f}`);
  }
  if (!/^[ABCD]$/.test(d.correct)) errors.push(`${at}: correct must be A, B, C or D`);
  else if (norm(d[d.correct]).length > 3 && norm(d.question).includes(norm(d[d.correct]))) errors.push(`${at}: the question gives away its answer`);
  if (new Set(['A', 'B', 'C', 'D'].map(l => norm(d[l]))).size !== 4) errors.push(`${at}: two options are the same`);
  // Three rows a day, so rows and dates must move in step. Gaps are fine: some
  // days (like the ones the Christmas swap moved) exist only in the sheet.
  const slot = drafts.slice(0, i).filter(x => x.date === d.date).length;
  const days = Math.round((Date.parse(d.date) - Date.parse(drafts[0].date)) / 864e5);
  if (d.row !== drafts[0].row + days * 3 + slot) errors.push(`${at}: row and date are out of step`);
});
for (const [date, n] of Object.entries(perDay)) if (n !== 3) errors.push(`${date}: ${n} questions, should be 3`);
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
const last = drafts[drafts.length - 1];
console.log(last ? `${drafts.length} drafts OK, to ${last.date} (row ${last.row}).` : 'No drafts from today onwards.');
