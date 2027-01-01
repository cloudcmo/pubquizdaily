// netlify/functions/weekly-preview.js
// Thursday ~18:30 UK: builds the upcoming Friday "Weekly Best-of" teaser and
// emails a PREVIEW to the admin, 12 hours before the real send, with a
// one-click "cancel this week" button. The built email is stored so Friday's
// broadcast sends exactly what was previewed.
//
// DST-proof: netlify.toml fires this at 17:30 AND 18:30 UTC on Thursdays; the
// gate below only proceeds when it's the 18:xx hour in Europe/London, so
// exactly one firing runs and it's always ~18:30 UK year-round.
//
// The email is a TEASER whose only job is the click-through to the weekly page.
// Intro copy is written by an AI model from the week's questions (with a
// templated fallback). Subject line is one of the actual questions. Stats are
// percentages only.
//
// It also carries a small "New game" promo for Whenly (the daily guess-the-year
// game). The promo looks at the questions live on Whenly for the SEND day (the
// Friday), teases 2-3 of them without revealing any years, and links out to
// whenly.co.uk. Everything Whenly is best-effort: any failure just drops the
// promo block — it must never hold up the Pub Quiz Daily email.

const { fetchSheetRows } = require('../lib/sheet');
const { loadPickSet, addPicks, pickKey } = require('../lib/weekly-picks');
// From 30 Oct 2026 (Carl, 23 Oct): three blocks a week, PQD always one of them,
// rotating hand-written copy and real examples from past puzzles. No AI calls.
const { PLAN_FROM, planFor, nth } = require('../lib/friday-lineup');
const { QUIZ_INTROS, PQD_CARD_OPENERS, OPENERS } = require('../lib/friday-copy');
// One bank per game: real past puzzles, plain text. A missing or broken bank
// just means that game's card shows its opener without an example.
const loadBank = load => { try { const b = load(); return Array.isArray(b.items) ? b.items : []; } catch { return []; } };
const BANKS = {
  whenly:     loadBank(() => require('../lib/email-banks/whenly.json')),
  whatword:   loadBank(() => require('../lib/email-banks/whatword.json')),
  groupie:    loadBank(() => require('../lib/email-banks/groupie.json')),
  hexadec:    loadBank(() => require('../lib/email-banks/hexadec.json')),
  wagdaily:   loadBank(() => require('../lib/email-banks/wagdaily.json')),
  spellbound: loadBank(() => require('../lib/email-banks/spellbound.json')),
  wordminer:  loadBank(() => require('../lib/email-banks/wordminer.json')),
  guffitaire: loadBank(() => require('../lib/email-banks/guffitaire.json')),
  helmet:     loadBank(() => require('../lib/email-banks/helmet.json')),
  wordraver:  loadBank(() => require('../lib/email-banks/wordraver.json')),
  gufftumble: loadBank(() => require('../lib/email-banks/gufftumble.json')),
  whenlyfootball: loadBank(() => require('../lib/email-banks/whenlyfootball.json')),
  manic:      loadBank(() => require('../lib/email-banks/manic.json')),
};

const BASE = 'https://pubquizdaily.com';
const WEEKLY_URL = `${BASE}/weekly.html`;
// Every link in the email carries a ref beginning 'friday'. guff-bar.js on
// each site remembers it for the day and reports it with the arrival ping, so
// the daily report can say how many players the email actually brought.
//
// The ref is PER LINK, not per send: 'friday-hero' for the big quiz button,
// 'friday-card-<game>' for a game card's button. Anything reading these must
// match on the 'friday' PREFIX, never on the literal string — daily-report.js
// and groupie's /api/sources were both written when there was only one value.
//
// HARD LIMIT: 24 characters. guff-bar.js matches /[?&]ref=([A-Za-z0-9_-]{1,24})/
// and groupie's /api/visit tests /^[a-z0-9_-]{1,24}$/, so a longer value is
// silently truncated by one and dropped by the other. The longest value in use
// is 'friday-card-spellbound' (22). Lowercase only: both sides lowercase it.
const EMAIL_REF = 'friday';
const refFor = (slot) => (slot ? `${EMAIL_REF}-${slot}` : EMAIL_REF).toLowerCase().slice(0, 24);
const withRef = (url, slot) => `${url}${url.includes('?') ? '&' : '?'}ref=${refFor(slot)}`;
const MIN_SAMPLE = 4;                 // hide a % until at least this many answers
// How many questions to auto-pick for the week when nobody flagged any "W"
// in the sheet (Carl's manual weekly-picking step is retired as of 2026-08-13
// — see WEEKLY_AUTO_SELECT_COUNT usage in fetchWeeklyQuestions below).
const WEEKLY_AUTO_SELECT_COUNT = 11;
// Which Claude model writes the teaser copy. Prefer a known-good name, and if
// the key can't use it, ask the API what it CAN use rather than hard-depending
// on a name that may change. ANTHROPIC_MODEL overrides. If everything fails we
// fall back to templated copy and say why in the admin preview.
const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_MODELS = [process.env.ANTHROPIC_MODEL, 'claude-haiku-4-5', 'claude-sonnet-4-5'].filter(Boolean);

// ── What Word promo (best-effort; never blocks the main email) ──
const WHATWORD_URL = process.env.WHATWORD_URL || 'https://whatword.carlosfandango.net';
// The What Word admin token lets the Thursday-evening build read FRIDAY's
// puzzle (the API refuses future dates to everyone else). Set this on the
// Netlify site: WHATWORD_ADMIN_TOKEN = contents of whatword's .admin-token.
const WHATWORD_ADMIN_TOKEN = process.env.WHATWORD_ADMIN_TOKEN;

// ── Groupie promo (best-effort; never blocks the main email) ──
const GROUPIE_URL = process.env.GROUPIE_URL || 'https://groupie.carlosfandango.net';
// The Groupie admin token lets the Thursday-evening build read FRIDAY's grid
// (the API refuses future dates to everyone else). Set this on the Netlify
// site: GROUPIE_ADMIN_TOKEN = contents of groupie's .admin-token.
const GROUPIE_ADMIN_TOKEN = process.env.GROUPIE_ADMIN_TOKEN;

// ── Spellbound + Guffinoes promos ──
// Both are deliberately teased with TEMPLATE copy, no API reads: Spellbound's day is
// built client-side from the date seed, so there's nothing safe or cheap to fetch.
// Static copy can't spoil and can't fail. Guffinoes builds its bag client-side from
// the date seed, same as Spellbound.
//
// ── Words and Guff Daily (took Twentee's place, 20 Sept 2026) ──
// Template teaser plus a real peek: the send day's rack of eight, which is the puzzle,
// not the answer. The Worker only serves future boards to its admin token, so set
// WAGDAILY_ADMIN_TOKEN on this Netlify site (the same one the daily report uses).
const WAGDAILY_URL = process.env.WAGDAILY_URL || 'https://wordsandguff.carlosfandango.net';
const WAGDAILY_ADMIN_TOKEN = process.env.WAGDAILY_ADMIN_TOKEN;
const SPELLBOUND_URL = process.env.SPELLBOUND_URL || 'https://spellbound.carlosfandango.net';
const GUFFINOES_URL = process.env.GUFFINOES_URL || 'https://guffinoes.carlosfandango.net';
const HEXADEC_URL = process.env.HEXADEC_URL || 'https://hexadec.carlosfandango.net';
const WORDMINER_URL = process.env.WORDMINER_URL || 'https://wordminer.carlosfandango.net';
const GUFFITAIRE_URL = process.env.GUFFITAIRE_URL || 'https://guffitaire.carlosfandango.net';
const HELMET_URL = process.env.HELMET_URL || 'https://wordhelmet.carlosfandango.net';
const WORDRAVER_URL = process.env.WORDRAVER_URL || 'https://wordraver.carlosfandango.net';
const GUFFTUMBLE_URL = process.env.GUFFTUMBLE_URL || 'https://gufftumble.carlosfandango.net';
const WHENLYFOOTBALL_URL = 'https://football.carlosfandango.net';
const GUFFHEAD_URL = 'https://guffhead.carlosfandango.net';
const MANIC_URL = 'https://manic.carlosfandango.net';
// A new game carries a prominent NEW flash on every send dated on or before its
// date here (a month from launch: Wordminer and Guffitaire were Carl's call on
// 25 Sept 2026, which is also when Hexadec and W&G Daily lost theirs). It
// lapses on its own; nothing to switch off. Change a date to extend it; add a
// key (and isNew on its familyGames entry) for the next new game.
// Helmet joined on 16 Oct 2026 and took the flash off Wordminer and Guffitaire.
// Word Raver (was Guff3000) joined on 5 Nov 2026, at the top of every list, and took the flash off Helmet.
// Guff Tumble joined on 11 Nov 2026, at the top of every list, and took the flash off Word Raver.
// Whenly Football and Guffhead (14 Nov 2026) carry it too; they're one-off guests, not in the rotation.
// 15 Nov 2026: NEW came off Guff Tumble when Whenly Football joined the daily games.
// 27 Nov 2026: Manic Guffer joined the daily games and took the flash off Whenly Football (Guffhead keeps its own).
const NEW_UNTIL = { manic: '2026-12-21', guffhead: '2026-12-14' };

// ── One-off editions, keyed by the send date (the Friday) ──
// A week listed here changes the email's shape for that send only; every other
// week builds exactly as before. Keys a week can set:
//   subject  - replaces the usual quiz-question subject line
//   feature  - a big promo block above the quiz card ('wordsandguff' is the one there is)
//   games    - the family cards to show, by key, in this order (the rest are left out)
//   allGames - a "See all the Guff games" link under the cards
// 2 Oct 2026 was Carl's call on 30 Sept: major on Words and Guff ("the best Guff
// game yet": try it against GuffBot, then start a mini league with friends),
// then only the quiz, Guffitaire and Wordminer, then a link to all the games.
// House rule for anything Words and Guff: never name the older board games it
// might be compared with, anywhere in the copy.
const EDITIONS = {
  '2026-10-02': {
    subject: 'The best Guff game yet. Can you beat GuffBot?',
    feature: 'wordsandguff',
    games: ['guffitaire', 'wordminer'],
    allGames: true,
  },
  // Helmet's launch week (Carl, 16 Oct 2026): NEW in the subject, Helmet as the feature.
  '2026-10-23': {
    subject: 'NEW: Helmet. Can you clear the building site?',
    feature: 'helmet',
  },
  // Word Raver's launch week (Carl, 5 Nov 2026: "feature it next week"): NEW in the subject,
  // Word Raver leads instead of Pub Quiz Daily (which would have led this week), quiz card second.
  // 11 Nov 2026 (Carl): Guff Tumble joined the daily games and takes the lead this week instead,
  // with NEW in the subject. Word Raver (which had this slot) gets the card beside the quiz.
  '2026-11-13': {
    subject: 'NEW: Guff Tumble. Nine letters, 33 seconds',
    lead: 'gufftumble',
    cards: ['wordraver'],
  },
  // 14 Nov 2026 (Carl): Whenly Football is the headline (the lead block, NEW in the subject), Guffhead is the
  // featured card beside Pub Quiz Daily. Both are one-off guests (friday-lineup.js ONE_OFF), not the rotation.
  // House rule for Guffhead in email: say "the card game with the rude name", never the rude name itself.
  '2026-11-20': {
    subject: 'NEW: Whenly Football. Daily guess the year',
    lead: 'whenlyfootball',
    cards: ['guffhead'],
  },
  // 27 Nov 2026 (Carl): Manic Guffer joined the daily games ("highlight it in next week's email"). It leads
  // with NEW in the subject, in what would have been a Pub Quiz Daily lead week, so the quiz is the first
  // card and Helmet (which had this week's card) keeps the other. Words and Guff Daily leaves the rotation.
  '2026-12-04': {
    subject: 'NEW: Manic Guffer. A new cavern every day',
    lead: 'manic',
    cards: ['helmet'],
  },
};

