import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';
import { config, modes } from './config.js';
import * as sentry from './sentry.js';
import { searchTickets } from './jira.js';
import { store } from './store.js';
import { listMcpTools, callMcpTool } from './sentryMcp.js';
import { atlassianOn, listAtlassianAgentTools, callAtlassian, resolveCloudId, atlassianStatus } from './atlassianMcp.js';
import { autoCreateTickets, decide } from './triage.js';
import { frequencyOf, ticketDecisionText } from './insightFacts.js';

/* =====================================================================
   1. TOOLS — what the agent can do. It decides which to call and when.
      Sentry tools come from the Sentry MCP server (MCP_MODE=remote|stdio)
      or, with MCP off, from the REST-backed tools below.
   ===================================================================== */

const restSentryTools = [
  {
    name: 'list_projects',
    description: 'List the Sentry projects in the organization (slug, platform).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'list_releases',
    description: 'List the most recent releases (newest first) with creation time and count of new issues introduced. Use to find what shipped recently.',
    input_schema: {
      type: 'object',
      properties: { project: { type: 'string', description: 'Project slug (optional)' }, limit: { type: 'integer', default: 5 } },
    },
  },
  {
    name: 'list_issues',
    description:
      'List unresolved Sentry issues with events, users affected, substatus (new / regressed / escalating / ongoing), first/last seen and a 14-day daily event trend (oldest first). Use different sort orders to find different kinds of problems.',
    input_schema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project slug (optional; omit for all projects)' },
        query: { type: 'string', description: 'Sentry search syntax, default "is:unresolved". e.g. "is:unresolved release:storefront@1.5.0", "is:unresolved level:fatal", or free text.' },
        statsPeriod: { type: 'string', enum: ['24h', '7d', '14d'], default: '14d' },
        sort: { type: 'string', enum: ['freq', 'user', 'new', 'date', 'trends'], default: 'freq', description: 'freq=most events, user=most users, new=recently first seen, trends=rising' },
        limit: { type: 'integer', default: 15 },
      },
    },
  },
  {
    name: 'get_issue_details',
    description: 'Get one issue in detail: counts, first/last release it appeared in, metadata, trend.',
    input_schema: { type: 'object', properties: { issue_id: { type: 'string', description: 'Numeric id or short id like PROJ-1A' } }, required: ['issue_id'] },
  },
  {
    name: 'get_latest_event',
    description: 'Get the latest event of an issue: exception, in-app stack frames WITH surrounding source code lines, breadcrumbs (what the user/server did just before), tags and request.',
    input_schema: { type: 'object', properties: { issue_id: { type: 'string' } }, required: ['issue_id'] },
  },
  {
    name: 'get_tag_distribution',
    description: 'How an issue\'s events split across values of one tag, e.g. "release" (confirm a release regression), "browser", "url", "environment", "transaction".',
    input_schema: { type: 'object', properties: { issue_id: { type: 'string' }, key: { type: 'string' } }, required: ['issue_id', 'key'] },
  },
];

