// Daily leadership briefing
// ─────────────────────────────────────────────────────────────
// 1. Run the agent over the last 24h (it records insights as usual).
// 2. Compute the facts in code: customers affected, trend, ticket status.
// 3. Ask Claude only to put those facts in plain business language.
// 4. Render an HTML + text email and send it (or save it as a preview).
//
// Guard: if the scan failed (bad token, Sentry unreachable, every tool call errored)
// nothing goes to leadership. A false "all clear" would be worse than no email.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import cron from 'node-cron';
import { config, modes } from './config.js';
import { runAgent } from './agent.js';
import { store } from './store.js';
import { ticketUrl, ticketStatuses } from './jira.js';
import { trendOf, frequencyOf } from './insightFacts.js';
import { sendMail, smtpConfigured } from './mailer.js';

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'briefings');
const { title: BRIEFING_TITLE, timezone } = config.briefing;

/* ---------- 1. scan ---------- */

async function scan() {
  const insights = new Map();
  const r = { calls: 0, errors: 0, summary: '', failed: null, engine: modes.agent, triage: [] };
  await runAgent({
    mode: 'scan',
    statsPeriod: '24h',
    emit: (e) => {
      if (e.type === 'insight') insights.set(e.insight.id, e.insight);
      if (e.type === 'tool_call') r.calls++;
      if (e.type === 'tool_result' && e.error) r.errors++;
      if (e.type === 'done') r.summary = e.summary || '';
      if (e.type === 'triage') r.triage = e.results || [];
      if (e.type === 'error') r.failed = e.message;
    },
  });
  if (!r.failed && r.calls === 0) r.failed = 'The agent made no tool calls.';
  if (!r.failed && r.errors === r.calls) r.failed = `Every Sentry call failed (${r.errors} errors). Check the token, org and region.`;
  // Auto-ticketing happens at the end of the run, so re-read each insight to see its ticket.
  return { ...r, insights: [...insights.values()].map((i) => store.findInsight(i.id) || i) };
}

/* ---------- 2. facts, computed in code ---------- */

function factsFor(insight, triage = []) {
  const ticket = insight.ticketKey || insight.existingTicket || null;
  const outcome = triage.find((t) => t.insightId === insight.id);
  return {
    ticketNew: outcome?.outcome === 'created',
    ticketFailed: outcome?.outcome === 'failed',
    id: insight.id,
    customersAffected: insight.issues?.reduce((s, i) => s + (i.users || 0), 0) || null,
    trend: trendOf(insight),
    ticket,
    ticketStatus: ticket ? 'exists' : outcome?.outcome === 'failed' ? 'failed' : insight.ticketRecommended && !(config.triage.autoCreate && outcome?.outcome === 'skipped') ? 'draft_ready' : 'none',
    severity: insight.severity,
    confidence: insight.confidence,
    howOften: (insight.frequency || frequencyOf(insight)).text,
    why: insight.plain?.rootCause || null,
    whyStatus: insight.plain?.rootCauseStatus || null,
    startedWithRelease: insight.category === 'release_regression',
  };
}

const SEV = { critical: 0, high: 1, medium: 2, low: 3 };

function statusFromSeverity(facts) {
  if (facts.some((f) => f.severity === 'critical')) return 'red';
  if (facts.some((f) => f.severity === 'high')) return 'amber';
  return facts.some((f) => f.severity === 'medium') ? 'amber' : 'green';
}

/* ---------- 3. plain-language writer ---------- */

const WRITER_SYSTEM = `You write the daily site-health briefing for non-technical business leadership at an online retailer.

Rules:
- Plain business language. No engineering jargon: no stack traces, file names, error class names, "regression", "exception", "release". Say things like "some customers could not complete payment" or "this broke again after being fixed".
- Use ONLY the facts in the input. Never invent numbers, causes, or fixes. If the cause is unclear, say it is still being investigated.
- Describe the customer experience first, then what is being done.
- Keep every field short. A leader should understand it in 20 seconds.
- Status: "red" = something affects checkout, payment or Add to Bag, or many customers, or is growing fast. "amber" = customer-facing problems that are limited or stable. "green" = nothing is affecting customers.
- A ticket is a task in Jira for the engineering team. A ticket of type "bug" means the cause is understood and a fix is planned; type "discovery" means the team has been asked to investigate first because the cause is not yet known. Say so in the ticketBlurb in plain words. Never invent ticket details beyond the input.
- Ignore insights whose category is "noise" except to mention that some harmless background noise was filtered out.
- At most 5 issues, most customers affected first. Echo each issue's "id" exactly as given.

Return ONLY JSON, no markdown:
{
  "status": "green|amber|red",
  "headline": "one sentence a leader can read in 5 seconds",
  "summary": "2-3 sentences: overall picture and the single most important thing",
  "issues": [{ "id": "...", "title": "plain-language name", "customerImpact": "what customers experience", "whatHappensNext": "what the team is doing or should do", "ticketBlurb": "ONE plain sentence on what the engineering ticket is for, or null if ticket is null" }],
  "checkoutRisk": "one sentence on checkout/payment/Add to Bag, or null if no issue touches them",
  "needsActionToday": ["short action for a person, e.g. 'Approve the ticket for the payment problem'"]
}`;