// ── The Friday shape from 23 Oct 2026 (Carl's call on 16 Oct) ──
// The old email ran to ten game cards and read the same every week. From this
// send on it is three modules and nothing else:
//   1. A featured game, a different one each week (FEATURE_ORDER, below)
//   2. Pub Quiz Daily, the quiz this email belongs to
//   3. "See all the Guff games", with a picture of the hub
// Sends dated before NEW_SHAPE_FROM still build the old way, untouched.
// A launch week names its game with `feature` in EDITIONS (as Helmet's does);
// every other week takes the next game from the rotation.
const NEW_SHAPE_FROM = '2026-10-23';
const HUB_URL = 'https://hub.carlosfandango.net/';
const HUB_IMG = `${BASE}/email/guff-hub.jpg`;          // 600x1055, corners baked on #0b1430
const ICON_URL = key => `${BASE}/email/icons/${key}.png`; // 128x128, copied from guff/public/icons
// The rotation. Pub Quiz Daily is always second so it is never the feature, and
// Guffinoes is left out (Carl: "not much fun", don't promote it). Each run through
// the list is shuffled afresh, seeded on its cycle number, so a rebuild picks the
// same game as the preview, every game gets its turn before any comes round
// again, and the order isn't the same every time.
const FEATURE_ORDER = ['guffitaire', 'wagdaily', 'hexadec', 'wordminer', 'whenly', 'helmet', 'groupie', 'spellbound', 'whatword'];
const ROTATION_FROM = '2026-10-30';   // the first Friday the rotation chooses

function featureFor(fridayISO) {
  if (fridayISO >= PLAN_FROM) return planFor(fridayISO, editionLead, editionCards).lead.key; // 'pqd' or a game
  const ed = editionFor(fridayISO);
  if (ed && ed.feature && FEATURES[ed.feature]) return ed.feature;
  const len = FEATURE_ORDER.length;
  const n = Math.round((Date.parse(`${fridayISO}T12:00:00Z`) - Date.parse(`${ROTATION_FROM}T12:00:00Z`)) / (7 * 86400000));
  const cycle = Math.floor(n / len);
  const pos = ((n % len) + len) % len;
  return featureDeck(cycle)[pos];
}
// One run through the rotation. The last three games of the previous run are
// moved into the middle of this one (slots 4 to 6), so where two runs meet no
// game comes back within four weeks.
const featureDecks = {};
function featureDeck(c) {
  if (featureDecks[c]) return featureDecks[c];
  let d = seededShuffle(FEATURE_ORDER, `feature-${c}`);
  // Helmet has just had its launch week, so it goes to the back of the first run.
  if (c === 0) { d.splice(d.indexOf('helmet'), 1); d.push('helmet'); }
  if (c > 0) {
    const tail = featureDeck(c - 1).slice(-3);
    const rest = d.filter(k => !tail.includes(k));
    d = [...rest.slice(0, 3), ...d.filter(k => tail.includes(k)), ...rest.slice(3)];
  }
  return (featureDecks[c] = d);
}
const editionFor = fridayISO => EDITIONS[fridayISO] || null;
// An edition can force the lead block with `lead: 'pqd'` or `lead: '<game>'`
// (or the older `feature: '<game>'`).
const editionLead = fridayISO => { const ed = editionFor(fridayISO); return ed ? (ed.lead || ed.feature || null) : null; };
const editionCards = fridayISO => { const ed = editionFor(fridayISO); return ed && ed.cards ? ed.cards : null; };
const ALL_GAMES_URL = 'https://carlosfandango.net/games/';
const WWG_URL = 'https://carlosfandango.net/wwg/';
const WWG_BOARD_IMG = `${BASE}/email/wordsandguff-board.jpg`;

// The subject line: the edition's if it has one, else one of the week's questions.
function subjectFor(fridayISO, subjectQ) {
  const ed = editionFor(fridayISO);
  if (ed && ed.subject) return ed.subject;
  return subjectQ ? subjectQ.question : "This week's Pub Quiz Daily Best-of 🍺";
}

// ── Whenly promo (best-effort; never blocks the main email) ──
const WHENLY_URL = 'https://whenly.carlosfandango.net';
// The same published Google Sheet CSV the Whenly site reads live. Overridable
// via env in case the publish URL ever changes.
const WHENLY_CSV_URL = process.env.WHENLY_CSV_URL ||
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vRKuWEwG1PTSq_Dw__0dwml7T-1tyo7803kRMp_-SMlyxflp1x4MjUZw9HNUKfUysfwoPtOAjLrIwHn/pub?output=csv';

exports.handler = async function() {
  if (require('../lib/host').retired()) return { statusCode: 410, body: 'Moved to Cloudflare' };
  // ── DST-proof gate: only the ~18:xx UK firing proceeds ──
  if (londonHour() !== 18) {
    console.log(`weekly-preview: not the 18:00 UK hour (London hour ${londonHour()}) — skipping`);
    return { statusCode: 200, body: 'Not the scheduled UK hour' };
  }

  const RESEND_API_KEY = process.env.RESEND_API_KEY;
  const SHEET_ID       = process.env.GOOGLE_SHEET_ID;
  const SITE_ID        = process.env.NETLIFY_SITE_ID;
  const TOKEN          = process.env.NETLIFY_API_TOKEN;
  const REPORT_EMAIL   = process.env.DAILY_REPORT_EMAIL;
  const CANCEL_TOKEN   = process.env.WEEKLY_CANCEL_TOKEN;

  if (!RESEND_API_KEY || !SHEET_ID || !SITE_ID || !TOKEN || !REPORT_EMAIL || !CANCEL_TOKEN) {
    console.error('weekly-preview: missing required env vars');
    return { statusCode: 500, body: 'Missing env vars' };
  }
  const authHeader = { 'Authorization': `Bearer ${TOKEN}` };

  // Friday = tomorrow (in UK time). Window = the 7 days before Friday.
  const fridayISO = addDaysISO(londonDateISO(), 1);

  try {
    const questions = await fetchWeeklyQuestions({ SHEET_ID, fridayISO, SITE_ID, TOKEN });
    if (questions.length === 0) {
      console.log('weekly-preview: no W questions for this week — nothing to build.');
      // Tell the admin so a blank Friday isn't a surprise.
      await sendEmail(RESEND_API_KEY, REPORT_EMAIL,
        '[Pub Quiz Daily] No weekly questions this week',
        'Heads up: no questions are flagged "W" for the week ending Thursday, so no Friday Best-of will be built or sent. Flag some in the sheet if that\'s not intended.',
        null);
      return { statusCode: 200, body: 'No weekly questions' };
    }

    const avgPct = weeklyAvgPct(questions);
    const statText = avgPct !== null ? `Players are averaging <strong>${avgPct}%</strong> on these. How would you do?` : null;

    const subjectQ = pickSubjectQuestion(questions, fridayISO);
    const hero = (subjectQ && subjectQ.image) || (questions.find(q => q.image) || {}).image || null;

    // No AI from 23 Oct 2026: the copy is a hand-written rotation (friday-copy.js).
    const week = buildWeekParts(fridayISO, questions, subjectQ);
    const copy = week.copy;
    const aiIntroNote = week.introNote;

    // From 23 Oct 2026 only the featured game is fetched (no AI teasers); the
    // per-game promos below are for sends in the old shape.
    const newShape = fridayISO >= NEW_SHAPE_FROM;
    const featurePromo = newShape ? await buildFeaturePromo(fridayISO) : null;
    const cheeredPromo = newShape ? await buildCheeredPromo(fridayISO).catch(err => {
      console.error('Most-cheered line failed, omitting it:', err);
      return null;
    }) : null;
    const legacy = (fn) => newShape ? Promise.resolve(null) : fn();

    // Whenly cross-promo — teases the SEND day's live Whenly questions. Fully
    // best-effort: on any error we get null and the block is simply omitted.
    const whenlyPromo = await legacy(() => buildWhenlyPromo(fridayISO)).catch(err => {
      console.error('Whenly promo failed, omitting block:', err);
      return null;
    });
    const aiWhenlyNote = newShape ? `${week.lineupNote}; ${featurePromo.note}; ${cheeredPromo ? cheeredPromo.note : 'no most-cheered line this week'}` : whenlyPromo ? whenlyPromo.note : 'no Whenly promo this week';

    // What Word cross-promo — teases the SEND day's three words. Same
    // best-effort contract as Whenly: any failure just omits the block.
    const whatwordPromo = await legacy(() => buildWhatWordPromo(fridayISO)).catch(err => {
      console.error('What Word promo failed, omitting block:', err);
      return null;
    });
    const aiWhatWordNote = newShape ? '' : whatwordPromo ? whatwordPromo.note : 'no What Word promo this week';

    // Groupie cross-promo — teases the SEND day's sixteen-word grid. Same
    // best-effort contract as the others: any failure just omits the block.
    const groupiePromo = await legacy(() => buildGroupiePromo(fridayISO)).catch(err => {
      console.error('Groupie promo failed, omitting block:', err);
      return null;
    });
    const aiGroupieNote = newShape ? '' : groupiePromo ? groupiePromo.note : 'no Groupie promo this week';

    // Spellbound + Guffinoes — template copy by design (see consts above). W&G Daily
    // is template copy plus the send day's rack, best-effort.
    const wagdailyPromo = await legacy(() => buildWagDailyPromo(fridayISO)).catch(err => {
      console.error('W&G Daily promo failed, omitting peek:', err);
      return buildWagDailyPromo.plain();
    });
    const spellboundPromo = buildSpellboundPromo();
    const guffinoesPromo = buildGuffinoesPromo();
    const hexadecPromo = await legacy(() => buildHexadecPromo(fridayISO)).catch(err => {
      console.error('Hexadec promo failed, omitting block:', err);
      return null;
    });

    // Clean email that Friday will send (unsubscribe placeholder swapped at send time).
    const cleanHtml = buildTeaserHtml({
      kicker: copy.kicker, headline: copy.headline, intro: copy.intro,
      hero, statText, fridayISO, whenlyPromo, whatwordPromo, groupiePromo,
      wagdailyPromo, spellboundPromo, guffinoesPromo, hexadecPromo, featurePromo, cheeredPromo,
      plan: week.plan, taster: copy.taster, tasterLabel: copy.tasterLabel, pqdOpener: week.pqdOpener,
    });
    const subject = subjectFor(fridayISO, subjectQ);

    // Store what will be sent, so Friday sends exactly this.
    await putBlob(SITE_ID, TOKEN, `weekly-built-${fridayISO}`, { subject, html: cleanHtml, builtAt: new Date().toISOString() });
    // Fresh week starts uncancelled (clear any stale flag).
    await deleteBlob(SITE_ID, TOKEN, `weekly-cancel-${fridayISO}`);

    // Preview = the real email, wrapped with a cancel banner.
    const cancelUrl = `${BASE}/.netlify/functions/weekly-cancel?token=${encodeURIComponent(CANCEL_TOKEN)}&week=${fridayISO}`;
    const previewHtml = buildPreviewWrapper(cleanHtml.replace('%%UNSUB%%', '#'), { subject, fridayISO, cancelUrl, aiIntroNote, aiWhenlyNote, aiWhatWordNote, aiGroupieNote });

    await sendEmail(RESEND_API_KEY, REPORT_EMAIL,
      `[Preview] ${subject}  (sends 06:30 tomorrow)`,
      `Preview of tomorrow's Weekly Best-of (sends 06:30 UK).\nSubject: ${subject}\nTo cancel this week's send, open: ${cancelUrl}`,
      previewHtml);

    console.log(`weekly-preview: built + previewed for ${fridayISO} (${questions.length} questions)`);
    return { statusCode: 200, body: 'Preview sent' };

  } catch (e) {
    console.error('weekly-preview error:', e);
    return { statusCode: 500, body: 'Internal error' };
  }
};