const appTools = [
  {
    name: 'search_jira_tickets',
    description: 'Search Jira for existing tickets mentioning a Sentry short id or phrase. Always call this before recommending a new ticket, to avoid duplicates.',
    input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'record_insight',
    description:
      'Record one finished insight for the engineering team, with an optional Jira ticket draft. Only call after investigating the issue(s) with the tools above. A human reviews every ticket before it is created.',
    input_schema: {
      type: 'object',
      required: ['title', 'plain', 'category', 'severity', 'severityRationale', 'confidence', 'sentryIssues', 'summary', 'impact', 'evidence', 'rootCauseHypothesis', 'recommendedAction', 'ticketType'],
      properties: {
        title: { type: 'string', description: 'One line, specific: what broke and where' },
        plain: {
          type: 'object',
          description: 'The insight card, written so a non-technical manager understands it AND an engineer still gets the technical essence. Follow the writing rules in your instructions.',
          required: ['issue', 'issueTech', 'rootCause', 'rootCauseTech', 'rootCauseStatus', 'checks'],
          properties: {
            issue: { type: 'string', description: 'What is happening, in 1-2 plain sentences: which page or feature, what the customer experiences. No jargon.' },
            issueTech: { type: 'string', description: 'The same thing in technical shorthand, one line: error type + where. e.g. "TypeError: failureFn is not a function in useApi.js (payment step)"' },
            rootCause: { type: 'string', description: 'Why it happens, in 1-2 plain sentences. If unknown, say what is suspected and what is not yet known.' },
            rootCauseTech: { type: 'string', description: 'The cause in technical shorthand, one line, naming the file/function/release/service you saw.' },
            rootCauseStatus: { type: 'string', enum: ['confirmed', 'likely', 'unknown'], description: 'confirmed = seen directly in code/stack/tags; likely = strong evidence; unknown = not yet determined' },
            checks: {
              type: 'array',
              minItems: 2,
              maxItems: 4,
              description: 'What should be checked next, in order. Each step has a plain sentence and a technical pointer.',
              items: {
                type: 'object',
                required: ['step', 'detail'],
                properties: {
                  step: { type: 'string', description: 'Plain instruction, e.g. "Check whether the payment error handler was removed in the latest release"' },
                  detail: { type: 'string', description: 'Technical pointer, e.g. "git diff 1.4.2..1.5.0 -- src/hooks/useApi.js"' },
                },
              },
            },
          },
        },
        category: { type: 'string', enum: ['release_regression', 'new_issue', 'spike', 'recurring_regression', 'infrastructure', 'third_party', 'noise', 'other'] },
        severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'], description: 'Use the severity rubric in your instructions' },
        severityRationale: { type: 'string', description: 'One sentence: which rubric facts (users, flow, trend, release) justify this severity' },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: 'How sure you are of the root cause' },
        sentryIssues: { type: 'array', items: { type: 'string' }, description: 'Short ids of the Sentry issues covered (group issues with one root cause)' },
        summary: { type: 'string', description: '2-3 sentences, plain language' },
        impact: { type: 'string', description: 'Events, users, affected flow (e.g. checkout), since when' },
        evidence: { type: 'array', items: { type: 'string' }, description: 'Facts from tool results, with numbers' },
        rootCauseHypothesis: { type: 'string' },
        recommendedAction: { type: 'string' },
        ticketType: { type: 'string', enum: ['bug', 'discovery', 'none'], description: 'bug = cause understood, fixable now. discovery = impact is real but cause unknown, needs investigation. none = noise, low impact, or already ticketed.' },
        existingTicket: { type: 'string', description: 'Jira key if a ticket already exists (then ticketType must be none)' },
        ticket: {
          type: 'object',
          description: 'Required when ticketType is bug or discovery',
          properties: {
            summary: { type: 'string', description: 'Jira summary, <= 120 chars' },
            priority: { type: 'string', enum: ['Highest', 'High', 'Medium', 'Low'] },
            labels: { type: 'array', items: { type: 'string' } },
            description: { type: 'string', description: 'bug: Markdown with ## Summary, ## Impact, ## Evidence, ## Suspected root cause, ## Suggested fix, ## Acceptance criteria. discovery: ## Summary, ## Impact, ## What we know, ## What we do not know, ## Investigation tasks, ## Done when (a decision: fix, monitor or close).' },
          },
          required: ['summary', 'priority', 'description'],
        },
      },
    },
  },
];

/* =====================================================================
   2. PLAYBOOK — how a good on-call engineer investigates.
   ===================================================================== */