function writerInput(insights, facts) {
  return JSON.stringify({
    date: new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: timezone }),
    insights: insights.map((i) => {
      const f = facts.find((x) => x.id === i.id);
      return {
        id: i.id, category: i.category, severity: i.severity, confidence: i.confidence,
        what: i.plain?.issue || i.summary, impact: i.impact, likelyCause: i.plain?.rootCause || i.rootCauseHypothesis, causeCertainty: i.plain?.rootCauseStatus, recommendedAction: i.recommendedAction,
        customersAffected: f.customersAffected, trend: f.trend, ticket: f.ticket, ticketStatus: f.ticketStatus,
        ticketType: store.get().tickets.find((t) => t.key === f.ticket)?.type || i.ticketType, ticketTitle: i.ticket?.summary,
        startedAfterRecentChange: f.startedWithRelease,
      };
    }),
  });
}

function parseJson(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('No JSON in writer reply');
  return JSON.parse(m[0]);
}

async function write(insights, facts) {
  if (!insights.length) {
    return {
      status: 'green',
      headline: 'No problems affecting customers were found in the last 24 hours.',
      summary: 'The scan found no new or growing problems. Nothing needs attention today.',
      issues: [], checkoutRisk: null, needsActionToday: [],
    };
  }
  if (modes.agent === 'claude') {
    try {
      const client = new Anthropic({ apiKey: config.anthropic.apiKey });
      const res = await client.messages.create({
        model: config.anthropic.model, max_tokens: 2500, system: WRITER_SYSTEM,
        messages: [{ role: 'user', content: writerInput(insights, facts) }],
      });
      return parseJson(res.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
    } catch (err) {
      console.error('Briefing writer failed, using fallback:', err.message);
    }
  }
  // Fallback (no API key or writer failed): factual but not rewritten in plain language.
  const real = insights.filter((i) => i.category !== 'noise');
  return {
    status: statusFromSeverity(facts),
    headline: real.length ? `${real.length} problem(s) found that may affect customers.` : 'Only background noise was found.',
    summary: 'Plain-language summary unavailable (set ANTHROPIC_API_KEY). Details below are the technical findings.',
    issues: real.map((i) => ({ id: i.id, title: i.title, customerImpact: i.summary, whatHappensNext: i.recommendedAction, ticketBlurb: i.ticket?.summary || null })),
    checkoutRisk: null,
    needsActionToday: real.filter((i) => facts.find((f) => f.id === i.id).ticketStatus === 'draft_ready').map((i) => `Review the ticket draft: ${i.title}`),
  };
}

// Merge writer output with code-computed facts. Numbers always come from code.
async function buildTickets(raw, insights, facts) {
  const blurbs = new Map((raw.issues || []).map((x) => [x.id, x.ticketBlurb]));
  const rows = [];
  for (const i of insights.filter((x) => x.category !== 'noise')) {
    const f = facts.find((x) => x.id === i.id);
    if (f.ticket) {
      const rec = store.get().tickets.find((t) => t.key === f.ticket);
      rows.push({
        key: f.ticket, url: rec?.url || ticketUrl(f.ticket), isNew: f.ticketNew,
        type: rec?.type || i.ticketType || null, priority: rec?.priority || null, severity: i.severity,
        blurb: blurbs.get(i.id) || rec?.blurb || i.title, title: rec?.summary || i.title, auto: !!rec?.auto,
      });
    }
  }
  const statuses = await ticketStatuses(rows.map((r) => r.key));
  const failed = insights.filter((i) => facts.find((f) => f.id === i.id)?.ticketFailed).map((i) => i.title);
  return {
    tickets: rows.map((r) => ({ ...r, status: statuses[r.key] || null })).sort((a, b) => Number(b.isNew) - Number(a.isNew) || SEV[a.severity] - SEV[b.severity]),
    ticketsFailed: failed,
  };
}

function assemble(raw, insights, facts, ticketInfo) {
  const status = ['green', 'amber', 'red'].includes(raw.status) ? raw.status : statusFromSeverity(facts);
  const issues = (raw.issues || [])
    .map((x) => ({ ...x, ...(facts.find((f) => f.id === x.id) || null) }))
    .filter((x) => x.id && facts.some((f) => f.id === x.id))
    .sort((a, b) => (b.customersAffected || 0) - (a.customersAffected || 0))
    .slice(0, 5);
  const pending = config.triage.autoCreate ? 0 : store.get().insights.filter((i) => i.status === 'open' && i.ticketRecommended && !i.existingTicket && !i.ticketKey).length;
  return {
    status,
    headline: String(raw.headline || ''),
    summary: String(raw.summary || ''),
    issues,
    checkoutRisk: raw.checkoutRisk || null,
    needsActionToday: Array.isArray(raw.needsActionToday) ? raw.needsActionToday.map(String).slice(0, 5) : [],
    ...ticketInfo,
    pendingTicketDrafts: pending,
    filteredNoise: insights.filter((i) => i.category === 'noise').length,
  };
}

/* ---------- 4. render ---------- */

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const THEME = {
  green: { color: '#1a7f4b', bg: '#e8f5ee', emoji: '🟢', label: 'All clear' },
  amber: { color: '#b7791f', bg: '#fdf3e0', emoji: '🟠', label: 'Needs attention' },
  red: { color: '#c53030', bg: '#fdeaea', emoji: '🔴', label: 'Action needed' },
};
const TREND = { growing: '▲ Growing', steady: '● Steady', shrinking: '▼ Shrinking', new: '★ New in the last 24h' };
const TICKET = { exists: (t) => `Ticket ${t}`, draft_ready: () => 'Ticket drafted, awaiting approval', failed: () => 'Ticket could not be created, engineering notified', none: () => 'No ticket needed' };
const TYPE = { bug: 'Bug', discovery: 'Discovery' };
const WHY_STATUS = { confirmed: 'confirmed', likely: 'likely', unknown: 'still being investigated' };
const typeNote = { bug: 'a fix is planned', discovery: 'investigating the cause first' };

function render(b, meta) {
  const t = THEME[b.status];
  const date = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: timezone });

  const issueRows = b.issues.map((i, n) => `
    <tr><td style="padding:16px 0;border-top:1px solid #e6e3ee;">
      <div style="font-size:12px;color:#8a8499;margin-bottom:4px;">${n + 1} · ${esc(TREND[i.trend] || '')}${i.customersAffected ? ` · ${i.customersAffected.toLocaleString('en-US')} customers affected` : ''}</div>
      <div style="font-size:16px;font-weight:600;color:#1d1a26;margin-bottom:6px;">${esc(i.title)}</div>
      <div style="font-size:14px;color:#3b3748;margin-bottom:6px;"><strong>What customers see:</strong> ${esc(i.customerImpact)}</div>
      ${i.why ? `<div style="font-size:14px;color:#3b3748;margin-bottom:6px;"><strong>Why${i.whyStatus ? ` (${esc(WHY_STATUS[i.whyStatus] || i.whyStatus)})` : ''}:</strong> ${esc(i.why)}</div>` : ''}
      <div style="font-size:14px;color:#3b3748;margin-bottom:6px;"><strong>How often:</strong> ${esc(i.howOften)}</div>
      <div style="font-size:14px;color:#3b3748;margin-bottom:6px;"><strong>Next:</strong> ${esc(i.whatHappensNext)}</div>
      <div style="font-size:12px;color:#8a8499;">${esc(TICKET[i.ticketStatus](i.ticket))} · Confidence in cause: ${esc(i.confidence)}</div>
    </td></tr>`).join('');

  const actions = b.needsActionToday.length
    ? `<div style="margin-top:22px;"><div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#8a8499;margin-bottom:6px;">Needs action today</div><ul style="margin:0;padding-left:20px;font-size:14px;color:#1d1a26;">${b.needsActionToday.map((a) => `<li style="margin-bottom:4px;">${esc(a)}</li>`).join('')}</ul></div>`
    : '';

  const ticketRows = (b.tickets || []).map((k) => `
    <tr><td style="padding:12px 0;border-top:1px solid #e6e3ee;">
      <div style="font-size:14px;color:#1d1a26;">
        <a href="${esc(k.url)}" style="color:#4b3fd1;font-weight:600;text-decoration:none;">${esc(k.key)}</a>
        ${k.type ? `<span style="font-size:11px;background:#efedf7;color:#3b3748;border-radius:10px;padding:2px 8px;margin-left:6px;">${esc(TYPE[k.type] || k.type)}</span>` : ''}
        ${k.isNew ? `<span style="font-size:11px;background:#e8f5ee;color:#1a7f4b;border-radius:10px;padding:2px 8px;margin-left:4px;">New today</span>` : ''}
        ${k.status ? `<span style="font-size:11px;color:#8a8499;margin-left:6px;">${esc(k.status)}</span>` : ''}
      </div>
      <div style="font-size:13px;color:#3b3748;margin-top:4px;line-height:1.45;">${esc(k.blurb)}${k.type && typeNote[k.type] ? ` <span style="color:#8a8499;">(${esc(typeNote[k.type])})</span>` : ''}</div>
    </td></tr>`).join('');
  const ticketsSection = (b.tickets?.length || b.ticketsFailed?.length) ? `
    <div style="margin-top:22px;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#8a8499;">Engineering tickets</div>
    ${b.tickets.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;">${ticketRows}</table>` : ''}
    ${b.ticketsFailed?.length ? `<p style="font-size:13px;color:#c53030;margin:10px 0 0;">${b.ticketsFailed.length} ticket(s) could not be created automatically and need a manual look.</p>` : ''}` : '';

  const html = `<!doctype html><html><body style="margin:0;background:#f4f2f8;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;">
  <tr><td style="background:${t.color};padding:22px 28px;color:#ffffff;">
    <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;opacity:.85;">${esc(BRIEFING_TITLE)} · ${esc(date)}</div>
    <div style="font-size:24px;font-weight:700;margin-top:6px;">${t.emoji} ${t.label}</div>
  </td></tr>
  <tr><td style="padding:24px 28px;">
    <div style="font-size:18px;font-weight:600;color:#1d1a26;line-height:1.35;">${esc(b.headline)}</div>
    <p style="font-size:14px;color:#3b3748;line-height:1.55;margin:10px 0 0;">${esc(b.summary)}</p>
    ${b.checkoutRisk ? `<div style="margin-top:16px;padding:12px 14px;background:${t.bg};border-radius:8px;font-size:14px;color:#1d1a26;"><strong>Checkout &amp; payments:</strong> ${esc(b.checkoutRisk)}</div>` : ''}
    ${b.issues.length ? `<div style="margin-top:22px;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#8a8499;">Top issues, by customers affected</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;">${issueRows}</table>` : ''}
    ${ticketsSection}
    ${actions}
    ${b.filteredNoise ? `<p style="font-size:12px;color:#8a8499;margin:18px 0 0;">${b.filteredNoise} harmless background item(s) were filtered out.</p>` : ''}
  </td></tr>
  <tr><td style="padding:16px 28px;background:#faf9fc;font-size:11.5px;color:#8a8499;line-height:1.5;">
    Covers the last 24 hours. "Customers affected" counts users Sentry could identify, so it can undercount.
    Written by an AI agent from Sentry data${meta.engine === 'claude' ? '' : ' (demo mode)'}; the engineering team reviews the details before action.
    ${b.pendingTicketDrafts ? `<br>${b.pendingTicketDrafts} ticket draft(s) are waiting for engineering review.` : ''}
  </td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    `${t.emoji} ${t.label.toUpperCase()} · ${BRIEFING_TITLE} · ${date}`, '', b.headline, b.summary,
    b.checkoutRisk ? `\nCheckout & payments: ${b.checkoutRisk}` : '',
    ...b.issues.flatMap((i, n) => ['', `${n + 1}. ${i.title}${i.customersAffected ? ` (${i.customersAffected.toLocaleString('en-US')} customers)` : ''}`, `   What customers see: ${i.customerImpact}`, ...(i.why ? [`   Why: ${i.why}`] : []), `   How often: ${i.howOften}`, `   Next: ${i.whatHappensNext}`, `   ${TICKET[i.ticketStatus](i.ticket)}`]),
    b.tickets?.length ? `\nEngineering tickets:\n${b.tickets.map((k) => `- ${k.key}${k.type ? ` [${TYPE[k.type] || k.type}]` : ''}${k.isNew ? ' (new today)' : ''}${k.status ? ` · ${k.status}` : ''}: ${k.blurb}\n  ${k.url}`).join('\n')}` : '',
    b.needsActionToday.length ? `\nNeeds action today:\n${b.needsActionToday.map((a) => `- ${a}`).join('\n')}` : '',
    '', 'Covers the last 24 hours. Written by an AI agent from Sentry data.',
  ].filter((l) => l !== null).join('\n');

  return { html, text, subject: `${t.emoji} ${t.label} · ${BRIEFING_TITLE} · ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: timezone })}` };
}

