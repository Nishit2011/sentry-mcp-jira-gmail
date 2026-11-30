// Facts about an insight that code computes from Sentry numbers, never the model:
// how often it happens, whether it is growing, and (via triage.decide) whether it warrants a ticket.

const DAY = 86_400_000;

export function trendOf(insight) {
  if (insight.issues?.some((i) => i.substatus === 'new')) return 'new';
  const series = insight.issues?.[0]?.trend || [];
  if (series.length < 3) return 'steady';
  const last = series.at(-1);
  const prev = series.slice(-4, -1).reduce((a, b) => a + b, 0) / 3;
  if (prev === 0) return last > 0 ? 'new' : 'steady';
  if (last > prev * 1.5) return 'growing';
  if (last < prev * 0.67) return 'shrinking';
  return 'steady';
}

function since(iso) {
  if (!iso) return null;
  const days = Math.floor((Date.now() - Date.parse(iso)) / DAY);
  if (Number.isNaN(days)) return null;
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return `${Math.round(days / 30)} month(s) ago`;
}

const n = (x) => Math.round(x).toLocaleString('en-US');

/** How often it happens, in numbers and one plain sentence. */
export function frequencyOf(insight) {
  const issues = insight.issues || [];
  const sum = (k) => issues.reduce((s, i) => s + (Number(i[k]) || 0), 0);
  const events = sum('events') || null;
  const users = sum('users') || null;

  // Add up the daily series of every grouped Sentry issue.
  const len = Math.max(0, ...issues.map((i) => i.trend?.length || 0));
  const daily = Array.from({ length: len }, (_, d) => issues.reduce((s, i) => s + (i.trend?.[i.trend.length - len + d] || 0), 0));
  const last24h = daily.length ? daily.at(-1) : null;
  const activeDays = daily.filter((x) => x > 0);
  const perDay = activeDays.length ? activeDays.reduce((a, b) => a + b, 0) / activeDays.length : null;

  const firstSeen = issues.map((i) => i.firstSeen).filter(Boolean).sort()[0] || null;
  const lastSeen = issues.map((i) => i.lastSeen).filter(Boolean).sort().at(-1) || null;
  const trend = trendOf(insight);

  const parts = [];
  if (last24h != null) parts.push(`${n(last24h)} times in the last 24 hours`);
  else if (events) parts.push(`${n(events)} times in total`);
  if (perDay && daily.length > 1) parts.push(`about ${n(perDay)} a day on average`);
  if (users) parts.push(`${n(users)} customers affected so far`);
  if (firstSeen) parts.push(`first seen ${since(firstSeen)}`);
  const trendText = { growing: 'It is getting worse.', shrinking: 'It is easing off.', new: 'It is new.', steady: 'It is holding steady.' }[trend];

  return {
    events, users, last24h, perDay: perDay ? Math.round(perDay) : null, firstSeen, lastSeen, trend,
    text: parts.length ? `${parts.join(', ').replace(/^./, (c) => c.toUpperCase())}. ${trendText}` : 'Frequency not available from Sentry.',
  };
}

/** Turn triage.decide() output into the "should we raise a ticket?" answer shown to people. */
export function ticketDecisionText(decision, insight) {
  if (insight.ticketKey) return { answer: 'done', text: `Ticket ${insight.ticketKey} has been raised.` };
  if (insight.existingTicket) return { answer: 'no', text: `No new ticket: ${insight.existingTicket} already covers this.` };
  if (decision.type === 'bug') return { answer: 'yes', type: 'bug', text: `Yes, a bug ticket. ${cap(decision.reason)}, and the cause is understood well enough to fix.` };
  if (decision.type === 'discovery') return { answer: 'yes', type: 'discovery', text: `Yes, a discovery ticket to investigate. ${cap(decision.reason)}.` };
  return { answer: 'no', text: `No ticket. ${cap(decision.reason)}.` };
}

const cap = (s = '') => s.charAt(0).toUpperCase() + s.slice(1);