const PLAYBOOK = `You are a senior production-reliability engineer investigating a Sentry organization.
Your job: find the problems that matter, understand them, and hand the team clear insights and ticket drafts.

How to work:
1. Orient: check recent releases and the issue list. Look at the list more than one way (by events, by users, newest, trending) because each surfaces different problems.
2. Triage: decide which issues deserve investigation. Weigh users affected, critical flows (checkout, payment, login, add to bag), new or regressed issues after a release, rising trends, unhandled and fatal errors. High volume alone is not importance — known browser noise can be high volume and harmless.
3. Investigate before concluding: for each important issue, read the latest event (stack trace, the source lines shown, breadcrumbs). When a release could be involved, check the "release" tag distribution to confirm or rule it out. Remember users with open tabs keep running old JavaScript after a deploy, so old releases can still produce errors.
4. Group issues that share one root cause into one insight.
5. Before proposing a ticket, search Jira for the issue's short id. If a ticket exists, record existingTicket and set ticketType to "none".
6. Record each insight with record_insight. Evidence must quote numbers and facts from tool results. Never invent code, numbers or causes. If the data does not support a cause, say so and lower confidence.
7. Noise worth filtering (e.g. benign browser warnings) can be recorded as category "noise", severity low, with a ticket only if it hides real signal.

Severity rubric (judge each insight by these facts, and say which ones in severityRationale):
- critical: checkout, payment, login or Add to Bag is failing or degraded; or a site-wide / fatal failure; or a large share of active users is affected and it is not shrinking.
- high: a customer-facing feature fails for a meaningful number of users; or a new or regressed issue after a recent release; or an issue that is clearly growing fast.
- medium: limited users, stable trend, non-critical flow; or impact is plausible but unproven.
- low: cosmetic, third-party or browser noise, already-known and shrinking, or no customer impact.
Never raise severity because of event volume alone, and never lower it for a critical flow because the count is small.

Ticket type (this decides what the app files automatically, so be honest):
- bug: you read the stack trace and source, and you can name the code location and a concrete fix. Confidence is high or medium.
- discovery: the impact is real (medium or above) but the cause is unclear, evidence conflicts, or it needs a wider investigation. File it as a time-boxed investigation, not a guess dressed up as a bug.
- none: noise, low severity, or an existing ticket covers it.
When Confluence tools are available, search for a runbook or past write-up for the failing area or error and link what you find in the ticket draft (and use it in your reasoning).

Writing the insight card (record_insight.plain). Two readers: a non-technical manager and the engineer who will fix it.
- Plain fields (issue, rootCause, checks[].step): short everyday sentences. Name the page or feature and what the customer sees or cannot do. Explain technical ideas by what they do, e.g. "the page is calling a piece of code that no longer exists" rather than "undefined is not a function". No acronyms unless explained.
- Tech fields (issueTech, rootCauseTech, checks[].detail): keep the precise names (error type, file, function, release, endpoint, query) so an engineer can act without opening Sentry first.
- Be honest about certainty. If the cause is not proven, set rootCauseStatus to "likely" or "unknown" and say what is still unknown. Never fill a gap with a guess presented as fact.
- Do not put counts or frequencies in these fields; the app adds exact numbers from Sentry itself.
Example:
  issue: "Some shoppers get stuck on the payment step: when their card is declined, the page freezes instead of showing a message."
  issueTech: "TypeError: failureFn is not a function, useApi.js:42 (checkout/payment)"
  rootCause: "A recent update removed the piece of code that handles failed payments, so the page has nothing to run when a payment fails."
  rootCauseTech: "failureFn callback dropped from useApi() in release storefront@1.5.0; 98% of events on 1.5.0"
  rootCauseStatus: "confirmed"
  checks: [{ step: "Confirm the failure handler was removed in the latest release", detail: "diff storefront@1.4.2..1.5.0 -- src/hooks/useApi.js" }, { step: "Check whether shoppers on the app are affected too", detail: "tag distribution: os/browser, platform" }]

Ticket drafts: write for the developer who will pick it up. Concrete, short, with the file and function names you saw, a suggested fix, and acceptance criteria (including a regression test).

Budget: be efficient. In a scan, investigate at most about 6 issues and record 3-6 insights. Finish with a short plain-text wrap-up (3-5 lines) of what you found.`;

const ATLASSIAN_ADDENDUM = (cloudId) => `

You are also connected to Atlassian (Jira + Confluence), read-only. Atlassian site cloudId: ${cloudId}. Pass it as cloudId to every Atlassian tool.
- searchConfluenceUsingCql: look for runbooks and earlier write-ups. Example cql: text ~ "checkout" AND type = page. Cite page titles and URLs you actually found; if nothing relevant exists, say so.
- getJiraIssue: read an existing ticket when search_jira_tickets finds one.`;

const MCP_ADDENDUM = (org) => `

You are connected to the Sentry MCP server. Its tools are your view into Sentry; read their descriptions to pick the right one.
- Organization slug: ${org || '(unknown: call the organizations tool first)'}. Pass it (and regionUrl, when a tool returns one) wherever a tool asks for them.
- Typical path: find releases and issues → get issue details (includes the stack trace) → check tag values such as "release" to confirm a regression → Seer analysis only if that tool is available and the root cause is unclear.
- In record_insight, sentryIssues must be Sentry short ids such as PROJ-1A, exactly as the tools show them.
- Prefer Sentry search syntax in queries (e.g. "is:unresolved", "is:unresolved release:latest", "level:fatal"). Natural-language queries may need an extra AI provider on the server; if one fails, retry with search syntax.`;