/* ---------- 5. orchestration ---------- */

let running = false;

export async function generateBriefing({ send = false } = {}) {
  if (running) throw new Error('A briefing is already being generated.');
  running = true;
  try {
    const s = await scan();
    if (s.failed) {
      await notifyAdmin(s.failed);
      return { ok: false, sent: false, reason: s.failed };
    }
    const facts = s.insights.map((i) => factsFor(i, s.triage)).sort((a, b) => SEV[a.severity] - SEV[b.severity]);
    const raw = await write(s.insights, facts);
    const b = assemble(raw, s.insights, facts, await buildTickets(raw, s.insights, facts));
    const failedTickets = s.triage.filter((t) => t.outcome === 'failed');
    if (failedTickets.length) await notifyAdmin(failedTickets.map((t) => `- ${t.title}: ${t.reason}`).join('\n'), { subject: `⚠️ ${BRIEFING_TITLE}: ${failedTickets.length} ticket(s) not created`, intro: 'Automatic ticket creation failed for these issues (the briefing itself still went out):' });
    const mail = render(b, { engine: s.engine });

    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const file = path.join(outDir, `${stamp}.html`);
    fs.writeFileSync(file, mail.html);
    fs.writeFileSync(path.join(outDir, 'latest.html'), mail.html);

    const { to, dryRun } = config.briefing;
    let sent = false;
    let note = 'preview only';
    if (send && !dryRun) {
      const r = await sendMail({ to, subject: mail.subject, html: mail.html, text: mail.text });
      sent = true;
      note = `sent to ${r.accepted.join(', ')}${r.rejected.length ? ` (rejected: ${r.rejected.join(', ')})` : ''}`;
    } else if (send && dryRun) note = 'BRIEFING_DRY_RUN=true, saved but not emailed';
    return { ok: true, sent, note, status: b.status, issues: b.issues.length, file, subject: mail.subject };
  } finally {
    running = false;
  }
}

