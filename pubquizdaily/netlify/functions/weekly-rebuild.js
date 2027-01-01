// netlify/functions/weekly-rebuild.js
// On-demand HTTP rebuild of TOMORROW's Weekly Best-of email, bypassing the
// Thursday-evening cron gate. Token-protected. Use this to regenerate the
// stored email after a fix (e.g. the AI copy) so Friday's 06:30 broadcast sends
// the new version instead of whatever the scheduled build froze earlier.
//
//   /.netlify/functions/weekly-rebuild?token=YOUR_WEEKLY_CANCEL_TOKEN
//
// It runs the SAME build as weekly-preview.js (same functions, imported), stores
// the blob quiz-meta/weekly-built-{friday} that weekly-broadcast reads, and
// re-emails you the preview so you can see the regenerated copy.

const wp = require('./weekly-preview');

exports.handler = async function(event) {
  if (require('../lib/host').retired()) return { statusCode: 410, body: 'Moved to Cloudflare' };
  const params = (event && event.queryStringParameters) || {};
  const REBUILD_TOKEN = process.env.WEEKLY_REBUILD_TOKEN || process.env.WEEKLY_CANCEL_TOKEN;
  if (!REBUILD_TOKEN || params.token !== REBUILD_TOKEN) {
    return htmlResp(403, 'Not authorised', 'Append <code>?token=YOUR_WEEKLY_CANCEL_TOKEN</code> to the URL.');
  }

  const env = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SHEET_ID:       process.env.GOOGLE_SHEET_ID,
    SITE_ID:        process.env.NETLIFY_SITE_ID,
    TOKEN:          process.env.NETLIFY_API_TOKEN,
    REPORT_EMAIL:   process.env.DAILY_REPORT_EMAIL,
    CANCEL_TOKEN:   process.env.WEEKLY_CANCEL_TOKEN,
  };
  for (const k of Object.keys(env)) {
    if (!env[k]) return htmlResp(500, 'Missing env var', `Not set: <code>${k}</code>`);
  }

  // Same target as the scheduled build: tomorrow (UK time) = the Friday send day.
  const fridayISO = wp.addDaysISO(wp.londonDateISO(), 1);
  const targetDay = new Date(`${fridayISO}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  const isFriday = targetDay === 'Friday';

  // A bare GET only shows a confirmation page — the rebuild itself requires
  // the button press below (a POST). Email link scanners follow GET links but
  // don't submit forms, so a scanned admin email can no longer trigger a
  // rebuild by itself.
  if (event.httpMethod !== 'POST') {
    const warning = isFriday
      ? `This regenerates tomorrow's (<b>${targetDay} ${fridayISO}</b>) email and re-sends you the preview. Friday's 06:30 broadcast will then send the regenerated version.`
      : `<b>Tomorrow is ${targetDay}, not Friday.</b> A rebuild now would be stored under ${fridayISO} and the Friday-only broadcast will never send it. This is almost certainly not what you want — the rebuild is meant to be used on a Thursday, after the evening preview. You can still proceed if you're experimenting.`;
    return htmlResp(200, 'Rebuild tomorrow’s email?', `${warning}
      <form method="POST" action="?token=${encodeURIComponent(params.token)}" style="margin-top:18px;">
        <button type="submit" style="background:#4a7c59;color:#fff;border:none;border-radius:8px;padding:12px 24px;font-size:15px;font-weight:700;cursor:pointer;">Yes, rebuild for ${fridayISO}</button>
      </form>`);
  }

  try {
    const questions = await wp.fetchWeeklyQuestions({ SHEET_ID: env.SHEET_ID, fridayISO, SITE_ID: env.SITE_ID, TOKEN: env.TOKEN });
    if (!questions.length) {
      return htmlResp(200, 'Nothing to rebuild', `No questions are flagged "W" for the week ending ${fridayISO}.`);
    }

    const avgPct = wp.weeklyAvgPct(questions);
    const statText = avgPct !== null ? `Players are averaging <strong>${avgPct}%</strong> on these. How would you do?` : null;

    const subjectQ = wp.pickSubjectQuestion(questions, fridayISO);
    const hero = (subjectQ && subjectQ.image) || (questions.find(q => q.image) || {}).image || null;

    // No AI from 23 Oct 2026: same hand-written rotation as the scheduled build.
    const week = wp.buildWeekParts(fridayISO, questions, subjectQ);
    const copy = week.copy;
    const aiIntroNote = week.introNote;

    // From 23 Oct 2026 only the featured game is fetched (see weekly-preview.js).
    const newShape = fridayISO >= wp.NEW_SHAPE_FROM;
    const featurePromo = newShape ? await wp.buildFeaturePromo(fridayISO) : null;
    const cheeredPromo = newShape ? await wp.buildCheeredPromo(fridayISO).catch(err => {
      console.error('rebuild: most-cheered line failed, omitting it:', err.message);
      return null;
    }) : null;
    const legacy = (fn) => newShape ? Promise.resolve(null) : fn();

    const whenlyPromo = await legacy(() => wp.buildWhenlyPromo(fridayISO)).catch(err => {
      console.error('rebuild: Whenly promo failed, omitting block:', err.message);
      return null;
    });
    const aiWhenlyNote = newShape ? `${week.lineupNote}; ${featurePromo.note}; ${cheeredPromo ? cheeredPromo.note : 'no most-cheered line this week'}` : whenlyPromo ? whenlyPromo.note : 'no Whenly promo this week';

    const whatwordPromo = await legacy(() => wp.buildWhatWordPromo(fridayISO)).catch(err => {
      console.error('rebuild: What Word promo failed, omitting block:', err.message);
      return null;
    });
    const aiWhatWordNote = newShape ? '' : whatwordPromo ? whatwordPromo.note : 'no What Word promo this week';

    const groupiePromo = await legacy(() => wp.buildGroupiePromo(fridayISO)).catch(err => {
      console.error('rebuild: Groupie promo failed, omitting block:', err.message);
      return null;
    });
    const aiGroupieNote = newShape ? '' : groupiePromo ? groupiePromo.note : 'no Groupie promo this week';

    // Spellbound + Guffinoes: template copy by design, can't fail. W&G Daily
    // (Twentee's old place) adds the day's rack and degrades to its plain block.
    const wagdailyPromo = await legacy(() => wp.buildWagDailyPromo(fridayISO)).catch(err => {
      console.error('rebuild: W&G Daily promo failed, omitting peek:', err.message);
      return wp.buildWagDailyPromo.plain();
    });
    const spellboundPromo = wp.buildSpellboundPromo();
    const guffinoesPromo = wp.buildGuffinoesPromo();
    // Hexadec: template copy too, but its peek fetches the day's real tiles,
    // so unlike the three above it can fail. It degrades to the plain block.
    const hexadecPromo = await legacy(() => wp.buildHexadecPromo(fridayISO)).catch(err => {
      console.error('Hexadec promo failed, omitting block:', err);
      return null;
    });

    const cleanHtml = wp.buildTeaserHtml({
      kicker: copy.kicker, headline: copy.headline, intro: copy.intro,
      hero, statText, fridayISO, whenlyPromo, whatwordPromo, groupiePromo,
      wagdailyPromo, spellboundPromo, guffinoesPromo, hexadecPromo, featurePromo, cheeredPromo,
      plan: week.plan, taster: copy.taster, tasterLabel: copy.tasterLabel, pqdOpener: week.pqdOpener,
    });
    const subject = wp.subjectFor(fridayISO, subjectQ);

    // Overwrite the stored build so Friday's broadcast sends this one.
    await wp.putBlob(env.SITE_ID, env.TOKEN, `weekly-built-${fridayISO}`, { subject, html: cleanHtml, builtAt: new Date().toISOString(), rebuilt: true });
    await wp.deleteBlob(env.SITE_ID, env.TOKEN, `weekly-cancel-${fridayISO}`);

    const cancelUrl = `${wp.BASE}/.netlify/functions/weekly-cancel?token=${encodeURIComponent(env.CANCEL_TOKEN)}&week=${fridayISO}`;
    const previewHtml = wp.buildPreviewWrapper(cleanHtml.replace('%%UNSUB%%', '#'), { subject, fridayISO, cancelUrl, aiIntroNote, aiWhenlyNote, aiWhatWordNote, aiGroupieNote });

    const sendNote = isFriday
      ? 'sends 06:30 tomorrow'
      : `will NOT send: tomorrow is ${targetDay}, and the broadcast only fires on Fridays`;
    await wp.sendEmail(env.RESEND_API_KEY, env.REPORT_EMAIL,
      `[Rebuilt] ${subject}  (${sendNote})`,
      `Rebuilt preview of the Weekly Best-of for ${fridayISO} (${sendNote}).\nSubject: ${subject}\nTo cancel this week's send, open: ${cancelUrl}`,
      previewHtml);

    console.log(`weekly-rebuild: rebuilt + previewed for ${fridayISO} (${questions.length} questions)`);
    return htmlResp(200, 'Rebuilt ✓',
      `Tomorrow's email (${questions.length} questions) has been regenerated and the preview re-sent to your inbox. Friday's 06:30 send will now use this version.` +
      `<br><br><b>Intro:</b> ${wp.escapeHtml(aiIntroNote || '')}` + (newShape
        ? `<br><b>Line-up:</b> ${wp.escapeHtml(aiWhenlyNote || '')}`
        : `<br><b>Whenly:</b> ${wp.escapeHtml(aiWhenlyNote || '')}<br><b>What Word:</b> ${wp.escapeHtml(aiWhatWordNote || '')}<br><b>Groupie:</b> ${wp.escapeHtml(aiGroupieNote || '')}`));
  } catch (e) {
    console.error('weekly-rebuild error:', e);
    return htmlResp(500, 'Rebuild failed', wp.escapeHtml(String((e && e.message) || e)));
  }
};

function htmlResp(code, title, body) {
  return {
    statusCode: code,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>` +
      `<body style="margin:0;background:#faf9f7;"><div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:56px auto;padding:0 22px;color:#1a1a1a;">` +
      `<div style="font-family:Georgia,serif;font-size:22px;font-weight:700;margin-bottom:10px;">${title}</div>` +
      `<div style="font-size:15px;line-height:1.65;color:#555;">${body}</div>` +
      `<div style="font-size:12px;color:#b3aea6;margin-top:28px;">Pub Quiz Daily · weekly-rebuild</div></div></body></html>`,
  };
}