// ── Content ──────────────────────────────────────────────────────────────────

async function fetchWeeklyQuestions({ SHEET_ID, fridayISO, SITE_ID, TOKEN }) {
  const validDates = new Set();
  for (let i = 1; i <= 7; i++) validDates.add(addDaysISO(fridayISO, -i)); // last Fri..Thu

  const rows = (await fetchSheetRows(SHEET_ID, 'multi')).slice(1);
  const autoPicks = await loadPickSet();

  // per-day index (position within that date, in sheet order) = the N in the stats key
  const perDay = {};
  const out = [];
  const candidates = []; // every complete row in the window, W or not — the auto-select pool
  rows.forEach((row) => {
    const isoDate = parseFlexDate((row[0] || '').trim());
    if (!isoDate) return;
    const idx = (perDay[isoDate] = (perDay[isoDate] ?? -1) + 1);
    if (!validDates.has(isoDate)) return;
    const [, question, a, b, c, d, correct, explainer, , image] = row;
    if (!question || !a || !b || !c || !d || !correct) return;
    candidates.push({ date: isoDate, index: idx, question: question.trim(), image: image ? image.trim() : null });
    if ((row[8] || '').trim().toUpperCase() === 'W' || autoPicks.has(pickKey(isoDate, question))) {
      out.push({ date: isoDate, index: idx, question: question.trim(), image: image ? image.trim() : null });
    }
  });

  // Nobody flagged any "W" questions this week (Carl no longer does this by
  // hand) — automatically pick WEEKLY_AUTO_SELECT_COUNT at random from the
  // week's complete questions and write "W" back into the sheet for them, so
  // the archive/weekly.html game and this email agree on the same picks, and
  // next week's auto-select (or a human flagging early) is unaffected.
  if (out.length === 0 && candidates.length > 0) {
    const pool = candidates.slice();
    shuffleInPlace(pool);
    const picks = pool.slice(0, WEEKLY_AUTO_SELECT_COUNT);
    try {
      await addPicks(picks);
    } catch (e) {
      // Surface this loudly instead of swallowing it: both callers
      // (weekly-preview's handler and weekly-rebuild) already catch and
      // report errors, so a silent "nothing to build" here would hide a
      // real auth/permission problem writing to the sheet.
      throw new Error(`auto-select found ${picks.length} candidate question(s) but failed to save the picks: ${e.message || e}`);
    }
    console.log(`weekly-preview: auto-selected ${picks.length} question(s) for the week ending ${addDaysISO(fridayISO, -1)} (${picks.map(p => p.date).join(', ')})`);
    out.push(...picks);
  } else if (out.length === 0) {
    console.log(`weekly-preview: no candidate questions at all in the window for ${fridayISO} — nothing to auto-select from`);
  }

  out.sort((x, y) => x.date.localeCompare(y.date));

  // attach stats
  const authHeader = { 'Authorization': `Bearer ${TOKEN}` };
  await Promise.all(out.map(async q => {
    try {
      const r = await fetch(`https://api.netlify.com/api/v1/blobs/${SITE_ID}/quiz-stats/${q.date}-${q.index}`, { headers: authHeader });
      if (!r.ok) return;
      const d = await r.json();
      q.total = d.total || 0; q.correctCount = d.correctCount || 0;
    } catch { /* ignore */ }
  }));
  return out;
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// The auto-select used to write its picks back into the sheet, which needed
// Editor access via a Google Cloud service account. That was the site's last
// Google Cloud dependency, so it now records them in a Netlify blob instead -
// see netlify/lib/weekly-picks.js. Hand-typed "W" flags in the sheet still
// work exactly as before.

function weeklyAvgPct(questions) {
  let c = 0, t = 0;
  for (const q of questions) if ((q.total || 0) >= MIN_SAMPLE) { c += q.correctCount; t += q.total; }
  return t >= MIN_SAMPLE ? Math.round((c / t) * 100) : null;
}

function pickSubjectQuestion(questions, fridayISO) {
  const short = questions.filter(q => q.question.length <= 62);
  const pool = short.length ? short : questions;
  const week = weekOfYear(fridayISO);
  return pool[week % pool.length];
}

// Teaser copy used to be written by Gemini. That meant a Google API key, and
// the point of the 2026-08-18 pass was to get Google Cloud out of the live site
// entirely, so this calls Claude now. The shape is deliberately unchanged: try
// the preferred models, then discover what the key can actually use.

async function listAnthropicModels(key) {
  try {
    const res = await fetch('https://api.anthropic.com/v1/models?limit=100', {
      headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data || []).map(m => m.id).filter(Boolean);
  } catch { return []; }
}

// Cheap and fast beats clever for a 45-word teaser: Haiku first, then Sonnet.
// /v1/models comes back newest first, so list position is a decent tiebreak.
function rankModels(ids) {
  const score = (id, i) => {
    let s = -i;
    if (/haiku/.test(id)) s += 1000;
    else if (/sonnet/.test(id)) s += 500;
    if (/opus/.test(id)) s -= 200;
    return s;
  };
  return ids.map((id, i) => ({ id, s: score(id, i) })).sort((a, b) => b.s - a.s).map(m => m.id);
}

// Try one model. Returns { ok, text } or { ok:false, err }.
async function tryModel(model, prompt, generationConfig, key) {
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': key,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        max_tokens: Math.max(generationConfig.maxOutputTokens || 0, 1024),
        temperature: generationConfig.temperature != null ? generationConfig.temperature : 1,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
  } catch (e) { return { ok: false, err: e.message }; }

  if (!res.ok) {
    return { ok: false, err: `${res.status} ${(await res.text()).replace(/\s+/g, ' ').slice(0, 90)}` };
  }
  const data = await res.json();
  const text = ((data.content || []).filter(b => b.type === 'text').map(b => b.text).join('') || '').trim();
  if (!text) return { ok: false, err: `empty (stop_reason ${data.stop_reason || '?'})` };
  return { ok: true, text };
}

// Calls Claude for `prompt`. Returns { text, model }. On total failure, throws
// with every attempt AND the models the key can use, so the admin preview names
// exactly what to switch to.
let _workingModel = null; // remembered across calls so the 2nd call skips discovery

async function callLLM(prompt, generationConfig) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
  const tried = new Set();
  const attempts = [];
  for (const model of [_workingModel, ...ANTHROPIC_MODELS]) {
    if (!model || tried.has(model)) continue;
    tried.add(model);
    const r = await tryModel(model, prompt, generationConfig, key);
    if (r.ok) { _workingModel = model; return { text: r.text, model }; }
    attempts.push(`${model} -> ${r.err}`);
  }
  const avail = await listAnthropicModels(key);
  for (const model of rankModels(avail.filter(n => !tried.has(n))).slice(0, 6)) {
    tried.add(model);
    const r = await tryModel(model, prompt, generationConfig, key);
    if (r.ok) { _workingModel = model; return { text: r.text, model }; }
    attempts.push(`${model} -> ${r.err}`);
  }
  const availNote = avail.length ? ` | key can use: ${avail.slice(0, 14).join(', ')}` : ' | model list returned nothing';
  throw new Error(attempts.join(' ; ') + availNote);
}

async function generateCopy(questions) {
  const list = questions.map((q, i) => `${i + 1}. ${q.question}`).join('\n');
  const prompt =
`You write short, witty teaser emails for "Pub Quiz Daily", a fun British daily pub quiz. Below are this week's Best-of questions. Write lean, punchy copy that entices readers to click through and play, WITHOUT revealing any answers. Never use em dashes ("—"); use short sentences, commas or full stops instead.

Return ONLY minified JSON (no markdown) with keys:
"kicker": <=6 words, may include one tasteful emoji;
"headline": <=8 words, punchy;
"intro": 1-2 sentences, <=45 words, name-drop 2-3 of the most intriguing topics.

Questions:
${list}`;

  const { text: raw, model } = await callLLM(prompt, { temperature: 0.9, maxOutputTokens: 800 });
  let text = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
  const parsed = JSON.parse(text);
  if (!parsed.kicker || !parsed.headline || !parsed.intro) throw new Error('AI copy missing fields');
  return {
    kicker: noEmDash(String(parsed.kicker)).slice(0, 40),
    headline: noEmDash(String(parsed.headline)).slice(0, 80),
    intro: noEmDash(String(parsed.intro)).slice(0, 300),
    _model: model,
  };
}

function fallbackCopy(questions) {
  return {
    kicker: 'The Friday Best-of 🍺',
    headline: "This week's finest",
    intro: `${questions.length} of the week's best questions, about ninety seconds of fun. See how many you'd have got.`,
  };
}

// ── Whenly cross-promo ───────────────────────────────────────────────────────

// Returns { teaser } for the send day's Whenly questions, or null if there's
// nothing to show / anything goes wrong. `teaser` is one short sentence that
// name-drops 2-3 of the day's topics and never reveals a year.
async function buildWhenlyPromo(fridayISO) {
  const questions = await fetchWhenlyQuestions(fridayISO);
  if (!questions.length) {
    console.log('weekly-preview: no Whenly questions for', fridayISO, '— omitting promo.');
    return null;
  }
  const peek = peekWhenly(questions);
  try {
    const { text, model } = await generateWhenlyTeaser(questions);
    return { teaser: text, peek, note: `Whenly teaser generated by ${model}` };
  } catch (err) {
    console.error('Whenly AI teaser failed, using fallback:', err.message);
    return { teaser: fallbackWhenlyTeaser(questions), peek, note: `Whenly teaser FELL BACK to template: ${err.message}` };
  }
}

// Reads the same published CSV the Whenly site reads live, and returns the rows
// dated for the given day (the day the reader will actually play). Shape:
// { category, question }.
async function fetchWhenlyQuestions(dayISO) {
  const res = await fetch(WHENLY_CSV_URL);
  if (!res.ok) throw new Error(`Whenly CSV ${res.status}`);
  const rows = parseCsv(await res.text());
  return rows
    .filter(r => (r.date || '').trim() === dayISO && (r.question || '').trim())
    .map(r => ({ category: (r.category || '').trim(), question: r.question.trim() }));
}

// Minimal CSV parser matching the one on the Whenly site (quoted fields, no
// embedded newlines). Handles \r\n line endings from Google's published CSV.
function parseCsv(text) {
  const lines = text.replace(/\r\n/g, '\n').trim().split('\n');
  if (lines.length < 2) return [];
  const splitLine = line => {
    const vals = []; let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQ = !inQ;
      else if (c === ',' && !inQ) { vals.push(cur); cur = ''; }
      else cur += c;
    }
    vals.push(cur);
    return vals;
  };
  const headers = splitLine(lines[0]).map(h => h.trim().replace(/^"|"$/g, '').toLowerCase());
  return lines.slice(1).map(line => {
    const vals = splitLine(line);
    const obj = {};
    headers.forEach((h, i) => obj[h] = (vals[i] || '').trim().replace(/^"|"$/g, ''));
    return obj;
  });
}

