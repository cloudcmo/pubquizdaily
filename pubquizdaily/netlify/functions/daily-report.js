// netlify/functions/daily-report.js
// THE daily email: one report covering the Guff games — Guff Tumble, Word Raver, Pub Quiz Daily, Hexadec, Whenly Football,
// Whenly, What Word, Groupie, Words and Guff Daily, Spellbound and Guffinoes.
// (Words and Guff Daily took Twentee's place on 20 Sept 2026.) Replaces the separate
// PQD and Whenly reports (Whenly's own schedule is switched off in its
// netlify.toml).
// Scheduled here at 5am UTC daily; sends via Resend.
//
// Sources, all best-effort (a game that can't be reached shows a dash,
// never blocks the email):
//   PQD      — this site's Netlify blobs (quiz-stats / quiz-shares)
//   Whenly   — the Whenly site's blobs, via WHENLY_SITE_ID + the same API token
//   WhatWord — GET {WHATWORD_URL}/api/stats?date= with WHATWORD_ADMIN_TOKEN
//   Groupie  — GET {GROUPIE_URL}/api/stats?date= with GROUPIE_ADMIN_TOKEN
//   W&G Daily — GET {WAGDAILY_URL}/api/stats?date= with WAGDAILY_ADMIN_TOKEN
//   Spellbound — GET {SPELLBOUND_URL}/api/stats?date= with SPELLBOUND_ADMIN_TOKEN
//   Guffinoes — GET {GUFFINOES_URL}/api/stats?date= with GUFFINOES_ADMIN_TOKEN
//   Hexadec   — GET {HEXADEC_URL}/api/stats?date= with HEXADEC_ADMIN_TOKEN
//   Word Raver — GET {WORDRAVER_URL}/api/stats?days=3 (public aggregates, no token; joined 7 Nov 2026)
//   Guff Tumble — GET {GROUPIE_URL}/api/daystats?game=gufftumble&date= (public aggregates from the
//              league: it keeps no database of its own; joined 11 Nov 2026)
//   Sources  — GET {GROUPIE_URL}/api/sources?date= (public aggregates from the
//              guff-bar visit pings: visitors, finishers, and how many the
//              Friday email brought, per game)
//   Weekly   — this site's blob quiz-stats/weekly-{date}-play (Best-of plays)

const WHATWORD_URL = process.env.WHATWORD_URL || 'https://whatword.carlosfandango.net';
const GROUPIE_URL  = process.env.GROUPIE_URL  || 'https://groupie.carlosfandango.net';
const WAGDAILY_URL = process.env.WAGDAILY_URL || 'https://wordsandguff.carlosfandango.net';
const SPELLBOUND_URL = process.env.SPELLBOUND_URL || 'https://spellbound.carlosfandango.net';
const GUFFINOES_URL = process.env.GUFFINOES_URL || 'https://guffinoes.carlosfandango.net';
const HEXADEC_URL = process.env.HEXADEC_URL || 'https://hexadec.carlosfandango.net';
const WORDRAVER_URL = process.env.WORDRAVER_URL || 'https://wordraver.carlosfandango.net';

