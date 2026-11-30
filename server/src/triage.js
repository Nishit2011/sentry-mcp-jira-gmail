// Ticket policy + automatic creation
// ─────────────────────────────────────────────────────────────
// The agent (Claude) judges severity and proposes a ticket type:
//   bug        cause is understood well enough to fix
//   discovery  impact is real, cause unknown → a time-boxed investigation ticket
//   none       noise, low impact, or already ticketed
// This module is the guardrail around that judgement. Code, not the model, enforces
// the severity floors, the per-run cap and de-duplication, so a hallucinating run
// cannot flood Jira.

import { config } from './config.js';
import { store } from './store.js';
import { createTicket, searchTickets } from './jira.js';

const RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const PRIORITY = { critical: 'Highest', high: 'High', medium: 'Medium', low: 'Low' };
const meets = (sev, floor) => (RANK[sev] ?? 9) <= (RANK[floor] ?? 9);

/** What should happen to this insight? Returns { type, reason } where type is bug | discovery | none. */
export function decide(insight) {
  const { bugMinSeverity, discoveryMinSeverity } = config.triage;
  if (insight.status !== 'open') return { type: 'none', reason: `status is ${insight.status}` };
  if (insight.ticketKey || insight.existingTicket) return { type: 'none', reason: 'already has a ticket' };
  if (insight.category === 'noise') return { type: 'none', reason: 'classified as noise' };
  if (!insight.ticket?.summary || !insight.ticket?.description) return { type: 'none', reason: 'no ticket draft' };
  if (!insight.evidence?.length) return { type: 'none', reason: 'no evidence recorded' };

  const proposed = insight.ticketType || (insight.ticketRecommended ? 'bug' : 'none');
  if (proposed === 'none') return { type: 'none', reason: 'agent judged no ticket needed' };

  if (proposed === 'bug' && meets(insight.severity, bugMinSeverity)) return { type: 'bug', reason: `${insight.severity} severity bug` };
  // A bug that is not severe enough for a bug ticket, or a discovery proposal, becomes a discovery ticket if it clears that floor.
  if (meets(insight.severity, discoveryMinSeverity)) return { type: 'discovery', reason: proposed === 'bug' ? `below the ${bugMinSeverity} bug threshold, filed as discovery` : `${insight.severity} severity, cause not yet understood` };
  return { type: 'none', reason: `${insight.severity} severity is below the ticket threshold` };
}

/** Shape the agent's draft for the chosen ticket type. */
function draftFor(insight, type) {
  const d = { ...insight.ticket };
  d.priority = d.priority || PRIORITY[insight.severity] || 'Medium';
  d.labels = [...new Set([...(d.labels || []), `severity-${insight.severity}`])];
  if (type === 'discovery') {
    d.summary = d.summary.startsWith('[Discovery]') ? d.summary : `[Discovery] ${d.summary}`;
    d.labels.push('sentry-discovery');
    d.issueType = config.jira.discoveryIssueType;
  } else {
    d.labels.push('sentry-bug');
  }
  d.description = `${d.description.trim()}\n\n## Triage\n- Severity: ${insight.severity}${insight.severityRationale ? ` (${insight.severityRationale})` : ''}\n- Ticket type: ${type}\n- Confidence in cause: ${insight.confidence}`;
  return d;
}

/** Create the ticket, record it, link it to the insight. Used by both the human route and the autopilot. */
export async function fileTicket(insight, { type = 'bug', auto = false, draft } = {}) {
  const d = draft || draftFor(insight, type);
  const created = await createTicket({ ...d, sentryIssues: insight.sentryIssues, issueType: d.issueType });
  const ticket = store.addTicket({
    key: created.key, url: created.url, summary: d.summary, priority: d.priority,
    labels: created.labels, sentryIssues: insight.sentryIssues, insightId: insight.id,
    createdAt: new Date().toISOString(), mock: !!created.mock, status: 'To Do',
    type, auto, severity: insight.severity, via: created.via, blurb: insight.summary,
  });
  const updated = store.updateInsight(insight.id, { status: 'ticketed', ticketKey: created.key, ticketUrl: created.url, ticketType: type, ticketAuto: auto, ticketError: undefined, ticket: d });
  return { ticket, insight: updated };
}

/**
 * Autopilot: after a scan, file tickets for the insights that warrant one.
 * Returns [{ insightId, outcome: 'created'|'skipped'|'failed', ... }] for every insight considered.
 */
export async function autoCreateTickets(insights, emit = () => {}) {
  const results = [];
  const fresh = insights.map((i) => store.findInsight(i.id) || i);
  const plan = fresh
    .map((i) => ({ insight: i, ...decide(i) }))
    .sort((a, b) => RANK[a.insight.severity] - RANK[b.insight.severity]);

  let created = 0;
  for (const p of plan) {
    const base = { insightId: p.insight.id, title: p.insight.title, severity: p.insight.severity };
    if (p.type === 'none') { results.push({ ...base, outcome: 'skipped', reason: p.reason }); continue; }
    if (created >= config.triage.maxPerRun) { results.push({ ...base, outcome: 'skipped', reason: `per-run cap of ${config.triage.maxPerRun} reached` }); continue; }
    try {
      // Last line of defence against duplicates: Jira itself (a ticket may exist that our store doesn't know about).
      const dupe = (await Promise.all(p.insight.sentryIssues.map((s) => searchTickets(s).catch(() => [])))).flat()[0];
      if (dupe) {
        store.updateInsight(p.insight.id, { existingTicket: dupe.key });
        results.push({ ...base, outcome: 'skipped', reason: `Jira already has ${dupe.key}`, ticket: dupe.key });
        continue;
      }
      const { ticket } = await fileTicket(p.insight, { type: p.type, auto: true });
      created++;
      results.push({ ...base, outcome: 'created', type: p.type, ticket: ticket.key, url: ticket.url, reason: p.reason });
      emit({ type: 'ticket_created', ticket });
    } catch (err) {
      store.updateInsight(p.insight.id, { ticketError: err.message });
      results.push({ ...base, outcome: 'failed', type: p.type, reason: err.message });
      emit({ type: 'ticket_failed', insightId: p.insight.id, message: err.message });
    }
  }
  return results;
}