let lastToolset = { mcp: false, names: [] };

async function atlassianToolset() {
  if (!atlassianOn()) return { tools: [], names: new Set(), addendum: '' };
  try {
    const tools = await listAtlassianAgentTools();
    if (!tools.length) return { tools: [], names: new Set(), addendum: '' };
    return { tools, names: new Set(tools.map((t) => t.name)), addendum: ATLASSIAN_ADDENDUM(await resolveCloudId()) };
  } catch (err) {
    // Jira/Confluence context is a bonus; never block the scan on it.
    console.warn(`[atlassian] tools unavailable: ${err.message}`);
    return { tools: [], names: new Set(), addendum: '' };
  }
}

async function getToolset() {
  const atl = await atlassianToolset();
  let sentryTools = restSentryTools;
  let mcpNames = new Set();
  let system = PLAYBOOK;
  if (modes.mcp !== 'off') {
    const taken = new Set([...appTools, ...atl.tools].map((t) => t.name));
    sentryTools = (await listMcpTools()).filter((t) => !taken.has(t.name));
    mcpNames = new Set(sentryTools.map((t) => t.name));
    system += MCP_ADDENDUM(config.sentry.org);
  }
  lastToolset = { mcp: modes.mcp !== 'off', names: sentryTools.map((t) => t.name) };
  return {
    tools: [...sentryTools, ...atl.tools, ...appTools],
    mcpNames,
    atlassianNames: atl.names,
    system: system + atl.addendum,
  };
}

/* =====================================================================
   3. TOOL EXECUTION
   ===================================================================== */

async function enrichIssues(shortIds) {
  const out = [];
  for (const s of shortIds || []) {
    try {
      const i = await sentry.getIssue(s);
      out.push({ shortId: i.shortId, id: i.id, title: i.title, project: i.project, events: i.events, users: i.users, trend: i.dailyTrend14d, substatus: i.substatus, permalink: i.permalink, level: i.level, firstSeen: i.firstSeen, lastSeen: i.lastSeen });
    } catch {
      out.push({ shortId: s });
    }
  }
  return out;
}

function plainBlock(insight) {
  const p = insight.plain;
  if (!p) return '';
  const status = { confirmed: 'confirmed', likely: 'likely, not yet proven', unknown: 'not yet known' }[p.rootCauseStatus] || p.rootCauseStatus;
  return [
    '## In plain words',
    `**What is happening:** ${p.issue}`,
    `\`${p.issueTech}\``,
    '',
    `**Why (${status}):** ${p.rootCause}`,
    `\`${p.rootCauseTech}\``,
    '',
    `**How often:** ${insight.frequency?.text || 'see Sentry'}`,
    '',
    '**What to check:**',
    ...(p.checks || []).map((c) => `- ${c.step}: \`${c.detail}\``),
    '',
  ].join('\n');
}

function withSentryLinks(description, issues) {
  const links = issues.filter((i) => i.permalink).map((i) => `- ${i.shortId}: ${i.permalink}`).join('\n');
  if (!links || description.includes('## Sentry')) return description;
  return `${description.trim()}\n\n## Sentry issues\n${links}\n\n_Drafted by Sentry Insights agent; reviewed by a human before creation._`;
}