exports.handler = async function(event) {
  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  const REPORT_EMAIL   = process.env.DAILY_REPORT_EMAIL;
  const SITE_ID        = process.env.NETLIFY_SITE_ID;
  const TOKEN          = process.env.NETLIFY_API_TOKEN;

  if (!RESEND_API_KEY || !REPORT_EMAIL || !SITE_ID || !TOKEN) {
    console.error('Missing env vars for daily report');
    return { statusCode: 500, body: 'Missing env vars' };
  }

  const authHeader = { 'Authorization': `Bearer ${TOKEN}` };

  // Yesterday's date
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayISO = yesterday.toISOString().slice(0, 10);
  const yesterdayLabel = yesterday.toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  });

  try {
    // ── Deduplication check — bail if already sent today ──
    const sentKey = `report-sent-${yesterdayISO}`;
    const sentUrl = `https://api.netlify.com/api/v1/blobs/${SITE_ID}/quiz-meta/${sentKey}`;
    const alreadySent = await fetch(sentUrl, { headers: authHeader });
    if (alreadySent.ok) {
      console.log(`Report already sent for ${yesterdayISO} — skipping`);
      return { statusCode: 200, body: 'Already sent' };
    }
    await fetch(sentUrl, {
      method: 'PUT',
      headers: { ...authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sent: true, sentAt: new Date().toISOString() }),
    });

    // ── Gather all seven games in parallel, each best-effort ──
    const [pqd, whenly, whatword, groupie, wagdaily, spellbound, guffinoes, hexadec, wordraver, gufftumble, whenlyfootball] = await Promise.all([
      fetchPqd(SITE_ID, authHeader, yesterdayISO).catch(e => { console.error('PQD stats failed:', e.message); return null; }),
      fetchWhenly(authHeader, yesterdayISO).catch(e => { console.error('Whenly stats failed:', e.message); return null; }),
      fetchWorkerStats(WHATWORD_URL, process.env.WHATWORD_ADMIN_TOKEN, yesterdayISO).catch(e => { console.error('What Word stats failed:', e.message); return null; }),
      fetchWorkerStats(GROUPIE_URL, process.env.GROUPIE_ADMIN_TOKEN, yesterdayISO).catch(e => { console.error('Groupie stats failed:', e.message); return null; }),
      fetchWorkerStats(WAGDAILY_URL, process.env.WAGDAILY_ADMIN_TOKEN, yesterdayISO).catch(e => { console.error('W&G Daily stats failed:', e.message); return null; }),
      fetchWorkerStats(SPELLBOUND_URL, process.env.SPELLBOUND_ADMIN_TOKEN, yesterdayISO).catch(e => { console.error('Spellbound stats failed:', e.message); return null; }),
      fetchWorkerStats(GUFFINOES_URL, process.env.GUFFINOES_ADMIN_TOKEN, yesterdayISO).catch(e => { console.error('Guffinoes stats failed:', e.message); return null; }),
      fetchWorkerStats(HEXADEC_URL, process.env.HEXADEC_ADMIN_TOKEN, yesterdayISO).catch(e => { console.error('Hexadec stats failed:', e.message); return null; }),
      fetchWordRaver(yesterdayISO).catch(e => { console.error('Word Raver stats failed:', e.message); return null; }),
      fetchDayStats('gufftumble', yesterdayISO).catch(e => { console.error('Guff Tumble stats failed:', e.message); return null; }),
      // Whenly Football (14 Nov 2026): no database of its own either; the league has its day
      fetchDayStats('whenlyfootball', yesterdayISO).catch(e => { console.error('Whenly Football stats failed:', e.message); return null; }),
    ]);

    // Queue depth for the two games whose puzzles are written ahead by Claude
    // scheduled tasks (since 23 Oct 2026; no API generator any more). A low
    // number means the weekly task has stopped running.
    const [wwQueue, groupieQueue] = await Promise.all([
      fetchHealth(WHATWORD_URL).catch(e => { console.error('What Word health failed:', e.message); return null; }),
      fetchHealth(GROUPIE_URL).catch(e => { console.error('Groupie health failed:', e.message); return null; }),
    ]);

    // Where they came from, and the weekly Best-of (which the email links to).
    const [sources, weekly] = await Promise.all([
      fetchSources(GROUPIE_URL, yesterdayISO).catch(e => { console.error('Sources failed:', e.message); return null; }),
      fetchWeeklyPlays(SITE_ID, authHeader, yesterdayISO).catch(e => { console.error('Weekly plays failed:', e.message); return null; }),
    ]);

    const html = buildHtml({ yesterdayLabel, pqd, whenly, whatword, groupie, wagdaily, spellbound, guffinoes, hexadec, wordraver, gufftumble, whenlyfootball, sources, weekly, wwQueue, groupieQueue });

    const n = v => (v && typeof v.players === 'number') ? v.players : '—';
    const fromEmail = emailTotals(sources);
    const emailBit = fromEmail ? ` · Email ${fromEmail.visits}→${fromEmail.completed}` : '';
    const subject = `Games — Guff Tumble ${n(gufftumble)} · Word Raver ${n(wordraver)} · PQD ${n(pqd)} · Whenly ${n(whenly)} · Whenly Football ${n(whenlyfootball)} · WhatWord ${n(whatword)} · Groupie ${n(groupie)} · W&G Daily ${n(wagdaily)} · Spellbound ${n(spellbound)} · Guffinoes ${n(guffinoes)} · Hexadec ${n(hexadec)}${emailBit} · ${yesterdayLabel}`;

    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Pub Quiz Daily <hello@pubquizdaily.com>',
        to: [REPORT_EMAIL],
        subject,
        html,
      }),
    });

    if (!sendRes.ok) {
      const err = await sendRes.text();
      console.error('Resend error:', err);
      return { statusCode: 500, body: 'Email send failed' };
    }

    console.log(`Combined daily report sent for ${yesterdayISO}`);
    return { statusCode: 200, body: 'OK' };

  } catch (e) {
    console.error('Daily report error:', e);
    return { statusCode: 500, body: 'Internal error' };
  }
};

// ── Pub Quiz Daily: this site's blobs ────────────────────────────────────────

