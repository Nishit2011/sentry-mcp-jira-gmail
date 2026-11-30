import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, modes, envFile, envFileFound } from './config.js';
import { store } from './store.js';
import { runAgent } from './agent.js';
import { fileTicket } from './triage.js';
import { requiredFields } from './jira.js';
import { atlassianStatus, closeAtlassian, listAtlassianAgentTools, resolveCloudId } from './atlassianMcp.js';
import * as sentry from './sentry.js';
import { listMcpTools, mcpStatus, closeMcp } from './sentryMcp.js';
import { generateBriefing, latestBriefingFile, startBriefingSchedule } from './briefing.js';

const app = express();
app.use(express.json({ limit: '1mb' }));

const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error(err);
  res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message });
});

app.get('/api/health', (req, res) => {
  res.json({
    modes,
    model: modes.agent === 'claude' ? config.anthropic.model : null,
    sentryOrg: config.sentry.org || 'demo',
    jiraProject: config.jira.projectKey || 'MOCK',
    mcp: { mode: modes.mcp, skills: config.mcp.skills, ...mcpStatus },
    atlassian: { mode: modes.atlassian, ...atlassianStatus },
    autoTickets: config.triage.autoCreate,
  });
});

// Connects (if needed) and lists the Sentry MCP tools the agent will get.
app.get('/api/mcp/tools', wrap(async (req, res) => {
  if (modes.mcp === 'off') return res.json({ mode: 'off', tools: [] });
  const tools = await listMcpTools();
  res.json({ mode: modes.mcp, skills: config.mcp.skills, tools: tools.map((t) => ({ name: t.name, description: t.description.split('\n')[0].slice(0, 160) })) });
}));

// Which custom fields does the Jira project require on create, and what values are allowed?
app.get('/api/jira/required-fields', wrap(async (req, res) => res.json(await requiredFields())));

// Connects to Atlassian MCP and lists the Jira/Confluence tools the agent gets.
app.get('/api/atlassian/check', wrap(async (req, res) => {
  if (modes.atlassian === 'off') return res.json({ ok: false, reason: 'Atlassian MCP is off. Set ATLASSIAN_MCP=on plus JIRA_EMAIL and JIRA_API_TOKEN (or ATLASSIAN_* values).' });
  try {
    const tools = await listAtlassianAgentTools();
    res.json({ ok: true, cloudId: await resolveCloudId(), agentTools: tools.map((t) => t.name), url: config.atlassian.url });
  } catch (err) {
    const hint = /40[13]/.test(err.message) ? ' Ask your Atlassian org admin to enable API token authentication for the Rovo MCP server, and check the email + token (basic auth).' : '';
    res.json({ ok: false, reason: err.message + hint });
  }
}));

app.get('/api/projects', wrap(async (req, res) => res.json(await sentry.listProjects())));

// Why is Sentry in demo mode, and does the live connection work?
async function sentryCheck() {
  if (modes.sentry === 'mock') {
    const missing = [!config.sentry.token && 'SENTRY_AUTH_TOKEN', !config.sentry.org && 'SENTRY_ORG'].filter(Boolean);
    return { ok: false, reason: envFileFound ? `Missing in server/.env: ${missing.join(', ')}` : `No .env file at ${envFile}` };
  }
  try {
    const projects = await sentry.listProjects();
    return { ok: true, projects: projects.map((p) => p.slug) };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}
app.get('/api/sentry/check', wrap(async (req, res) => res.json(await sentryCheck())));

app.get('/api/issues/:id/event', wrap(async (req, res) => res.json(await sentry.getLatestEvent(req.params.id))));

/* ---------- agent runs, streamed to the browser as Server-Sent Events ---------- */

let running = false;

app.post('/api/agent/run', async (req, res) => {
  const { mode = 'scan', project, statsPeriod, question } = req.body || {};
  if (mode === 'ask' && !question?.trim()) return res.status(400).json({ error: 'question is required' });
  if (running) return res.status(409).json({ error: 'An agent run is already in progress' });

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const emit = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  const controller = new AbortController();
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });

  running = true;
  try {
    await runAgent({ mode, project: project || undefined, statsPeriod, question, emit, signal: controller.signal });
  } finally {
    running = false;
    res.end();
  }
});

app.get('/api/runs', (req, res) => {
  res.json(store.get().runs.map(({ trace, ...r }) => ({ ...r, steps: trace?.length || 0 })));
});
app.get('/api/runs/:id', (req, res) => {
  const run = store.get().runs.find((r) => r.id === req.params.id);
  run ? res.json(run) : res.status(404).json({ error: 'not found' });
});