async function recordInsight(input, runId) {
  const issues = await enrichIssues(input.sentryIssues);
  const already = issues.map((i) => store.ticketForIssue(i.shortId)).find(Boolean);

  const ticketType = input.existingTicket || already ? 'none' : input.ticketType || (input.ticketRecommended ? 'bug' : 'none');
  const insight = {
    ...input,
    ticketType,
    ticketRecommended: ticketType !== 'none',
    issues,
    existingTicket: input.existingTicket || already?.key,
    runId,
    updatedAt: new Date().toISOString(),
  };
  // Numbers and the ticket decision come from code, not from the model's prose.
  insight.frequency = frequencyOf(insight);
  if (insight.plain && !insight.summary) insight.summary = insight.plain.issue;
  if (input.ticket) {
    const body = input.ticket.description || '';
    insight.ticket = { ...input.ticket, description: withSentryLinks(body.includes('## In plain words') ? body : `${plainBlock(insight)}\n${body}`, issues) };
  }
  insight.ticketDecision = ticketDecisionText(decide({ ...insight, status: 'open' }), insight);

  // One open insight per primary Sentry issue: a re-scan refreshes it rather than duplicating it.
  const primary = input.sentryIssues?.[0];
  const existing = store.get().insights.find((x) => x.status === 'open' && x.sentryIssues?.[0] === primary);
  if (existing) return store.updateInsight(existing.id, insight);

  return store.addInsight({ id: crypto.randomUUID(), status: 'open', createdAt: insight.updatedAt, ...insight });
}

async function runTool(name, input, runId, mcpNames = new Set(), atlassianNames = new Set()) {
  if (mcpNames.has(name)) return callMcpTool(name, input); // Sentry MCP returns markdown text
  if (atlassianNames.has(name)) return callAtlassian(name, input);
  switch (name) {
    case 'list_projects': return sentry.listProjects();
    case 'list_releases': return sentry.listReleases(input);
    case 'list_issues': return sentry.listIssues(input);
    case 'get_issue_details': return sentry.getIssue(input.issue_id);
    case 'get_latest_event': return sentry.getLatestEvent(input.issue_id);
    case 'get_tag_distribution': return sentry.getTagDistribution(input.issue_id, input.key);
    case 'search_jira_tickets': return searchTickets(input.text);
    case 'record_insight': {
      const saved = await recordInsight(input, runId);
      return { ok: true, insightId: saved.id, _insight: saved };
    }
    default: throw new Error(`Unknown tool ${name}`);
  }
}