async function fetchPqd(siteId, authHeader, dayISO) {
  const listRes = await fetch(`https://api.netlify.com/api/v1/blobs/${siteId}/quiz-stats`, { headers: authHeader });
  if (!listRes.ok) throw new Error(`blob list ${listRes.status}`);
  const blobs = ((await listRes.json()).blobs || []).filter(b => b.key.startsWith(dayISO));

  const qStats = (await Promise.all(blobs.map(async blob => {
    const res = await fetch(`https://api.netlify.com/api/v1/blobs/${siteId}/quiz-stats/${blob.key}`, { headers: authHeader });
    if (!res.ok) return null;
    const data = await res.json();
    const parts = blob.key.split('-');
    const index = parts.length === 4 ? parseInt(parts[3]) : 0;
    return { index, total: data.total || 0, correctCount: data.correctCount || 0 };
  }))).filter(Boolean).sort((a, b) => a.index - b.index);

  const answers = qStats.reduce((s, q) => s + q.total, 0);
  const correct = qStats.reduce((s, q) => s + q.correctCount, 0);

  let shares = 0;
  const shareRes = await fetch(`https://api.netlify.com/api/v1/blobs/${siteId}/quiz-shares/daily-${dayISO}`, { headers: authHeader });
  if (shareRes.ok) shares = (await shareRes.json()).count || 0;

  return {
    players: qStats.length ? Math.max(...qStats.map(q => q.total)) : 0,
    avgPct: answers ? Math.round((correct / answers) * 100) : null,
    shares,
    questions: qStats,
  };
}

// ── Whenly: the Whenly site's blobs, same Netlify account token ─────────────

async function fetchWhenly(authHeader, dayISO) {
  const whenlySite = process.env.WHENLY_SITE_ID;
  if (!whenlySite) throw new Error('WHENLY_SITE_ID not set');

  const listRes = await fetch(`https://api.netlify.com/api/v1/blobs/${whenlySite}/whenly-stats`, { headers: authHeader });
  if (!listRes.ok) throw new Error(`blob list ${listRes.status}`);
  const blobs = ((await listRes.json()).blobs || []).filter(b => b.key.startsWith(dayISO));

  const qStats = (await Promise.all(blobs.map(async blob => {
    const res = await fetch(`https://api.netlify.com/api/v1/blobs/${whenlySite}/whenly-stats/${blob.key}`, { headers: authHeader });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      total: data.total || 0,
      totalDiff: data.totalDiff || 0,
      perfectCount: data.perfectCount || 0,
    };
  }))).filter(Boolean);

  const answers = qStats.reduce((s, q) => s + q.total, 0);
  const totalDiff = qStats.reduce((s, q) => s + q.totalDiff, 0);
  const avgDiff = answers ? Math.round(totalDiff / answers) : null;

  let shares = 0;
  const shareRes = await fetch(`https://api.netlify.com/api/v1/blobs/${whenlySite}/whenly-shares/daily-${dayISO}`, { headers: authHeader });
  if (shareRes.ok) shares = (await shareRes.json()).count || 0;

  return {
    players: qStats.length ? Math.max(...qStats.map(q => q.total)) : 0,
    avgScore: avgDiff === null ? null : Math.max(0, 50 - avgDiff),
    perfects: qStats.reduce((s, q) => s + (q.perfectCount || 0), 0),
    shares,
  };
}

// ── What Word & Groupie: their Workers' /api/stats, admin-gated ─────────────

async function fetchWorkerStats(baseUrl, adminToken, dayISO) {
  if (!adminToken) throw new Error('admin token not set');
  const res = await fetch(`${baseUrl}/api/stats?date=${dayISO}`, {
    headers: { 'Authorization': `Bearer ${adminToken}` },
  });
  if (!res.ok) throw new Error(`stats API ${res.status}`);
  return await res.json();
}

// ── Word Raver (was Guff3000; joined the daily games 5 Nov 2026) ─────────────
// Its Worker's own /api/stats is public aggregates (no ids), one entry per UK day:
// visitors, started, finished, avgScore (of 3000), avgTime (s), perfect, and per board
// reached / solved / hints / bonus. `players` = people who pressed START on the day's boards.
async function fetchWordRaver(dayISO) {
  const res = await fetch(`${WORDRAVER_URL}/api/stats?days=3&mode=daily`);
  if (!res.ok) throw new Error(`stats API ${res.status}`);
  const d = await res.json();
  const day = (d.days || []).find(x => x.date === dayISO);
  if (!day) throw new Error(`no entry for ${dayISO}`);
  const b = day.boards || [];
  return {
    players: day.started || 0,
    visitors: day.visitors || 0,
    finished: day.finished || 0,
    finishRate: day.started ? Math.round(100 * (day.finished || 0) / day.started) : null,
    avgScore: day.avgScore == null ? null : Math.round(day.avgScore),
    avgTime: day.avgTime == null ? null : Math.round(day.avgTime),
    perfect: day.perfect || 0,
    solved: b.map(x => x.solved || 0),
    hints: b.reduce((t, x) => t + (x.hints || 0), 0),
    bonus: b.reduce((t, x) => t + (x.bonus || 0), 0),
  };
}