/* ---------- insights ---------- */

app.get('/api/insights', (req, res) => {
  const { status } = req.query;
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  const list = store.get().insights
    .filter((i) => !status || status === 'all' || i.status === status)
    .sort((a, b) => order[a.severity] - order[b.severity] || b.updatedAt.localeCompare(a.updatedAt));
  res.json(list);
});

app.patch('/api/insights/:id', (req, res) => {
  const { status, ticket } = req.body || {};
  const patch = {};
  if (status && ['open', 'dismissed'].includes(status)) patch.status = status;
  if (ticket) patch.ticket = { ...store.findInsight(req.params.id)?.ticket, ...ticket };
  const updated = store.updateInsight(req.params.id, patch);
  updated ? res.json(updated) : res.status(404).json({ error: 'not found' });
});

/* ---------- human-approved ticket creation ---------- */

app.post('/api/insights/:id/ticket', wrap(async (req, res) => {
  const insight = store.findInsight(req.params.id);
  if (!insight) return res.status(404).json({ error: 'insight not found' });
  if (insight.ticketKey) return res.status(409).json({ error: `Already ticketed as ${insight.ticketKey}` });

  const draft = { ...insight.ticket, ...req.body };
  if (!draft.summary?.trim() || !draft.description?.trim()) return res.status(400).json({ error: 'summary and description are required' });

  const { ticket, insight: updated } = await fileTicket(insight, { type: insight.ticketType === 'discovery' ? 'discovery' : 'bug', auto: false, draft });
  res.json({ ticket, insight: updated });
}));

app.get('/api/tickets', (req, res) => res.json(store.get().tickets));

/* ---------- daily leadership briefing ---------- */

// Open this in a browser to see the last generated email.
app.get('/api/briefing/latest', (req, res) => {
  const f = latestBriefingFile();
  f ? res.sendFile(f) : res.status(404).send('No briefing generated yet. Run: npm run briefing:preview (in the server folder)');
});

// Generate now. { "send": true } also emails it to BRIEFING_TO.
app.post('/api/briefing/run', wrap(async (req, res) => {
  res.json(await generateBriefing({ send: !!req.body?.send }));
}));

/* ---------- serve the built React app in production ---------- */

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(config.port, () => {
  console.log(`Sentry Insights server on http://localhost:${config.port}`);
  console.log(`  .env:   ${envFileFound ? envFile : `NOT FOUND at ${envFile} (copy .env.example)`}`);
  console.log(`  Sentry: ${modes.sentry}${modes.sentry === 'live' ? ` (${config.sentry.org} @ ${config.sentry.host})` : ' (demo data)'}`);
  sentryCheck().then((c) =>
    console.log(c.ok ? `  Sentry: API OK · projects: ${c.projects.join(', ')}` : `  Sentry: ${c.reason}`),
  );
  console.log(`  Jira:   ${modes.jira}${modes.jira === 'live' ? ` (${config.jira.projectKey})` : ' (tickets stored locally)'}`);
  if (modes.jira === 'live') console.log(`  Jira extra fields: ${Object.keys(config.jira.extraFields).join(', ') || 'NONE (set JIRA_EXTRA_FIELDS if your project has required custom fields)'}`);
  console.log(`  Atlassian MCP: ${modes.atlassian === 'on' ? `on (${config.atlassian.url})` : 'off (Jira via REST only)'}`);
  console.log(`  Auto tickets: ${config.triage.autoCreate ? `ON · bug ≥ ${config.triage.bugMinSeverity}, discovery ≥ ${config.triage.discoveryMinSeverity}, max ${config.triage.maxPerRun}/run` : 'off (human approves every ticket)'}`);
  console.log(`  Agent:  ${modes.agent === 'claude' ? config.anthropic.model : 'demo script (no ANTHROPIC_API_KEY)'}`);
  console.log(`  MCP:    ${modes.mcp === 'off' ? 'off (agent uses built-in REST tools)' : `${modes.mcp}, skills=${config.mcp.skills}`}`);

  const sched = startBriefingSchedule();
  console.log(sched.started
    ? `  Briefing: scheduled "${sched.expr}" (${sched.tz}) → ${sched.to}`
    : `  Briefing: not scheduled (${sched.why})`);

  if (modes.mcp !== 'off') {
    listMcpTools()
      .then((t) => console.log(`  MCP:    connected · ${t.length} Sentry tools: ${t.map((x) => x.name).join(', ')}`))
      .catch((err) => console.error(`  MCP:    ${err.message}`));
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await closeAtlassian();
    await closeMcp(); // stops the stdio child process cleanly
    process.exit(0);
  });
}