function brief(name, result) {
  if (typeof result === 'string') {
    const line = result.split('\n').map((l) => l.replace(/^[#>*\s-]+/, '').trim()).find(Boolean) || 'ok';
    return `${line.slice(0, 90)}${line.length > 90 ? '…' : ''} (${result.length.toLocaleString()} chars)`;
  }
  if (Array.isArray(result)) return `${result.length} result(s)`;
  if (name === 'get_latest_event') return `${result.exceptions?.[0]?.type || 'event'} · ${result.exceptions?.[0]?.frames?.length || 0} frames`;
  if (name === 'get_tag_distribution') return result.topValues?.map((v) => `${v.value}: ${v.count}`).slice(0, 3).join(', ') || 'no values';
  if (name === 'get_issue_details') return `${result.shortId}: ${result.events} events, ${result.users} users`;
  if (name === 'record_insight') return 'insight saved';
  return 'ok';
}

/* =====================================================================
   4. THE AGENT LOOP (Claude)
   ===================================================================== */

async function runClaudeAgent({ task, runId, emit, signal }) {
  const client = new Anthropic({ apiKey: config.anthropic.apiKey });
  const toolset = await getToolset();
  const { mcpNames, atlassianNames } = toolset;
  // Prompt caching: tool definitions + playbook are identical on every step, so mark
  // them cacheable. Later steps then pay a fraction of the input cost for them.
  const tools = toolset.tools.map((t, i, all) => (i === all.length - 1 ? { ...t, cache_control: { type: 'ephemeral' } } : t));
  const system = [{ type: 'text', text: toolset.system, cache_control: { type: 'ephemeral' } }];
  emit({ type: 'text', text: mcpNames.size ? `Connected to Sentry MCP (${modes.mcp}) · ${mcpNames.size} Sentry tools available.` : 'Using built-in Sentry REST tools.' });
  if (atlassianNames.size) emit({ type: 'text', text: `Connected to Atlassian MCP · ${atlassianNames.size} Jira/Confluence lookup tools available.` });
  const messages = [{ role: 'user', content: task }];
  let finalText = '';

  for (let step = 1; step <= config.anthropic.maxSteps; step++) {
    if (signal?.aborted) throw new Error('Run cancelled');
    emit({ type: 'step', step });

    const res = await client.messages.create({
      model: config.anthropic.model,
      max_tokens: 4096,
      system,
      tools,
      messages,
    });

    messages.push({ role: 'assistant', content: res.content });

    for (const block of res.content) {
      if (block.type === 'text' && block.text.trim()) {
        finalText = block.text;
        emit({ type: 'text', text: block.text });
      }
    }

    const calls = res.content.filter((b) => b.type === 'tool_use');
    if (res.stop_reason !== 'tool_use' || calls.length === 0) break;

    const results = [];
    for (const call of calls) {
      emit({ type: 'tool_call', id: call.id, name: call.name, input: call.input });
      try {
        const out = await runTool(call.name, call.input, runId, mcpNames, atlassianNames);
        if (out?._insight) emit({ type: 'insight', insight: out._insight });
        emit({ type: 'tool_result', id: call.id, name: call.name, summary: brief(call.name, out), mcp: mcpNames.has(call.name) || atlassianNames.has(call.name) });
        let content;
        if (typeof out === 'string') content = out;
        else if (Array.isArray(out)) content = JSON.stringify(out);
        else { const { _insight, ...forModel } = out || {}; content = JSON.stringify(forModel); }
        results.push({ type: 'tool_result', tool_use_id: call.id, content: content.slice(0, 16000) });
      } catch (err) {
        const msg = err.message.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
        emit({ type: 'tool_result', id: call.id, name: call.name, summary: `error: ${msg.slice(0, 160)}`, error: true, mcp: mcpNames.has(call.name) || atlassianNames.has(call.name) });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: `Error: ${err.message}`, is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });

    if (step === config.anthropic.maxSteps) {
      emit({ type: 'text', text: '(Stopped: step budget reached. Increase AGENT_MAX_STEPS to let it dig deeper.)' });
    }
  }
  return finalText;
}

/* =====================================================================
   5. DEMO AGENT — runs without an Anthropic key so you can try the UI.
      It calls the same tools in a fixed order; its write-ups are templates,
      not real reasoning. Add ANTHROPIC_API_KEY for the real agent.
   ===================================================================== */

async function runDemoAgent({ project, runId, emit }) {
  const call = async (name, input) => {
    const id = crypto.randomUUID();
    emit({ type: 'tool_call', id, name, input });
    const out = await runTool(name, input, runId);
    if (out?._insight) emit({ type: 'insight', insight: out._insight });
    emit({ type: 'tool_result', id, name, summary: brief(name, out) });
    await new Promise((r) => setTimeout(r, 250));
    return out;
  };

  emit({ type: 'text', text: 'Demo agent (no ANTHROPIC_API_KEY set): following a fixed script so you can see the flow.' });
  const releases = await call('list_releases', { project, limit: 5 });
  const byUsers = await call('list_issues', { project, sort: 'user', limit: 10 });
  const byNew = await call('list_issues', { project, sort: 'new', limit: 10 });

  const seen = new Map();
  [...byNew, ...byUsers].forEach((i) => seen.set(i.shortId, i));
  const candidates = [...seen.values()]
    .filter((i) => i.level !== 'warning')
    .sort((a, b) => b.users - a.users || b.events - a.events)
    .slice(0, 4);

  for (const issue of candidates) {
    const ev = await call('get_latest_event', { issue_id: issue.shortId });
    const rel = await call('get_tag_distribution', { issue_id: issue.shortId, key: 'release' });
    const existing = await call('search_jira_tickets', { text: issue.shortId });
    const frame = ev.exceptions?.[0]?.frames?.at(-1);
    const topRelease = rel.topValues?.[0];
    const newest = releases.find((r) => issue.project && r.version.startsWith(issue.project.split('-')[0]));
    const severity = issue.users > 1000 || issue.level === 'fatal' ? 'critical' : issue.users > 300 ? 'high' : 'medium';
    const where = frame ? `${frame.file} → ${frame.function}()` : issue.culprit;

    await call('record_insight', {
      title: `${issue.title} in ${where}`,
      category: issue.substatus === 'regressed' ? 'recurring_regression' : issue.substatus === 'new' ? 'new_issue' : issue.substatus === 'escalating' ? 'spike' : 'other',
      severity,
      confidence: 'low',
      sentryIssues: [issue.shortId],
      summary: `${issue.title} (${issue.substatus}) in ${issue.project}.`,
      impact: `${issue.events} events, ${issue.users} users; first seen ${issue.firstSeen}.`,
      evidence: [
        `Top release: ${topRelease ? `${topRelease.value} (${topRelease.count} events)` : 'unknown'}`,
        frame ? `Innermost in-app frame: ${frame.file}:${frame.line}` : 'No in-app frames',
        newest ? `Latest release: ${newest.version} at ${newest.created}` : 'No release data',
      ],
      rootCauseHypothesis: 'Demo agent does not reason about causes. Add ANTHROPIC_API_KEY for a real hypothesis.',
      recommendedAction: 'Investigate the stack frame above.',
      severityRationale: `${issue.users} users affected, level ${issue.level}`,
      plain: {
        issue: `Customers using ${issue.project} are hitting an error${frame ? ` in ${frame.function}` : ''}. (Demo agent: add ANTHROPIC_API_KEY for a real plain-language explanation.)`,
        issueTech: `${issue.title}${frame ? ` at ${frame.file}:${frame.line}` : ''}`,
        rootCause: 'Not analysed by the demo agent.',
        rootCauseTech: topRelease ? `Most events on release ${topRelease.value}` : 'No release data',
        rootCauseStatus: 'unknown',
        checks: [
          { step: 'Read the latest error and the code around it', detail: frame ? `${frame.file}:${frame.line} ${frame.function}()` : issue.culprit },
          { step: 'Check whether a recent release started it', detail: `release tag on ${issue.shortId}` },
        ],
      },
      ticketType: existing.length === 0 && severity !== 'medium' ? 'bug' : 'none',
      existingTicket: existing[0]?.key,
      ticket: {
        summary: `[${issue.shortId}] ${issue.title}`.slice(0, 120),
        priority: severity === 'critical' ? 'Highest' : severity === 'high' ? 'High' : 'Medium',
        labels: [issue.project].filter(Boolean),
        description: `## Summary\n${issue.title}\n\n## Impact\n- ${issue.events} events\n- ${issue.users} users\n\n## Evidence\n- Culprit: ${issue.culprit}\n${frame ? `\n\`\`\`\n${frame.code}\n\`\`\`` : ''}\n\n## Acceptance criteria\n- Error no longer occurs in the next release\n- Regression test added`,
      },
    });
  }
  return `Demo scan finished: ${candidates.length} issues reviewed. Add ANTHROPIC_API_KEY to get real analysis.`;
}

/* =====================================================================
   6. ENTRY POINT
   ===================================================================== */

export async function runAgent({ mode, project, statsPeriod = '14d', question, emit, signal }) {
  const runId = crypto.randomUUID();
  const scope = project ? `project "${project}"` : 'all projects';
  const task =
    mode === 'ask'
      ? `Question from the team about ${scope}: "${question}"\n\nInvestigate with the tools and answer clearly with evidence. If you find a problem worth a ticket, record it with record_insight.`
      : `Run an insight scan of ${scope} over the last ${statsPeriod}. Find the most important production problems, investigate them, and record insights with ticket drafts.`;

  const run = { id: runId, mode, project: project || null, statsPeriod, question: question || null, engine: modes.agent, startedAt: new Date().toISOString(), status: 'running', trace: [] };
  store.addRun(run);

  const trace = [];
  const insightIdsFrom = [];
  const tracedEmit = (e) => {
    if (e.type === 'insight') insightIdsFrom.push(e.insight.id);
    else trace.push(e);
    emit(e);
  };

  emit({ type: 'run', runId, engine: modes.agent, model: modes.agent === 'claude' ? config.anthropic.model : null });
  try {
    const summary =
      modes.agent === 'claude'
        ? await runClaudeAgent({ task, runId, emit: tracedEmit, signal })
        : await runDemoAgent({ project, runId, emit: tracedEmit });
    let tickets;
    if (mode !== 'ask' && config.triage.autoCreate) {
      tickets = await autoCreateTickets([...new Set(insightIdsFrom)].map((id) => ({ id })), tracedEmit);
      emit({ type: 'triage', results: tickets });
    }
    store.updateRun(runId, { status: 'done', finishedAt: new Date().toISOString(), summary, trace, tickets });
    emit({ type: 'done', runId, summary, tickets });
  } catch (err) {
    store.updateRun(runId, { status: 'error', finishedAt: new Date().toISOString(), error: err.message, trace });
    emit({ type: 'error', message: err.message });
  }
}