// ── Guff Tumble (joined the daily games 11 Nov 2026) ─────────────────────────
// It keeps no database, so its day comes from the league (every finisher's score goes there
// through the guff bar): public aggregates, no ids. Score = the length of the word that counts;
// max = the day's longest word; ms = when it was folded.
async function fetchDayStats(game, dayISO) {
  const res = await fetch(`${GROUPIE_URL}/api/daystats?game=${game}&date=${dayISO}`);
  if (!res.ok) throw new Error(`daystats API ${res.status}`);
  const d = await res.json();
  return {
    players: d.finished || 0,
    visitors: d.visitors || 0,
    finishRate: d.visitors ? Math.round(100 * (d.finished || 0) / d.visitors) : null,
    avgScore: d.avgScore,
    avgSecs: d.avgMs == null ? null : Math.round(d.avgMs / 100) / 10,
    max: d.max,
    perfect: d.perfect || 0,
    zero: d.zero || 0,
    spread: d.spread || [],
  };
}

// Public /api/health: { today, queued, through } = puzzles on file from today.
async function fetchHealth(baseUrl) {
  const res = await fetch(`${baseUrl}/api/health`);
  if (!res.ok) throw new Error(`health API ${res.status}`);
  return await res.json();
}

// One line under a game card: how far ahead its puzzles run, in red when
// it is time to check the scheduled task that writes them.
function queueLine(q, lowAt, taskName) {
  if (!q) return `<div style="margin-top:10px;font-size:12px;color:#c0622e;">Puzzle queue unreachable (/api/health)</div>`;
  const low = (q.queued || 0) < lowAt;
  const colour = low ? '#c0622e' : '#8a857d';
  const warn = low ? ` · <strong>low: check the "${taskName}" scheduled task</strong>` : '';
  return `<div style="margin-top:10px;font-size:12px;color:${colour};">Puzzles on file to ${q.through || '—'} (${q.queued || 0} days)${warn}</div>`;
}

// ── Sources: the guff-bar visit pings, aggregated by groupie ─────────────────
// { date, games: { pqd: { visits, completed, refs: { friday: { visits, completed } } }, … } }