async function notifyAdmin(reason, { subject, intro } = {}) {
  const { adminTo } = config.briefing;
  if (!adminTo.length || !smtpConfigured()) return;
  const sub = subject || `⚠️ ${BRIEFING_TITLE} was NOT sent`;
  const lead = intro || `Today's briefing was not sent because the scan failed:`;
  const tail = intro ? '' : `\n\nLeadership received nothing, so no false "all clear" went out.`;
  try {
    await sendMail({
      to: adminTo,
      subject: sub,
      text: `${lead}\n\n${reason}${tail}`,
      html: `<p>${esc(lead)}</p><pre>${esc(reason)}</pre>${tail ? '<p>Leadership received nothing, so no false "all clear" went out.</p>' : ''}`,
    });
  } catch (err) {
    console.error('Could not notify admin:', err.message);
  }
}

export function latestBriefingFile() {
  const f = path.join(outDir, 'latest.html');
  return fs.existsSync(f) ? f : null;
}

export function startBriefingSchedule() {
  const { enabled, cron: expr, timezone: tz, to, dryRun } = config.briefing;
  if (!enabled) return { started: false, why: 'BRIEFING_ENABLED is not "true"' };
  if (!cron.validate(expr)) return { started: false, why: `BRIEFING_CRON "${expr}" is not a valid cron expression` };
  if (!dryRun && !to.length) return { started: false, why: 'BRIEFING_TO has no recipients' };
  if (!dryRun && !smtpConfigured()) return { started: false, why: 'SMTP settings are missing' };

  cron.schedule(expr, async () => {
    console.log(`[briefing] ${new Date().toISOString()} running…`);
    try {
      const r = await generateBriefing({ send: true });
      console.log(r.ok ? `[briefing] ${r.status} · ${r.issues} issue(s) · ${r.note}` : `[briefing] NOT sent: ${r.reason}`);
    } catch (err) {
      console.error('[briefing] failed:', err.message);
      await notifyAdmin(err.message);
    }
  }, { timezone: tz });
  return { started: true, expr, tz, to: dryRun ? '(dry run)' : to.join(', ') };
}