async function generateWhenlyTeaser(questions) {
  const list = questions.map((q, i) => `${i + 1}. ${q.question}`).join('\n');
  const prompt =
`"Whenly" is a fast, addictive British daily "guess the year" game: you're shown a historical event and you pin the year. Below are TODAY's Whenly questions. Write punchy promo copy that SELLS the game and makes people want to play right now.

Aim for 2 short, punchy sentences (<=35 words total). Name-drop 2-3 of today's most intriguing events, then throw down a challenge (e.g. "How sharp is your timeline?", "Think you can place them?").

STRICT RULES:
- NEVER state or hint at any year, decade or date. The whole game is guessing the year.
- Never use em dashes ("—"). Use full stops and commas.
- Refer to the events themselves (e.g. "the Falklands task force", "the ZX Spectrum", "Charles and Diana's wedding").
- Lean and forward, not passive. No preamble, no quotes, no markdown. Return ONLY the copy itself.

Today's questions:
${list}`;

  const { text: raw, model } = await callLLM(prompt, { temperature: 0.9, maxOutputTokens: 400 });
  let text = noEmDash(raw.replace(/```/g, '').replace(/^["']|["']$/g, '').trim());
  if (!text) throw new Error('empty Whenly teaser');
  // Reject implausibly short/truncated output (e.g. "From the") so we use the
  // clean template instead of rendering a fragment.
  if (text.length < 25) throw new Error(`Whenly teaser too short: ${JSON.stringify(text)}`);
  // Belt-and-braces: if the model leaks a 3-4 digit year anywhere, fall back to
  // the year-free template rather than spoil the game.
  if (/\b\d{3,4}\b/.test(text)) throw new Error('Whenly teaser leaked a year');
  return { text: text.slice(0, 240), model };
}

// Year-free fallback, used only if the AI teaser is unavailable. Deliberately
// generic: naming the events well is exactly what the AI does, and a clumsy
// half-parsed sentence would be worse than a clean one. Never leaks a year.
function fallbackWhenlyTeaser(questions) {
  const n = questions.length;
  const word = num => ({ 1: 'One', 2: 'Two', 3: 'Three' }[num] || String(num));
  const events = `${word(n)} event${n === 1 ? '' : 's'} today.`;
  const years = `${word(n)} year${n === 1 ? '' : 's'} to pin down.`;
  return `${events} ${years} Think you can place them?`;
}

// ── What Word cross-promo ────────────────────────────────────────────────────

// Returns { teaser, note } for the send day's What Word edition, or null.
// `teaser` is 1-2 short sentences that name-drop 2-3 of the day's words and
// never reveal what any of them mean — naming the words is the hook, defining
// them is the spoiler.
async function buildWhatWordPromo(fridayISO) {
  const questions = await fetchWhatWordQuestions(fridayISO);
  if (!questions.length) {
    console.log('weekly-preview: no What Word puzzle for', fridayISO, '— omitting promo.');
    return null;
  }
  const peek = peekWhatWord(questions);
  try {
    const { text, model } = await generateWhatWordTeaser(questions);
    return { teaser: text, peek, note: `What Word teaser generated by ${model}` };
  } catch (err) {
    console.error('What Word AI teaser failed, using fallback:', err.message);
    return { teaser: fallbackWhatWordTeaser(questions), peek, note: `What Word teaser FELL BACK to template: ${err.message}` };
  }
}

// Reads the send day's puzzle from the What Word API. The admin token allows
// fetching tomorrow's (future) puzzle; without it this still works when the
// build day and send day are the same.
async function fetchWhatWordQuestions(dayISO) {
  const headers = WHATWORD_ADMIN_TOKEN ? { 'Authorization': `Bearer ${WHATWORD_ADMIN_TOKEN}` } : {};
  const res = await fetch(`${WHATWORD_URL}/api/puzzle?date=${dayISO}`, { headers });
  if (!res.ok) throw new Error(`What Word API ${res.status}`);
  const data = await res.json();
  return (data.questions || []).map(q => ({
    word: (q.word || '').trim(),
    type: (q.type || '').trim(),
    level: (q.level || '').trim(),
    prompt: (q.prompt || '').trim(),
    options: Array.isArray(q.options) ? q.options.map(o => String(o)) : [],
    answer: q.answer,
    correct: (q.options && q.options[q.answer]) ? String(q.options[q.answer]) : '',
  })).filter(q => q.word);
}

async function generateWhatWordTeaser(questions) {
  const list = questions.map((q, i) => `${i + 1}. ${q.word} (${q.type} question)`).join('\n');
  const prompt =
`"What Word" is a daily game for people who love unusual words: three obscure but real English words a day, multiple choice, and every answer teaches you something. Below are the words in the day's edition. Write punchy promo copy that makes word-lovers want to play right now.

Aim for 2 short sentences (<=35 words total). Name-drop two or three of the day's words themselves, then throw down a challenge (e.g. "Know all three?", "How deep does your dictionary go?").

STRICT RULES:
- NEVER reveal or hint at what any word means, where it comes from, or which answer is right. Naming the words is the hook. Defining them is a spoiler.
- Never use em dashes ("—"). Use full stops and commas.
- No preamble, no quotes, no markdown. Return ONLY the copy itself.

The day's words:
${list}`;

  const { text: raw, model } = await callLLM(prompt, { temperature: 0.9, maxOutputTokens: 400 });
  let text = noEmDash(raw.replace(/```/g, '').replace(/^["']|["']$/g, '').trim());
  if (!text) throw new Error('empty What Word teaser');
  if (text.length < 25) throw new Error(`What Word teaser too short: ${JSON.stringify(text)}`);
  // Belt-and-braces: if the copy contains any correct answer, it's a spoiler —
  // use the clean template instead.
  const lower = text.toLowerCase();
  for (const q of questions) {
    if (q.correct && q.correct.length >= 8 && lower.includes(q.correct.toLowerCase())) {
      throw new Error(`What Word teaser leaked an answer (${q.word})`);
    }
  }
  return { text: text.slice(0, 240), model };
}

// Answer-free fallback: the words themselves are safe to name and are the
// whole appeal, so the template can use them directly.
function fallbackWhatWordTeaser(questions) {
  const words = questions.map(q => q.word).slice(0, 3);
  const listed = words.length > 1
    ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
    : words[0];
  return `Today's three: ${listed}. Four choices each, and every answer teaches you something. How many do you actually know?`;
}

// ── Groupie cross-promo ──────────────────────────────────────────────────────

// Returns { teaser, note } for the send day's Groupie grid, or null.
// `teaser` is 1-2 short sentences that name a few of the grid's words WITHOUT
// revealing any group, category name, or which words belong together — the
// sorting is the whole game, so any hint of a grouping is a spoiler.
async function buildGroupiePromo(fridayISO) {
  const groups = await fetchGroupieGrid(fridayISO);
  if (!groups.length) {
    console.log('weekly-preview: no Groupie grid for', fridayISO, '— omitting promo.');
    return null;
  }
  const peek = peekGroupieGrid(groups, fridayISO);
  try {
    const { text, model } = await generateGroupieTeaser(groups);
    return { teaser: text, peek, note: `Groupie teaser generated by ${model}` };
  } catch (err) {
    console.error('Groupie AI teaser failed, using fallback:', err.message);
    return { teaser: fallbackGroupieTeaser(groups), peek, note: `Groupie teaser FELL BACK to template: ${err.message}` };
  }
}

// Reads the send day's grid from the Groupie API. The admin token allows
// fetching tomorrow's (future) grid; without it this still works when the
// build day and send day are the same.
async function fetchGroupieGrid(dayISO) {
  const headers = GROUPIE_ADMIN_TOKEN ? { 'Authorization': `Bearer ${GROUPIE_ADMIN_TOKEN}` } : {};
  const res = await fetch(`${GROUPIE_URL}/api/puzzle?date=${dayISO}`, { headers });
  if (!res.ok) throw new Error(`Groupie API ${res.status}`);
  const data = await res.json();
  return (data.groups || []).map(g => ({
    name: (g.name || '').trim(),
    words: (g.words || []).map(w => String(w).trim()).filter(Boolean),
  })).filter(g => g.name && g.words.length === 4);
}

async function generateGroupieTeaser(groups) {
  // The model sees the full solution so it can pick intriguing words from
  // DIFFERENT groups — but the rules forbid it from betraying any of it.
  const list = groups.map((g, i) => `Group ${i + 1} (SECRET name: "${g.name}"): ${g.words.join(', ')}`).join('\n');
  const prompt =
`"Groupie" is a daily British puzzle, sixteen words on a grid that the player must sort into four hidden groups of four, with red herrings everywhere. Below is the day's grid WITH ITS SECRET SOLUTION. Write punchy promo copy that makes people want to play right now.

Aim for 2 short sentences (<=35 words total). Name 3 or 4 of the grid's most intriguing words, each chosen from a DIFFERENT group, then throw down a challenge (e.g. "Can you see how they connect?", "Four lives. Good luck.").

STRICT RULES:
- NEVER state or hint at any group's name, theme or category. The sorting is the whole game.
- NEVER suggest that any two words you mention are connected, similar, or belong together. List them as strangers.
- Never name more than one word from the same group.
- Write the grid words in CAPITALS, exactly as given.
- Never use em dashes ("—"). Use full stops and commas.
- No preamble, no quotes, no markdown. Return ONLY the copy itself.

The day's grid (all of this is secret except the sixteen words themselves):
${list}`;

  const { text: raw, model } = await callLLM(prompt, { temperature: 0.9, maxOutputTokens: 400 });
  let text = noEmDash(raw.replace(/```/g, '').replace(/^["']|["']$/g, '').trim());
  if (!text) throw new Error('empty Groupie teaser');
  if (text.length < 25) throw new Error(`Groupie teaser too short: ${JSON.stringify(text)}`);
  const lower = text.toLowerCase();
  // Belt-and-braces 1: leaking a group name (or a decent chunk of one) is the
  // cardinal spoiler — fall back to the clean template instead.
  for (const g of groups) {
    const name = g.name.toLowerCase().replace(/_+/g, ' ').trim();
    if (name.length >= 4 && lower.includes(name)) {
      throw new Error(`Groupie teaser leaked a group name ("${g.name}")`);
    }
  }
  // Belt-and-braces 2: naming 2+ words from the same group invites the reader
  // to connect them — exactly what the copy must not do.
  for (const g of groups) {
    const named = g.words.filter(w => new RegExp(`\\b${escapeRegExp(w.toLowerCase())}\\b`).test(lower));
    if (named.length >= 2) {
      throw new Error(`Groupie teaser named ${named.length} words from one group (${named.join(', ')})`);
    }
  }
  return { text: text.slice(0, 240), model };
}

// Spoiler-free fallback: one word from each of three different groups, listed
// as strangers. Naming scattered words never betrays a grouping.
function fallbackGroupieTeaser(groups) {
  const picks = groups.slice(0, 3).map((g, i) => g.words[i % g.words.length]);
  const listed = `${picks.slice(0, -1).join(', ')} and ${picks[picks.length - 1]}`;
  return `Sixteen words, four hidden groups, and ${listed} are all on today's grid. Four lives to sort the lot. Where do they belong?`;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── Words and Guff Daily + Spellbound cross-promos ──────────────────────────
// Spellbound is template copy on purpose — nothing to fetch, nothing to leak,
// nothing to fail (see the consts at the top). W&G Daily adds a peek at the send
// day's rack, and falls back to the plain block if the board can't be read.

async function buildWagDailyPromo(fridayISO) {
  const plain = buildWagDailyPromo.plain();
  if (!WAGDAILY_ADMIN_TOKEN) return plain;
  const res = await fetch(`${WAGDAILY_URL}/api/puzzle?date=${fridayISO}`, {
    headers: { Authorization: `Bearer ${WAGDAILY_ADMIN_TOKEN}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return plain;
  const day = await res.json();
  const peek = peekWagDailyRack(day);
  return peek ? { ...plain, peek, note: 'W&G Daily teaser is template copy, peek is the real rack' } : plain;
}
buildWagDailyPromo.plain = () => ({
  teaser: 'A game already under way, a rack of eight tiles, and one play to find the best word on the board. Quicker earns a little extra, but there\'s no clock to watch.',
  note: 'W&G Daily teaser is template copy, no peek this week',
});

// The send day's eight tiles as cream Power Board tiles with their values: the puzzle
// itself, so it can't spoil anything. Table markup, no images.
function peekWagDailyRack(day) {
  try {
    const rack = String(day && day.rack || '');
    if (!/^[A-Z]{8}$/.test(rack)) return '';
    const v = (day && day.values) || {};
    const cell = ch => `<td width="12.5%" align="center" bgcolor="#fbf3dc" style="background-color:#fbf3dc;border:1px solid #c9b786;border-radius:6px;padding:9px 2px 7px;font-family:Georgia,'Times New Roman',serif;font-size:18px;color:#1f2d2c;">${escapeHtml(ch)}<sub style="font-family:Arial,Helvetica,sans-serif;font-size:9px;">${Number(v[ch]) || ''}</sub></td>`;
    return peekLabel("Today's rack") +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border-spacing:4px;margin:0 0 16px;table-layout:fixed;"><tr>${rack.split('').map(cell).join('')}</tr></table>`;
  } catch { return ''; }
}

function buildSpellboundPromo() {
  return {
    teaser: 'Letters tumble down, and a dozen words are hiding in today\'s drop. Spell ten of them before the pile buries you.',
    note: 'Spellbound teaser is template copy by design',
  };
}

// Hexadec. Template teaser, but a REAL peek: the day's sixteen tiles, which
// are the whole puzzle and give nothing away, because the four words are
// hidden among them by construction. Costs one 12KB fetch of a public static
// asset and no AI call. Fails to the plain block if the site is unreachable,
// which it is until the game is deployed.
async function buildHexadecPromo(fridayISO) {
  const teaser = 'Sixteen lettered tiles hide four four-letter words that use every tile exactly. The trouble is that far more words can be made than can be used, so three good ones can leave you holding nonsense.';
  let peek = '';
  try {
    const res = await fetch(`${HEXADEC_URL}/days.js`, { signal: AbortSignal.timeout(8000) });
    if (res.ok) peek = peekHexadecTiles(await res.text(), fridayISO);
  } catch (err) {
    console.error('Hexadec peek failed, block still renders:', err.message);
  }
  return { teaser, peek, note: peek ? 'Hexadec teaser is template copy, peek is the real tiles' : 'Hexadec teaser is template copy, no peek this week' };
}

// Wordminer and Guffitaire (25 Sept 2026): template copy by design, built
// inside buildTeaserHtml so weekly-rebuild.js picks them up with no change.
function buildWordminerPromo() {
  return {
    teaser: 'Minesweeper, but the squares hide words as well as mines. Numbers count the mines around them, letters belong to words on the day\'s theme, and a word square never holds a mine, so once you can guess a word the rest of it is safe. Fewer taps and a quicker finish score more.',
    note: 'Wordminer teaser is template copy by design',
  };
}

function buildGuffitairePromo() {
  return {
    teaser: 'Solitaire, but the cards are letters. Turn the pile, build six words in the columns, then bank your score or push your luck for a bigger one. Five lives, a par to beat, and one deal a day, the same for everyone.',
    note: 'Guffitaire teaser is template copy by design',
  };
}

function buildGuffinoesPromo() {
  return {
    teaser: 'Twelve lettered dominoes and one board. Lay two letters at a time so that everything they spell, across and down, is a word. Long words pay, and pay well.',
    note: 'Guffinoes teaser is template copy by design',
  };
}


// ── Puzzle peeks ─────────────────────────────────────────────────────────────
// A fragment of the ACTUAL puzzle for the send day, drawn in email-safe table
// HTML. No images, so nothing is blocked or broken by a client that strips
// them, and no extra AI call, so a peek costs nothing per send. The data is
// already fetched to write each teaser: this just shows it instead of
// describing it. Every peek returns '' rather than throwing, and the block
// renders exactly as before when it does.

// Deterministic shuffle so a rebuild produces the same grid as the preview.
function seededShuffle(arr, seed) {
  const a = [...arr];
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  const rnd = () => { h = (Math.imul(h, 1664525) + 1013904223) >>> 0; return h / 4294967296; };
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function peekLabel(text) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#8a857d;padding-bottom:8px;">${escapeHtml(text)}</div>`;
}

// Groupie: the sixteen words as a 4x4 grid, shuffled so the four hidden
// groups are never betrayed by their position. This is the whole game in one
// glance, and it is different every single week by construction.
function peekGroupieGrid(groups, seedISO) {
  try {
    const words = groups.flatMap(g => g.words);
    if (words.length !== 16) return '';
    const shuffled = seededShuffle(words, `groupie-${seedISO}`);

    const cell = w => `<td width="25%" align="center" bgcolor="#f2eee7" style="background-color:#f2eee7;border-radius:7px;padding:10px 2px;font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.02em;text-transform:uppercase;color:#3a3a3a;word-break:break-word;">${escapeHtml(w)}</td>`;

    const rows = [0, 4, 8, 12]
      .map(i => `<tr>${shuffled.slice(i, i + 4).map(cell).join('')}</tr>`)
      .join('');

    return peekLabel("Today's grid") +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border-spacing:4px;margin:0 0 16px;table-layout:fixed;">${rows}</table>`;
  } catch { return ''; }
}

// Hexadec: the day's sixteen tiles, two rows of eight, exactly as the player
// first sees them. Safe to show in full — the four words that use all sixteen
// are the thing you have to find, and seeing the letters is the puzzle, not
// the answer.
function peekHexadecTiles(daysJs, sendISO) {
  try {
    const from = daysJs.match(/DAYS_FROM = "(\d{4}-\d{2}-\d{2})"/);
    const tiles = daysJs.match(/TILES = "([a-z ]+)"/);
    if (!from || !tiles) return '';
    const list = tiles[1].split(' ');
    const i = Math.round((Date.parse(sendISO + 'T12:00:00Z') - Date.parse(from[1] + 'T12:00:00Z')) / 86400000);
    if (!(i >= 0 && i < list.length)) return '';
    const day = list[i];
    if (!/^[a-z]{16}$/.test(day)) return '';

    const cell = ch => `<td width="12.5%" align="center" bgcolor="#fbf5e9" style="background-color:#fbf5e9;border-radius:6px;padding:11px 2px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:#2b2118;">${escapeHtml(ch.toUpperCase())}</td>`;
    const rows = [0, 8].map(k => `<tr>${day.slice(k, k + 8).split('').map(cell).join('')}</tr>`).join('');

    return peekLabel("Today's sixteen") +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border-spacing:4px;margin:0 0 16px;table-layout:fixed;">${rows}</table>`;
  } catch { return ''; }
}

// What Word: the hardest of the day's three, shown as the real question with
// its four real options and no answer marked.
function peekWhatWord(questions) {
  try {
    const q = questions[questions.length - 1];
    if (!q || !Array.isArray(q.options) || q.options.length !== 4) return '';

    const letters = ['A', 'B', 'C', 'D'];
    const opts = q.options.map((o, i) => `
      <tr><td style="padding:0 0 5px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>
          <td width="22" valign="top" style="font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;color:#3d5588;padding-top:1px;">${letters[i]}</td>
          <td style="font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.45;color:#4a4a4a;">${escapeHtml(String(o))}</td>
        </tr></table>
      </td></tr>`).join('');

    const ask = q.prompt || `What does "${q.word}" mean?`;

    const label = q.level === "hard" ? "Today's hardest of the three" : "One of today's three";
    return peekLabel(label) + `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f7f5f1;border-radius:10px;margin:0 0 16px;"><tr><td style="padding:14px 16px;">
        <div style="font-family:Georgia,'Times New Roman',serif;font-size:15px;font-weight:700;color:#1a1a1a;padding-bottom:10px;">${escapeHtml(ask)}</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${opts}</table>
      </td></tr></table>`;
  } catch { return ''; }
}

// Whenly: the day's actual events with the year left blank, which is exactly
// what the player is looking at.
function peekWhenly(questions) {
  try {
    const picks = questions.slice(0, 3).filter(q => q && q.question);
    if (!picks.length) return '';

    const rows = picks.map(q => `
      <tr>
        <td valign="middle" style="font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.45;color:#4a4a4a;padding:0 10px 7px 0;">${escapeHtml(q.question)}</td>
        <td valign="middle" width="58" align="center" bgcolor="#f0e6d9" style="background-color:#f0e6d9;border-radius:6px;font-family:Georgia,'Times New Roman',serif;font-size:14px;font-weight:700;color:#c9772f;letter-spacing:0.12em;padding:5px 0;">????</td>
      </tr>`).join('');

    return peekLabel(picks.length === 1 ? "Today's event" : "Some of today's events") + `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">${rows}</table>`;
  } catch { return ''; }
}

// ── HTML ─────────────────────────────────────────────────────────────────────

// ── The featured game (from 23 Oct 2026) ──
// One block in the game's own colour. Short copy on purpose (Carl: promo modules
// carry just enough to get the click). A game with a peek shows the send day's
// real puzzle; Helmet shows a picture of a site instead; the rest show their icon.
// No AI calls: the old weekly AI teasers for Whenly, What Word and Groupie are not
// used in the new shape, so the only API spend left is the quiz intro.
const FEATURES = {
  guffitaire: { name: 'Guffitaire', line: 'Solitaire, but the cards are letters', bg: '#1d6b3f', url: GUFFITAIRE_URL, cta: "Play today's deal",
    pitch: 'Turn the pile, build six words in the columns, then bank your score or push your luck for a bigger one.' },
  wagdaily: { name: 'Words and Guff Daily', line: 'Can you find the best word?', bg: '#0e4f58', url: WAGDAILY_URL, cta: "Find today's best play",
    pitch: 'A game already under way, a rack of eight tiles, and one play to find the best word on the board.',
    peek: async d => (await buildWagDailyPromo(d)).peek },
  hexadec: { name: 'Hexadec', line: 'Four the win', bg: '#c8763a', url: HEXADEC_URL, cta: "Play today's sixteen",
    pitch: 'Sixteen tiles hide four words that use every one. Three good words can still leave you holding nonsense.',
    peek: async d => (await buildHexadecPromo(d)).peek },
  wordminer: { name: 'Wordminer', line: 'Minesweeper, with words', bg: '#008080', url: WORDMINER_URL, cta: "Clear today's board",
    pitch: 'The squares hide words as well as mines, and a word square never holds a mine. Guess the word and the rest of it is safe.' },
  whenly: { name: 'Whenly', line: 'The daily guess the year game', bg: '#c9772f', url: WHENLY_URL, cta: 'Give it a go',
    pitch: 'A few moments from history. All you have to do is say when.',
    peek: async d => peekWhenly(await fetchWhenlyQuestions(d)) },
  helmet: { name: 'Helmet', line: 'Clear the building site', bg: '#ffc21a', ink: '#1b1f27', sub: '#4a3d12', btnBg: '#1b1f27', btnInk: '#ffc21a',
    url: HELMET_URL, cta: "Clear today's site",
    pitch: 'Spell words through any touching tiles, even round corners, and everything above comes crashing down. Mind the dynamite.',
    image: `${BASE}/email/helmet-site.jpg`, imageW: 300, imageH: 504, imageAlt: 'A Helmet building site, with GuffBot bending a word round a corner' },
  gufftumble: { name: 'Guff Tumble', line: 'Nine letters, 33 seconds', bg: '#3d8eb9', ink: '#ffffff', sub: '#e3f1f8', btnBg: '#f2c14e', btnInk: '#23303a',
    url: GUFFTUMBLE_URL, cta: "Open today's dryer",
    pitch: "Nine letters tumble out of GuffBot's dryer onto the washing line. You have 33 seconds to fold the longest word you can, and the quicker you fold it, the better. Fold as often as you like: your last word is the one that counts.",
    image: `${BASE}/email/gufftumble-board.jpg`, imageW: 300, imageH: 450, imageAlt: "A Guff Tumble game: nine letters pegged out on laundry, and the word BOIL in the basket" },
  wordraver: { name: 'Word Raver', line: 'Throw your words in the air', bg: '#1a0030', ink: '#ffffff', sub: '#ffc4f4', btnBg: '#ff2fd6', btnInk: '#1a0030',
    url: WORDRAVER_URL, cta: "Play today's three words",
    pitch: "GuffBot has had a go at three hidden words, and his guesses are your clues. Finish each one in the rows he left you, to a light show and a chiptune soundtrack. A perfect day scores 3000. Sound on!",
    image: `${BASE}/email/wordraver-board.jpg`, imageW: 300, imageH: 520, imageAlt: "A Word Raver board: GuffBot's guesses glow pink and blue, and you find the hidden word" },
  // 14 Nov 2026: one-off guests (see EDITIONS 2026-11-20). Whenly Football copy: no "men's football" or
  // "English fan" lines (Carl), and nothing about any living person.
  whenlyfootball: { name: 'Whenly Football', line: 'Daily guess the year', bg: '#1f7a3a', ink: '#ffffff', sub: '#d8f0dd', btnBg: '#f2c14e', btnInk: '#14361f',
    url: WHENLYFOOTBALL_URL, cta: "Take today's three",
    pitch: "Three football moments a day, from cup final winners to last-gasp escapes. Spin the dial, guess the year, and get it spot on for a goal. Then see where you finish in the league, and pick your club for the club table.",
    image: `${BASE}/email/whenlyfootball-game.jpg`, imageW: 300, imageH: 520, imageAlt: "A Whenly Football question: the scoreboard, and GuffBot on the dial waiting for your year" },
  // 27 Nov 2026: Manic Guffer joins the daily games (leads 4 Dec, then in the rotation from 11 Dec).
  manic: { name: 'Manic Guffer', line: 'Grab the letters, dodge the pixies', bg: '#0000c8', ink: '#ffffff', sub: '#ffe680', btnBg: '#ffd200', btnInk: '#000000',
    url: MANIC_URL, cta: "Go down today's mine",
    pitch: "GuffBot goes down the mine. Every gold letter he stands on crumbles into his bag, so pick your route, dodge the guardians and reach the portal with enough letters to spell a long word before the air runs out. Longest word wins, and if it's a tie, the fastest. A new cavern every day, with a Practice Pit to warm up in.",
    image: `${BASE}/email/manic-cavern.jpg`, imageW: 300, imageH: 315, imageAlt: "A Manic Guffer cavern: 8-bit GuffBot, gold letters on the ledges, a pixie on patrol and the portal at the top" },
  guffhead: { name: 'Guffhead', line: 'The card game with the rude name', bg: '#4f46e5', ink: '#ffffff', url: GUFFHEAD_URL, cta: 'Deal me in',
    pitch: "The card game with the rude name, on your phone. Play GuffBot and Ms GuffBot straight away, then send a friend a link and take them on at your own pace. Last one holding cards wears the 💩." },
  groupie: { name: 'Groupie', line: 'Your daily four play', bg: '#6c4288', url: GROUPIE_URL, cta: "Play today's grid",
    pitch: 'Sixteen words, four hidden groups of four. Some of them are there to trip you up.',
    peek: async d => peekGroupieGrid(await fetchGroupieGrid(d), d) },
  spellbound: { name: 'Spellbound', line: 'Falling letters, daily', bg: '#2563c9', url: SPELLBOUND_URL, cta: "Play today's letters",
    pitch: "Letters fall and a dozen words are hiding in today's drop. Spell ten of them before the pile buries you." },
  whatword: { name: 'What Word', line: 'Three unusual words a day', bg: '#3d5588', url: WHATWORD_URL, cta: "Play today's three",
    pitch: 'Three words you have probably never used. Can you tell what they mean?',
    peek: async d => peekWhatWord(await fetchWhatWordQuestions(d)) },
};

// Which game is featured on this send, plus its peek. Best-effort: a failed
// peek just means the block shows the game's icon instead.
async function buildFeaturePromo(fridayISO) {
  const key = featureFor(fridayISO);
  if (key === 'pqd') return { key, peek: '', example: null, note: 'lead: Pub Quiz Daily' };
  const f = FEATURES[key];
  // From PLAN_FROM a lead game with no live peek shows a real past example instead.
  const plan = fridayISO >= PLAN_FROM ? planFor(fridayISO, editionLead, editionCards) : null;
  const example = plan ? nth(BANKS[key], plan.lead.n, key) : null;
  let peek = '';
  if (f.peek) {
    try { peek = (await f.peek(fridayISO)) || ''; }
    catch (err) { console.error(`Feature peek for ${key} failed, showing the icon:`, err.message); }
  }
  return { key, peek, example, note: `lead: ${f.name}${f.image ? ' (picture)' : peek ? ' (with a peek at the real puzzle)' : example ? ' (with a past example)' : ' (icon, no peek)'}` };
}

function buildFeatureBlock(featurePromo, fridayISO) {
  const key = featurePromo.key;
  const f = FEATURES[key];
  const ink = f.ink || '#ffffff', sub = f.sub || '#f1ece4', btnBg = f.btnBg || '#ffffff', btnInk = f.btnInk || f.bg;
  const url = withRef(f.url, `feature-${key}`);
  const isNew = !!NEW_UNTIL[key] && fridayISO <= NEW_UNTIL[key];
  const kicker = isNew
    ? `<span style="display:inline-block;padding:5px 11px 4px;background-color:${ink};color:${f.bg};border-radius:4px;letter-spacing:0.16em;">NEW</span>&nbsp; A new Guff game`
    : "This week's featured game";
  const icon = f.image ? '' : `
      <a href="${url}" style="text-decoration:none;"><img src="${ICON_URL(key)}" width="72" height="72" alt="" style="display:block;width:72px;height:72px;border:0;border-radius:16px;margin:0 auto 14px;"></a>`;
  const picture = f.image ? `
      <a href="${url}" style="text-decoration:none;"><img src="${f.image}" width="${f.imageW}" height="${f.imageH}" alt="${escapeAttr(f.imageAlt)}" style="display:block;width:${f.imageW}px;max-width:100%;height:auto;border:0;margin:0 auto;"></a>` : '';
  const peekInner = featurePromo.peek || (featurePromo.example ? exampleInner(featurePromo.example, `From a past ${f.name}`) + '<div style="height:14px;line-height:14px;font-size:1px;">&nbsp;</div>' : '');
  const peek = (!f.image && peekInner) ? `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="background-color:#ffffff;border-radius:12px;max-width:440px;"><tr><td style="padding:16px 16px 2px;text-align:left;">${peekInner}</td></tr></table>` : '';
  return `
  <tr><td style="padding:0 0 18px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${f.bg}" style="background-color:${f.bg};border-radius:16px;"><tr><td align="center" style="padding:30px 28px 32px;">${icon}
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${sub};padding-bottom:10px;">${kicker}</div>
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:34px;line-height:1.15;color:${ink};font-weight:700;padding-bottom:6px;">${escapeHtml(f.name)}</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.4;color:${ink};padding-bottom:22px;">${escapeHtml(f.line)}</div>${picture}${peek}
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:${sub};padding:22px 0 22px;max-width:440px;">${escapeHtml(f.pitch)}</div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="center" bgcolor="${btnBg}" style="background-color:${btnBg};border-radius:10px;">
          <a href="${url}" style="display:inline-block;padding:15px 34px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;color:${btnInk};text-decoration:none;">${escapeHtml(f.cta)} &rarr;</a>
        </td>
      </tr></table>
    </td></tr></table>
  </td></tr>`;
}

// ── The three-block Friday (from PLAN_FROM) ─────────────────────────────────

// Everything for the week that doesn't need a fetch: the line-up, the quiz
// copy (hand-written rotation, no AI) and Pub Quiz Daily's card opener.
// Shared with weekly-rebuild.js so a rebuild matches the preview exactly.
function buildWeekParts(fridayISO, questions, subjectQ) {
  const plan = fridayISO >= PLAN_FROM ? planFor(fridayISO, editionLead, editionCards) : null;
  const pqdSlot = plan ? [plan.lead, ...plan.cards].find(s => s.key === 'pqd') : { n: weekOfYear(fridayISO) };
  const n = questions.length;
  const v = nth(QUIZ_INTROS, pqdSlot.n, 'quiz-intro');
  const copy = {
    kicker: v.kicker,
    headline: v.headline,
    intro: v.intro.replace(/\{n\}/g, n),
    tasterLabel: v.tasterLabel,
    taster: pickTaster(questions, subjectQ, fridayISO),
  };
  const pqdOpener = nth(PQD_CARD_OPENERS, pqdSlot.n, 'pqd-card').replace(/\{n\}/g, n);
  const lineupNote = plan
    ? `line-up: ${plan.lead.key} leads, cards ${plan.cards.map(c => c.key).join(' + ')}`
    : 'old layout';
  return { plan, copy, pqdOpener, introNote: `quiz intro: hand-written rotation "${v.headline}" (no AI)`, lineupNote };
}

// One of the week's real questions to quote, never the subject-line one.
function pickTaster(questions, subjectQ, fridayISO) {
  const pool = questions.filter(q => q !== subjectQ && q.question.length <= 130);
  if (!pool.length) return null;
  return pool[(weekOfYear(fridayISO) * 7 + 3) % pool.length].question;
}

// A past puzzle, as plain text in three lines. Used inside cards and as the
// lead block's peek for games with nothing live to show.
function exampleInner(item, label) {
  if (!item || !item.prompt) return '';
  return `${peekLabel(label)}
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:16px;line-height:1.45;color:#1a1a1a;">${escapeHtml(item.prompt)}</div>${item.detail ? `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#4a4a4a;padding-top:6px;">${escapeHtml(item.detail)}</div>` : ''}${item.reveal ? `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#8a857d;padding-top:8px;">${escapeHtml(item.reveal)}</div>` : ''}`;
}
function exampleBox(item, label) {
  const inner = exampleInner(item, label);
  return inner ? `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f6f3ee" style="background-color:#f6f3ee;border-radius:10px;"><tr><td style="padding:14px 16px;">${inner}
      </td></tr></table>
      <div style="height:16px;line-height:16px;font-size:1px;">&nbsp;</div>` : '';
}

// The smaller card: icon, name and strapline, opener, example, button. Same
// white skin for every game; identity lives in the accent colour and icon.
function smallCard({ key, accent, btnInk, name, line, opener, exampleHtml, extraHtml, url, cta, isNew }) {
  const flash = isNew ? `<span style="display:inline-block;margin:0 8px 0 0;padding:3px 8px 2px;background-color:${accent};color:${btnInk};font-family:Arial,Helvetica,sans-serif;font-size:10px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;border-radius:4px;">New</span>` : '';
  return `
  <tr><td style="padding:0 0 14px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ffffff;border:1px solid #e7e3dc;border-left:5px solid ${accent};border-radius:14px;"><tr><td style="padding:22px 24px 24px;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="padding-bottom:12px;"><tr>
        <td valign="middle" style="padding-right:12px;"><a href="${url}" style="text-decoration:none;"><img src="${ICON_URL(key)}" width="40" height="40" alt="" style="display:block;width:40px;height:40px;border:0;border-radius:10px;"></a></td>
        <td valign="middle">
          <div style="font-family:Georgia,'Times New Roman',serif;font-size:20px;line-height:1.2;font-weight:700;color:#1a1a1a;">${flash}${escapeHtml(name)}</div>
          <div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.4;color:#8a857d;padding-top:2px;">${escapeHtml(line)}</div>
        </td>
      </tr></table>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#4a4a4a;padding-bottom:14px;">${escapeHtml(opener)}</div>
      ${exampleHtml || ''}${extraHtml || ''}
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="center" bgcolor="${accent}" style="background-color:${accent};border-radius:9px;">
          <a href="${url}" style="display:inline-block;padding:12px 26px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:${btnInk};text-decoration:none;">${escapeHtml(cta)} &rarr;</a>
        </td>
      </tr></table>
    </td></tr></table>
  </td></tr>`;
}

function buildGameCard(slot, fridayISO) {
  const f = FEATURES[slot.key];
  if (!f) return '';
  const opener = nth(OPENERS[slot.key], slot.n, `opener-${slot.key}`) || f.pitch;
  const ex = nth(BANKS[slot.key], slot.n, slot.key);
  return smallCard({
    key: slot.key, accent: f.bg, btnInk: f.ink || '#ffffff', name: f.name, line: f.line, opener,
    exampleHtml: ex ? exampleBox(ex, ex.reveal ? `From a past ${f.name}` : `A taste of ${f.name}`) : '',
    url: withRef(f.url, `card-${slot.key}`), cta: f.cta,
    isNew: !!NEW_UNTIL[slot.key] && fridayISO <= NEW_UNTIL[slot.key],
  });
}

function buildPqdCard({ pqdOpener, taster, statText }) {
  const stat = statText ? `
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#3f6b4c;padding-bottom:16px;">${statText}</div>` : '';
  return smallCard({
    key: 'pqd', accent: '#4a7c59', btnInk: '#ffffff', name: 'Pub Quiz Daily', line: "This week's Best-of",
    opener: pqdOpener,
    exampleHtml: taster ? exampleBox({ prompt: taster }, "One of this week's questions") : '',
    extraHtml: stat, url: withRef(WEEKLY_URL, 'card-pqd'), cta: "Play this week's quiz",
  });
}

// Module 3: all the games, on the hub. Night-sky navy and gold, the hub's own
// colours. The picture is the hub itself (rendered from ~/code/guffhub in demo
// mode on 16 Oct 2026, corners baked on this navy). Retake it if the hub changes.
// Most cheered score of the week (27 Oct 2026). Players cheer each other's scores on
// the league; the score with the most people cheering it in the seven days before the
// send gets one line in the All the Guff games module. Needs at least two people, so a
// quiet week shows nothing. Best-effort: any failure returns null and the line is omitted.
const LEAGUE_URL = 'https://league.carlosfandango.net/';
const CHEER_GAME_NAMES = {
  guffitaire: 'Guffitaire', pqd: 'Pub Quiz Daily', wagdaily: 'Words and Guff Daily', hexadec: 'Hexadec',
  wordminer: 'Wordminer', whenly: 'Whenly', helmet: 'Helmet', wordraver: 'Word Raver', gufftumble: 'Guff Tumble', whenlyfootball: 'Whenly Football', manic: 'Manic Guffer', groupie: 'Groupie',
  spellbound: 'Spellbound', whatword: 'What Word', guffinoes: 'Guffinoes',
};
async function buildCheeredPromo(fridayISO) {
  const from = addDaysISO(fridayISO, -7), to = addDaysISO(fridayISO, -1);
  const res = await fetch(`https://groupie.carlosfandango.net/api/league/cheered?from=${from}&to=${to}&n=1`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`cheered ${res.status}`);
  const d = await res.json();
  const top = d && d.top && d.top[0];
  if (!top || !CHEER_GAME_NAMES[top.g] || (top.people || 0) < 2) return null;
  return { ...top, name: CHEER_GAME_NAMES[top.g], note: `most cheered: ${top.ini} ${top.g} ${top.disp} (${top.people} people)` };
}

function cheeredLine(c) {
  if (!c) return '';
  const emoji = (c.emoji || []).filter(e => e !== 'guffbot').slice(0, 3).map(escapeAttr).join(' ');
  const url = withRef(`${LEAGUE_URL}player/${encodeURIComponent(c.ini)}`, 'cheered');
  return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:26px;"><tr>
        <td style="border-top:1px solid #2a3a63;padding-top:20px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#d6cfc0;" align="center">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#ffb347;padding-bottom:6px;">Most cheered this week ${emoji}</div>
          <a href="${url}" style="color:#ffffff;text-decoration:none;"><strong style="letter-spacing:0.08em;">${escapeAttr(c.ini)}</strong>’s ${escapeAttr(c.name)}${c.disp ? ` <strong>${escapeAttr(c.disp)}</strong>` : ''}</a>, cheered by ${c.people} players
        </td>
      </tr></table>`;
}

function buildAllGamesBlock(cheered) {
  const url = withRef(HUB_URL, 'hub');
  const navy = '#0b1430', gold = '#ffb347';
  return `
  <tr><td style="padding:18px 0 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${navy}" style="background-color:${navy};border-radius:16px;"><tr><td align="center" style="padding:30px 28px 32px;">
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${gold};padding-bottom:10px;">Eleven free daily games</div>
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:28px;line-height:1.2;color:#ffffff;font-weight:700;padding-bottom:8px;">All the Guff games</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#d6cfc0;padding-bottom:22px;">Pick the ones you like and play them in your own order.</div>
      <a href="${url}" style="text-decoration:none;"><img src="${HUB_IMG}" width="260" height="457" alt="The Guff Games hub: GuffBot with the games orbiting him" style="display:block;width:260px;max-width:100%;height:auto;border:0;margin:0 auto;"></a>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;"><tr>
        <td align="center" bgcolor="${gold}" style="background-color:${gold};border-radius:10px;">
          <a href="${url}" style="display:inline-block;padding:15px 34px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;color:#1b2430;text-decoration:none;">See all the games &rarr;</a>
        </td>
      </tr></table>${cheeredLine(cheered)}
    </td></tr></table>
  </td></tr>`;
}

// Words and Guff feature (edition of 2 Oct 2026). The deep teal is the game's
// own colour (--wag on carlosfandango.net), so the block reads as Words and Guff
// rather than one more quiz card. The picture is a real game on the game's own
// board, rounded corners baked in so Outlook shows them too. One button: the
// GuffBot trial, which is where the "Play your friends" offer lives.
function buildWordsAndGuffFeature() {
  const teal = '#0e4f58';
  const tryUrl = `${WWG_URL}?ref=${refFor('wwg')}#/try`;
  return `
  <tr><td style="padding:0 0 18px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${teal}" style="background-color:${teal};border-radius:16px;"><tr><td align="center" style="padding:32px 30px 34px;">
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#f2c94c;padding-bottom:10px;">The best Guff game yet</div>
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:32px;line-height:1.2;color:#ffffff;font-weight:700;padding-bottom:12px;">Words and Guff</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#d8ebe8;padding-bottom:24px;max-width:440px;">A proper word game for you and up to three friends, played one move at a time, whenever suits you.</div>
      <a href="${tryUrl}" style="text-decoration:none;"><img src="${WWG_BOARD_IMG}" width="300" height="489" alt="A game of Words and Guff in progress" style="display:block;width:300px;max-width:100%;height:auto;border:0;margin:0 auto;"></a>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#ffffff;padding:26px 0 22px;max-width:440px;">Try it now against GuffBot. No sign-up, nothing to download.<br>Like it? Start your own mini league with friends.</div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="center" bgcolor="#3f9a48" style="background-color:#3f9a48;border-radius:10px;">
          <a href="${tryUrl}" style="display:inline-block;padding:15px 34px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;">Play GuffBot now →</a>
        </td>
      </tr></table>
    </td></tr></table>
  </td></tr>`;
}

function buildTeaserHtml({ kicker, headline, intro, hero, statText, fridayISO, whenlyPromo, whatwordPromo, groupiePromo, wagdailyPromo, spellboundPromo, guffinoesPromo, hexadecPromo, featurePromo, cheeredPromo, plan, taster, tasterLabel, pqdOpener }) {
  const newShape = fridayISO >= NEW_SHAPE_FROM;
  const heroBlock = hero ? `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td>
      <img src="${escapeAttr(hero)}" width="600" height="300" alt="This week's quiz" style="display:block;width:100%;max-width:600px;height:auto;border:0;">
    </td></tr></table>` : '';
  const statBlock = statText ? `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="padding-bottom:26px;"><tr>
        <td bgcolor="#edf4ef" style="background-color:#edf4ef;border-radius:8px;padding:12px 16px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#3f6b4c;">${statText}</td>
      </tr></table>` : '';
  const label = weekLabel(fridayISO);

  // ── The Guff games family blocks ──
  // One shared skin for every game (the same white card as the main quiz,
  // with a coloured spine and matching button) so the games read as one
  // family rather than a row of disparate footers. Game identity lives in the
  // accent colour, not in a whole different design.
  // A new game gets a solid NEW flash before its title and a heavier border in
  // its own colour, so it reads as the headline of the family rather than one
  // more card. Table-and-span markup only, so it survives every mail client.
  const newFlash = accent => `<span style="display:inline-block;vertical-align:middle;margin:0 10px 3px 0;padding:5px 10px 4px;background-color:${accent};color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;border-radius:4px;">New</span>`;
  const gameBlock = ({ key, accent, title, teaser, peek, url, cta, isNew }, isFirst) => `
  <tr><td style="padding:${isFirst ? '8px' : '10px'} 8px 4px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ffffff;border:${isNew ? `2px solid ${accent}` : '1px solid #e7e3dc'};border-left:${isNew ? '6px' : '4px'} solid ${accent};border-radius:14px;"><tr><td style="padding:20px 26px;">
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:18px;line-height:1.3;color:#1a1a1a;font-weight:700;padding-bottom:8px;">${isNew ? newFlash(accent) : ''}<span style="color:${accent};">${title.split(' - ')[0]}</span> - ${title.split(' - ').slice(1).join(' - ')}</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#4a4a4a;padding-bottom:16px;">${escapeHtml(teaser)}</div>
      ${peek || ''}
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="center" bgcolor="${accent}" style="background-color:${accent};border-radius:9px;">
          <a href="${withRef(url, `card-${key}`)}" style="display:inline-block;padding:12px 28px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;">${cta}</a>
        </td>
      </tr></table>
    </td></tr></table>
  </td></tr>`;

  // Order is Carl's ranking (26 Sept 2026): Guffitaire first, then W&G Daily,
  // Hexadec, Wordminer, and Guffinoes last. Same order as games.json and the
  // guff bar (Pub Quiz Daily is the quiz above, so it isn't listed here).
  const wordminerPromo = buildWordminerPromo();
  const guffitairePromo = buildGuffitairePromo();
  const familyGames = [
    {
      key: 'guffitaire', accent: '#1d6b3f', title: 'Guffitaire - Solitaire, but the Cards Are Letters',
      teaser: guffitairePromo.teaser, url: GUFFITAIRE_URL, cta: "Play today's deal →",
    },
    (wagdailyPromo && wagdailyPromo.teaser) && {
      key: 'wagdaily', accent: '#0e4f58', title: 'Words and Guff Daily - Can You Find the Best Word?',
      teaser: wagdailyPromo.teaser, peek: wagdailyPromo.peek, url: WAGDAILY_URL, cta: "Find today's best play →",
    },
    (hexadecPromo && hexadecPromo.teaser) && {
      key: 'hexadec', accent: '#c8763a', title: 'Hexadec - Four the Win',
      teaser: hexadecPromo.teaser, peek: hexadecPromo.peek,
      url: HEXADEC_URL, cta: "Play today's sixteen →",
    },
    {
      key: 'wordminer', accent: '#008080', title: 'Wordminer - Minesweeper with Words',
      teaser: wordminerPromo.teaser, url: WORDMINER_URL, cta: "Clear today's board →",
    },
    (whenlyPromo && whenlyPromo.teaser) && {
      key: 'whenly', accent: '#c9772f', title: 'Whenly - The Daily Guess the Year Game',
      teaser: whenlyPromo.teaser, peek: whenlyPromo.peek, url: WHENLY_URL, cta: 'Give it a go →',
    },
    {
      key: 'helmet', accent: '#e8a800', title: 'Helmet - Clear the Building Site',
      teaser: 'Spell words through any touching tiles, even round corners, and everything above comes crashing down. Dynamite, girders, and a site that can always be cleared. Be quick about it.',
      url: HELMET_URL, cta: "Clear today's site →",
      isNew: fridayISO <= NEW_UNTIL.helmet,
    },
    (groupiePromo && groupiePromo.teaser) && {
      key: 'groupie', accent: '#6c4288', title: 'Groupie - Your Daily Four Play',
      teaser: groupiePromo.teaser, peek: groupiePromo.peek, url: GROUPIE_URL, cta: "Play today's grid →",
    },
    (spellboundPromo && spellboundPromo.teaser) && {
      key: 'spellbound', accent: '#2563c9', title: 'Spellbound - Falling Letters, Daily',
      teaser: spellboundPromo.teaser, url: SPELLBOUND_URL, cta: "Play today's letters →",
    },
    (whatwordPromo && whatwordPromo.teaser) && {
      key: 'whatword', accent: '#3d5588', title: 'What Word - Three Unusual Words a Day',
      teaser: whatwordPromo.teaser, peek: whatwordPromo.peek, url: WHATWORD_URL, cta: "Play today's three →",
    },
    (guffinoesPromo && guffinoesPromo.teaser) && {
      key: 'guffinoes', accent: '#3f4a41', title: 'Guffinoes - Daily Word Dominoes',
      teaser: guffinoesPromo.teaser, url: GUFFINOES_URL, cta: "Play today's set →",
    },
  ].filter(Boolean);

  const edition = editionFor(fridayISO);
  const shownGames = (edition && edition.games)
    ? edition.games.map(k => familyGames.find(g => g.key === k)).filter(Boolean)
    : familyGames;

  const familyHeader = shownGames.length ? `
  <tr><td style="padding:26px 8px 2px;" align="center">
    <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#8a857d;">${edition && edition.games ? 'More free daily Guff games' : 'The Guff games · eleven free daily games · the quiz above is one'}</div>
  </td></tr>` : '';

  const allGamesLink = (edition && edition.allGames) ? `
  <tr><td style="padding:20px 8px 4px;" align="center">
    <a href="${withRef(ALL_GAMES_URL, 'allgames')}" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:#1a1a1a;text-decoration:underline;">See all the Guff games →</a>
  </td></tr>` : '';

  // From 23 Oct 2026: the featured game above the quiz, then only the hub module below it.
  const familyBlocks = newShape
    ? buildAllGamesBlock(cheeredPromo)
    : familyHeader + shownGames.map((g, i) => gameBlock(g, i === 0)).join('') + allGamesLink;

  // The feature block sits between the masthead and the quiz card.
  const featureBlock = (plan && plan.lead.key === 'pqd') ? ''
    : newShape
    ? buildFeatureBlock(featurePromo || { key: featureFor(fridayISO), peek: '' }, fridayISO)
    : (edition && edition.feature === 'wordsandguff') ? buildWordsAndGuffFeature() : '';

  const quizCard = `
  <tr><td style="background-color:#ffffff;border:1px solid #e7e3dc;border-radius:16px;padding:0;overflow:hidden;">
    ${heroBlock}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:32px 36px 36px;">
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#4a7c59;padding-bottom:12px;">${escapeHtml(kicker)}</div>
      <div style="font-family:Georgia,'Times New Roman',serif;font-size:28px;line-height:1.25;color:#1a1a1a;font-weight:700;padding-bottom:16px;">${escapeHtml(headline)}</div>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.65;color:#4a4a4a;padding-bottom:22px;">${escapeHtml(intro)}</div>
      ${plan && taster ? exampleBox({ prompt: taster }, tasterLabel || "One of this week's questions") : ''}
      ${statBlock}
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="center" bgcolor="#4a7c59" style="background-color:#4a7c59;border-radius:10px;">
          <a href="${withRef(WEEKLY_URL, 'hero')}" style="display:inline-block;padding:15px 34px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;">Play this week's quiz →</a>
        </td>
      </tr></table>
      <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#a49f97;padding-top:14px;">Free · No login · One email a week</div>
    </td></tr></table>
  </td></tr>`;

  // From PLAN_FROM: the lead block, then the two cards, then the hub. Before
  // it: the featured game (or edition feature), the quiz card, then the family.
  const bodyBlocks = plan
    ? (plan.lead.key === 'pqd' ? quizCard : featureBlock) + `
  <tr><td style="padding:12px 8px 12px;" align="center">
    <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#8a857d;">Also this week</div>
  </td></tr>` + plan.cards.map(c => c.key === 'pqd' ? buildPqdCard({ pqdOpener, taster, statText }) : buildGameCard(c, fridayISO)).join('')
    : featureBlock + quizCard;

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta http-equiv="X-UA-Compatible" content="IE=edge"><title>Pub Quiz Daily: Weekly Best-of</title></head>
<body style="margin:0;padding:0;background-color:#faf9f7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#faf9f7;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;">
  <tr><td style="padding:4px 8px 22px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td align="left" style="font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:700;color:#1a1a1a;">Pub Quiz Daily</td>
      <td align="right" style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#8a857d;letter-spacing:0.04em;">FRIDAY BEST-OF · ${label}</td>
    </tr></table>
  </td></tr>
  ${bodyBlocks}
  ${familyBlocks}
  <tr><td style="padding:24px 8px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.7;color:#b3aea6;" align="center">
    Pub Quiz Daily · pubquizdaily.com<br>
    You're getting this because you signed up for the Friday Best-of. <a href="%%UNSUB%%" style="color:#b3aea6;text-decoration:underline;">Unsubscribe</a>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function buildPreviewWrapper(innerHtml, { subject, fridayISO, cancelUrl, aiIntroNote, aiWhenlyNote, aiWhatWordNote, aiGroupieNote }) {
  const diag = (aiIntroNote || aiWhenlyNote || aiWhatWordNote || aiGroupieNote) ? `
    <div style="font-size:11px;color:#8f8a82;padding-top:14px;line-height:1.7;border-top:1px solid #333;margin-top:14px;">
      <span style="color:#b3aea6;font-weight:700;">Build notes (only in your preview):</span><br>
      ${escapeHtml(aiIntroNote || '')}<br>${escapeHtml(aiWhenlyNote || '')}<br>${escapeHtml(aiWhatWordNote || '')}<br>${escapeHtml(aiGroupieNote || '')}
    </div>` : '';
  const banner = `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#1a1a1a;"><tr><td align="center" style="padding:18px 16px;">
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;"><tr><td style="font-family:Arial,Helvetica,sans-serif;color:#ffffff;">
    <div style="font-size:13px;font-weight:700;letter-spacing:0.04em;">PREVIEW: this goes out to subscribers at 06:30 tomorrow (${weekLabel(fridayISO)})</div>
    <div style="font-size:13px;color:#c9c4bc;padding:6px 0 14px;">Subject line: "${escapeHtml(subject)}". Happy? Do nothing. Something wrong?</div>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#c0503a" style="background-color:#c0503a;border-radius:8px;">
      <a href="${escapeAttr(cancelUrl)}" style="display:inline-block;padding:11px 22px;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;">Cancel this week's send</a>
    </td></tr></table>${diag}
  </td></tr></table>
</td></tr></table>`;
  // Insert the banner right after <body ...>
  return innerHtml.replace(/(<body[^>]*>)/i, `$1${banner}`);
}

// ── Small helpers ──────────────────────────────────────────────────────────────

async function sendEmail(apiKey, to, subject, text, html) {
  const body = { from: 'Pub Quiz Daily <hello@pubquizdaily.com>', to: [to], subject, text };
  if (html) body.html = html;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Resend send failed: ${await res.text()}`);
}

async function putBlob(siteId, token, key, obj) {
  await fetch(`https://api.netlify.com/api/v1/blobs/${siteId}/quiz-meta/${key}`, {
    method: 'PUT',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
  });
}
async function deleteBlob(siteId, token, key) {
  try {
    await fetch(`https://api.netlify.com/api/v1/blobs/${siteId}/quiz-meta/${key}`, {
      method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` },
    });
  } catch { /* ignore */ }
}

function londonHour() {
  return parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: 'numeric', hour12: false }).format(new Date()), 10);
}
function londonDateISO() {
  // en-CA gives YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDaysISO(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekLabel(fridayISO) {
  const start = new Date(`${addDaysISO(fridayISO, -7)}T12:00:00Z`);
  const end = new Date(`${addDaysISO(fridayISO, -1)}T12:00:00Z`);
  const f = d => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${f(start)}–${f(end)}`;
}
function weekOfYear(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  const start = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.floor((d - start) / (7 * 24 * 3600 * 1000));
}
function parseFlexDate(str) {
  if (!str) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

// ── Shared with the on-demand rebuild endpoint (weekly-rebuild.js) ──
// weekly-rebuild reuses these exact functions so its output can never drift
// from the scheduled Thursday build. Requiring this file does not run the
// scheduled handler (no top-level side effects).
module.exports.BASE = BASE;
module.exports.fetchWeeklyQuestions = fetchWeeklyQuestions;
module.exports.weeklyAvgPct = weeklyAvgPct;
module.exports.pickSubjectQuestion = pickSubjectQuestion;
module.exports.generateCopy = generateCopy;
module.exports.fallbackCopy = fallbackCopy;
module.exports.buildWhenlyPromo = buildWhenlyPromo;
module.exports.buildWhatWordPromo = buildWhatWordPromo;
module.exports.buildGroupiePromo = buildGroupiePromo;
module.exports.buildWagDailyPromo = buildWagDailyPromo;
module.exports.buildSpellboundPromo = buildSpellboundPromo;
module.exports.buildGuffinoesPromo = buildGuffinoesPromo;
module.exports.buildWordminerPromo = buildWordminerPromo;
module.exports.buildGuffitairePromo = buildGuffitairePromo;
module.exports.buildHexadecPromo = buildHexadecPromo;
module.exports.buildTeaserHtml = buildTeaserHtml;
module.exports.buildFeaturePromo = buildFeaturePromo;
module.exports.buildCheeredPromo = buildCheeredPromo;
module.exports.featureFor = featureFor;
module.exports.buildWeekParts = buildWeekParts;
module.exports.PLAN_FROM = PLAN_FROM;
module.exports.NEW_SHAPE_FROM = NEW_SHAPE_FROM;
module.exports.subjectFor = subjectFor;
module.exports.buildPreviewWrapper = buildPreviewWrapper;
module.exports.putBlob = putBlob;
module.exports.deleteBlob = deleteBlob;
module.exports.sendEmail = sendEmail;
module.exports.addDaysISO = addDaysISO;
module.exports.londonDateISO = londonDateISO;
module.exports.escapeHtml = escapeHtml;

// House rule: no em dashes anywhere in our copy. Backstop for AI-written text.
// Replaces em dashes with a comma and tidies the resulting punctuation/spacing.
function noEmDash(s) {
  return String(s)
    .replace(/\s*—\s*/g, ', ')       // em dash -> comma
    .replace(/,\s*,/g, ',')           // collapse doubled commas
    .replace(/\s+([.,;:!?])/g, '$1')  // no space before punctuation
    .replace(/\s{2,}/g, ' ')          // collapse runs of spaces
    .trim();
}