async function fetchSources(baseUrl, dayISO) {
  const res = await fetch(`${baseUrl}/api/sources?date=${dayISO}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

// The Friday email's refs are PER LINK since 2026-09-17: 'friday-hero',
// 'friday-card-whatword', and so on ('friday' bare is the pre-17-Sept value,
// still present in historic rows). Match on the PREFIX. An exact lookup for
// 'friday' reads zero for every game and looks exactly like a dead newsletter.
const EMAIL_REF = 'friday';
const isEmailRef = (ref) => ref === EMAIL_REF || ref.startsWith(`${EMAIL_REF}-`);

// Every email ref for one game, summed. Returns null when the game has none,
// which is what the old `refs[EMAIL_REF]` lookup returned, so callers are
// unchanged.
function emailRef(game) {
  if (!game || !game.refs) return null;
  let visits = 0, completed = 0, found = false;
  for (const [ref, r] of Object.entries(game.refs)) {
    if (!isEmailRef(ref)) continue;
    found = true;
    visits += r.visits || 0;
    completed += r.completed || 0;
  }
  return found ? { visits, completed } : null;
}
const SOURCE_GAMES = [
  // Order is Carl's ranking (Sep 2026), the same in every list. Wordminer and
  // Guffitaire (25 Sept 2026) have no stats API of their own yet, so the
  // docket's visited/finished counts here are their only line in this report.
  ['whenlyfootball', 'Whenly Football'], ['gufftumble', 'Guff Tumble'], ['wordraver', 'Word Raver'], ['guffitaire', 'Guffitaire'], ['pqd', 'Pub Quiz'], ['wagdaily', 'W&G Daily'],
  ['hexadec', 'Hexadec'], ['wordminer', 'Wordminer'], ['whenly', 'Whenly'], ['helmet', 'Helmet'], ['groupie', 'Groupie'], ['spellbound', 'Spellbound'],
  ['whatword', 'What Word'], ['guffinoes', 'Guffinoes'],
];

// Totals across the games of what the email brought. Plays, not people:
// one person playing three games counts three times.
function emailTotals(sources) {
  if (!sources || !sources.games) return null;
  let visits = 0, completed = 0;
  for (const [key] of SOURCE_GAMES) {
    const r = emailRef(sources.games[key]);
    if (r) { visits += r.visits || 0; completed += r.completed || 0; }
  }
  return { visits, completed };
}

// ── Weekly Best-of plays: blob written by weekly.html at the final panel ─────

async function fetchWeeklyPlays(siteId, authHeader, dayISO) {
  const res = await fetch(`https://api.netlify.com/api/v1/blobs/${siteId}/quiz-stats/weekly-${dayISO}-play`, { headers: authHeader });
  if (res.status === 404) return { plays: 0, fullMarks: 0 };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return { plays: data.total || 0, fullMarks: data.correctCount || 0 };
}

// ── HTML ─────────────────────────────────────────────────────────────────────

function tile(value, label, size) {
  const fs = size === 'big' ? 28 : 20;
  const v = (value === null || value === undefined) ? '—' : value;
  return `
    <td align="center" style="padding:4px 6px;">
      <div style="font-size:${fs}px;font-weight:600;color:#1a1a1a;line-height:1.1;">${v}</div>
      <div style="font-size:10px;color:#6b6b6b;text-transform:uppercase;letter-spacing:0.06em;margin-top:4px;">${label}</div>
    </td>`;
}

function gameCard(name, accent, url, tiles, extraHtml) {
  return `
    <div style="background:white;border:1px solid #e0ddd8;border-left:4px solid ${accent};border-radius:12px;padding:20px 24px;margin-bottom:14px;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${accent};margin-bottom:12px;">
        ${name} <span style="font-weight:400;color:#b3aea6;">· ${url.replace(/^https?:\/\//, '')}</span>
      </div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${tiles}</tr></table>
      ${extraHtml || ''}
    </div>`;
}

function buildHtml({ yesterdayLabel, pqd, whenly, whatword, groupie, wagdaily, spellbound, guffinoes, hexadec, wordraver, gufftumble, whenlyfootball, sources, weekly, wwQueue, groupieQueue }) {
  const p = v => (v && typeof v.players === 'number') ? v.players : null;

  // Summary strip: the six player counts side by side.
  const summary = `
    <div style="background:#1a1a1a;border-radius:12px;padding:20px 12px;margin-bottom:18px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        ${[['Guff Tumble', p(gufftumble), '#3d8eb9'], ['Word Raver', p(wordraver), '#ff2fd6'], ['PQD', p(pqd), '#4a7c59'], ['W&amp;G Daily', p(wagdaily), '#2ee6c9'], ['Hexadec', p(hexadec), '#c8763a'], ['Whenly', p(whenly), '#c9772f'], ['Whenly ⚽', p(whenlyfootball), '#2e9e57'], ['Groupie', p(groupie), '#00c2cc'], ['Spellbound', p(spellbound), '#7f9dff'], ['What Word', p(whatword), '#ff48b0'], ['Guffinoes', p(guffinoes), '#b8912f']].map(([label, val, colour]) => `
          <td align="center" style="padding:0 6px;">
            <div style="font-size:26px;font-weight:700;color:#ffffff;line-height:1.1;">${val === null ? '—' : val}</div>
            <div style="font-size:10px;color:${colour};text-transform:uppercase;letter-spacing:0.08em;margin-top:5px;font-weight:700;">${label}</div>
          </td>`).join('')}
      </tr></table>
      <div style="text-align:center;font-size:10px;color:#8a857d;margin-top:10px;letter-spacing:0.06em;">PLAYERS YESTERDAY</div>
    </div>`;

  // Where they came from: visitors vs finishers per game, and the email's share.
  // "Visitors" is anyone whose browser loaded a game page (the guff-bar's
  // arrival ping), so this is the only place bounces show up.
  const srcRows = SOURCE_GAMES.map(([key, label]) => {
    const g = sources && sources.games && sources.games[key];
    const e = emailRef(g);
    const cell = v => (v === null || v === undefined) ? '—' : v;
    const emailCell = e ? `${e.visits} → ${e.completed}` : (g ? '0' : '—');
    return `<tr>
      <td style="padding:6px 10px;font-size:12px;color:#1a1a1a;">${label}</td>
      <td align="right" style="padding:6px 10px;font-size:12px;color:#1a1a1a;">${cell(g && g.visits)}</td>
      <td align="right" style="padding:6px 10px;font-size:12px;color:#1a1a1a;">${cell(g && g.completed)}</td>
      <td align="right" style="padding:6px 10px;font-size:12px;font-weight:600;color:${e && e.completed ? '#4a7c59' : '#6b6b6b'};">${emailCell}</td>
    </tr>`;
  }).join('');
  // Which link they pressed, not just which game they reached. Only renders
  // once per-link refs are actually flowing, so it is silent on historic days.
  const linkCounts = {};
  for (const [key] of SOURCE_GAMES) {
    const g = sources && sources.games && sources.games[key];
    if (!g || !g.refs) continue;
    for (const [ref, r] of Object.entries(g.refs)) {
      if (!isEmailRef(ref) || ref === EMAIL_REF) continue;
      linkCounts[ref] = (linkCounts[ref] || 0) + (r.visits || 0);
    }
  }
  const linkEntries = Object.entries(linkCounts).sort((a, b) => b[1] - a[1]);
  const linkLine = linkEntries.length
    ? `<div style="font-size:12px;color:#6b6b6b;margin-top:10px;line-height:1.7;">Link pressed: ${linkEntries.map(([ref, n]) => `${ref.slice(EMAIL_REF.length + 1)} <strong style="color:#1a1a1a;">${n}</strong>`).join(' · ')}</div>`
    : '';
  const weeklyLine = weekly
    ? `<div style="font-size:12px;color:#6b6b6b;margin-top:12px;">Weekly Best-of (where the email's big button goes): <strong style="color:#1a1a1a;">${weekly.plays}</strong> play${weekly.plays === 1 ? '' : 's'}, ${weekly.fullMarks} full marks</div>`
    : `<div style="font-size:12px;color:#6b6b6b;margin-top:12px;">Weekly Best-of: unreachable</div>`;
  const sourcesCard = `
    <div style="background:white;border:1px solid #e0ddd8;border-left:4px solid #1a1a1a;border-radius:12px;padding:20px 24px;margin-bottom:14px;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#1a1a1a;margin-bottom:12px;">
        Where they came from <span style="font-weight:400;color:#b3aea6;">· visitors vs finishers</span>
      </div>
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:4px 10px;font-size:10px;color:#6b6b6b;text-transform:uppercase;letter-spacing:0.06em;">Game</td>
          <td align="right" style="padding:4px 10px;font-size:10px;color:#6b6b6b;text-transform:uppercase;letter-spacing:0.06em;">Visited</td>
          <td align="right" style="padding:4px 10px;font-size:10px;color:#6b6b6b;text-transform:uppercase;letter-spacing:0.06em;">Finished</td>
          <td align="right" style="padding:4px 10px;font-size:10px;color:#6b6b6b;text-transform:uppercase;letter-spacing:0.06em;">From the email</td>
        </tr>
        ${srcRows}
      </table>
      ${linkLine}
      ${weeklyLine}
      ${sources ? '' : '<div style="font-size:11px;color:#c0622e;margin-top:8px;">Sources API unreachable — groupie.carlosfandango.net/api/sources</div>'}
    </div>`;

  // PQD card, with its per-question table when available.
  const qRows = (pqd && pqd.questions || []).map((q, i) => {
    const pct = q.total > 0 ? Math.round((q.correctCount / q.total) * 100) : 0;
    const bar = '█'.repeat(Math.round(pct / 10)) + '░'.repeat(10 - Math.round(pct / 10));
    return `<tr>
      <td style="padding:6px 10px;color:#6b6b6b;font-size:12px;">Q${i + 1}</td>
      <td style="padding:6px 10px;font-size:12px;color:#1a1a1a;">${q.total}</td>
      <td style="padding:6px 10px;font-family:monospace;font-size:11px;color:#4a7c59;">${bar}</td>
      <td style="padding:6px 10px;font-size:12px;font-weight:600;color:${pct >= 60 ? '#4a7c59' : pct >= 40 ? '#c08030' : '#c0622e'}">${pct}%</td>
    </tr>`;
  }).join('');
  const pqdTable = qRows ? `
    <table style="width:100%;border-collapse:collapse;border-top:1px solid #f0ede8;margin-top:14px;">${qRows}</table>` : '';

  const pqdCard = pqd
    ? gameCard('Pub Quiz Daily', '#4a7c59', 'pubquizdaily.com',
        tile(pqd.players, 'players', 'big') + tile(pqd.avgPct === null ? null : pqd.avgPct + '%', 'avg correct') + tile(pqd.shares, 'shares'), pqdTable)
    : gameCard('Pub Quiz Daily', '#4a7c59', 'pubquizdaily.com', tile(null, 'unreachable', 'big'));

  const whenlyCard = whenly
    ? gameCard('Whenly', '#c9772f', 'whenly.carlosfandango.net',
        tile(whenly.players, 'players', 'big') + tile(whenly.avgScore === null ? null : whenly.avgScore + '/50', 'avg score') + tile(whenly.perfects, '🎯 perfects') + tile(whenly.shares, 'shares'))
    : gameCard('Whenly', '#c9772f', 'whenly.carlosfandango.net', tile(null, 'unreachable', 'big'));

  const wwCard = whatword
    ? gameCard('What Word', '#ff48b0', 'what-word',
        tile(whatword.players, 'players', 'big') + tile(whatword.avgScore === null ? null : whatword.avgScore + '/3', 'avg score') + tile(whatword.allTime ? whatword.allTime.players : null, 'all-time plays'),
        queueLine(wwQueue, 14, 'Weekly What Word top-up'))
    : gameCard('What Word', '#ff48b0', 'what-word', tile(null, 'unreachable', 'big'), queueLine(wwQueue, 14, 'Weekly What Word top-up'));

  const groupieCard = groupie
    ? gameCard('Groupie', '#00c2cc', 'groupie.carlosfandango.net',
        tile(groupie.players, 'players', 'big') + tile(groupie.solveRate === null || groupie.solveRate === undefined ? null : groupie.solveRate + '%', 'solved it') + tile(groupie.avgMistakes ?? null, 'avg slips') + tile(groupie.allTime ? groupie.allTime.players : null, 'all-time plays'),
        queueLine(groupieQueue, 8, 'Groupie weekly grids'))
    : gameCard('Groupie', '#00c2cc', 'groupie.carlosfandango.net', tile(null, 'unreachable', 'big'), queueLine(groupieQueue, 8, 'Groupie weekly grids'));

  // Words and Guff Daily (took Twentee's place 20 Sept 2026): how many found the day's best
  // play, and the board's best under the tiles. boardsThrough is when the puzzle files run out.
  const wagdailyCard = wagdaily
    ? gameCard('Words and Guff Daily', '#0E4F58', 'wordsandguff.carlosfandango.net',
        tile(wagdaily.players, 'players', 'big') + tile(wagdaily.foundRate === null || wagdaily.foundRate === undefined ? null : wagdaily.foundRate + '%', 'found the best') + tile(wagdaily.avgTotal ?? null, 'avg score') + tile(wagdaily.allTime ? wagdaily.allTime.players : null, 'all-time plays'),
        wagdaily.bestWord ? `<div style="margin-top:10px;font-size:12px;color:#8a857d;">Best play ${String(wagdaily.bestWord).replace(/[^A-Z]/g, '')} for ${Number(wagdaily.best) || 0}${wagdaily.avgSeconds ? ` · ${wagdaily.avgSeconds}s to play on average` : ''}${wagdaily.boardsThrough ? ` · boards on file to ${wagdaily.boardsThrough}` : ''}</div>` : '')
    : gameCard('Words and Guff Daily', '#0E4F58', 'wordsandguff.carlosfandango.net', tile(null, 'unreachable', 'big'));

  const spellboundCard = spellbound
    ? gameCard('Spellbound', '#2563c9', 'spellbound.carlosfandango.net',
        tile(spellbound.players, 'players', 'big') + tile(spellbound.completionRate === null || spellbound.completionRate === undefined ? null : spellbound.completionRate + '%', 'cleared the day') + tile(spellbound.avgWords ?? null, 'avg words') + tile(spellbound.allTime ? spellbound.allTime.players : null, 'all-time plays'))
    : gameCard('Spellbound', '#2563c9', 'spellbound.carlosfandango.net', tile(null, 'unreachable', 'big'));

  // Guffinoes reports dominoes down and points, not a word count — the day is
  // "how much of the bag went down", so that is the rate worth watching.
  const guffinoesCard = guffinoes
    ? gameCard('Guffinoes', '#3f4a41', 'guffinoes.carlosfandango.net',
        tile(guffinoes.players, 'players', 'big') + tile(guffinoes.completionRate === null || guffinoes.completionRate === undefined ? null : guffinoes.completionRate + '%', 'laid all twelve') + tile(guffinoes.avgDown ?? null, 'avg down') + tile(guffinoes.avgScore ?? null, 'avg score'))
    : gameCard('Guffinoes', '#3f4a41', 'guffinoes.carlosfandango.net', tile(null, 'unreachable', 'big'));

  // Hexadec's own measure is the share of the day's best possible score that
  // players actually took — the one number that says whether the puzzle was
  // played well rather than merely finished.
  const hexadecCard = hexadec
    ? gameCard('Hexadec', '#c8763a', 'hexadec.carlosfandango.net',
        tile(hexadec.players, 'players', 'big') + tile(hexadec.completionRate === null || hexadec.completionRate === undefined ? null : hexadec.completionRate + '%', 'all four words') + tile(hexadec.avgPctOfBest === null || hexadec.avgPctOfBest === undefined ? null : hexadec.avgPctOfBest + '%', 'of the best') + tile(hexadec.avgScore ?? null, 'avg score'))
    : gameCard('Hexadec', '#c8763a', 'hexadec.carlosfandango.net', tile(null, 'unreachable', 'big'));

  // Word Raver: three boards a day out of 3000. Finished = got through all three (solved or not).
  const mmss = s => s == null ? null : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  const wordraverCard = wordraver
    ? gameCard('Word Raver', '#c2187f', 'wordraver.carlosfandango.net',
        tile(wordraver.players, 'players', 'big') + tile(wordraver.finishRate === null ? null : wordraver.finishRate + '%', 'all three boards') + tile(wordraver.avgScore === null ? null : wordraver.avgScore.toLocaleString('en-GB') + '/3000', 'avg score') + tile(wordraver.perfect, '🌀 perfect 3000s'),
        `<div style="margin-top:10px;font-size:12px;color:#8a857d;">Opened ${wordraver.visitors} · solved board 1/2/3: ${wordraver.solved.join(' / ')} · ${wordraver.hints} hint${wordraver.hints === 1 ? '' : 's'} · ${wordraver.bonus} bonus chance${wordraver.bonus === 1 ? '' : 's'}${wordraver.avgTime ? ` · typical day ${mmss(wordraver.avgTime)}` : ''}</div>`)
    : gameCard('Word Raver', '#c2187f', 'wordraver.carlosfandango.net', tile(null, 'unreachable', 'big'));

  // Guff Tumble: one word a day, graded against the day's longest. Players = finishers on the league.
  const gt = gufftumble;
  const gufftumbleCard = gt
    ? gameCard('Guff Tumble', '#3d8eb9', 'gufftumble.carlosfandango.net',
        tile(gt.players, 'players', 'big') + tile(gt.avgScore === null ? null : gt.avgScore + (gt.max ? '/' + gt.max : ''), 'avg letters') + tile(gt.avgSecs === null ? null : gt.avgSecs + 's', 'avg fold') + tile(gt.perfect, '🧺 spotless'),
        `<div style="margin-top:10px;font-size:12px;color:#8a857d;">Opened ${gt.visitors}${gt.finishRate === null ? '' : ` · ${gt.finishRate}% finished`} · ${gt.zero} lost a sock (no word)${gt.spread.length ? ` · lengths: ${gt.spread.map(x => `${x.score}×${x.n}`).join(', ')}` : ''}</div>`)
    : gameCard('Guff Tumble', '#3d8eb9', 'gufftumble.carlosfandango.net', tile(null, 'unreachable', 'big'));

  // Whenly Football: three football moments a day, start on 50, a point off per year out.
  const wf = whenlyfootball;
  const wfSecs = s => s == null ? null : Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
  const whenlyfootballCard = wf
    ? gameCard('Whenly Football', '#1d6537', 'football.carlosfandango.net',
        tile(wf.players, 'players', 'big') + tile(wf.avgScore === null ? null : wf.avgScore + '/50', 'avg score') + tile(wf.avgSecs === null ? null : wfSecs(wf.avgSecs), 'avg time') + tile(wf.perfect, '⚽ perfect 50s'),
        `<div style="margin-top:10px;font-size:12px;color:#8a857d;">Opened ${wf.visitors}${wf.finishRate === null ? '' : ` · ${wf.finishRate}% finished`}${wf.spread.length ? ` · best ${wf.spread[0].score}, lowest ${wf.spread[wf.spread.length - 1].score}` : ''}</div>`)
    : gameCard('Whenly Football', '#1d6537', 'football.carlosfandango.net', tile(null, 'unreachable', 'big'));

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="background:#faf9f7;font-family:'DM Sans',system-ui,sans-serif;margin:0;padding:40px 24px;">
  <div style="max-width:560px;margin:0 auto;">

    <div style="margin-bottom:24px;">
      <div style="font-family:Georgia,serif;font-size:22px;font-weight:700;color:#1a1a1a;margin-bottom:4px;">The Games</div>
      <div style="font-size:13px;color:#6b6b6b;">Daily report — ${yesterdayLabel}</div>
    </div>

    ${summary}
    ${sourcesCard}
    ${gufftumbleCard}
    ${wordraverCard}
    ${pqdCard}
    ${wagdailyCard}
    ${hexadecCard}
    ${whenlyCard}
    ${whenlyfootballCard}
    ${groupieCard}
    ${spellboundCard}
    ${wwCard}
    ${guffinoesCard}

    <div style="text-align:center;margin-top:20px;">
      <a href="https://pubquizdaily.com/stats.html" style="font-size:13px;color:#6b6b6b;text-decoration:none;">PQD stats dashboard →</a>
    </div>

    <div style="margin-top:28px;font-size:11px;color:#c8c8c8;text-align:center;">
      Guff Tumble · Word Raver · Pub Quiz Daily · Words and Guff Daily · Hexadec · Whenly · Whenly Football · Groupie · Spellbound · What Word · Guffinoes — one report, sent via pubquizdaily.com
    </div>

  </div>
</body>
</html>`;
}

module.exports.buildHtml = buildHtml;
