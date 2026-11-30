import { config, modes } from './config.js';
import { store } from './store.js';
import { atlassianOn, mcpCreateIssue, mcpSearchJql } from './atlassianMcp.js';

const { baseUrl, email, token, projectKey, issueType, setPriority } = config.jira;
const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');

async function jiraFetch(path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...opts,
    headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const hint = Object.values(body.errors || {}).some((m) => /is required/i.test(String(m)))
      ? ` | Fill required fields via JIRA_EXTRA_FIELDS in server/.env (currently: ${Object.keys(config.jira.extraFields).join(', ') || 'empty'}), then fully restart the server.`
      : '';
    const err = new Error(`Jira ${res.status}: ${JSON.stringify(body.errors || body.errorMessages || body).slice(0, 400)}${hint}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

/* ---------- Markdown -> Atlassian Document Format (headings, bullets, code, paragraphs, links) ---------- */

function inline(text) {
  const nodes = [];
  const re = /(https?:\/\/[^\s)]+)|`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push({ type: 'text', text: text.slice(last, m.index) });
    if (m[1]) nodes.push({ type: 'text', text: m[1], marks: [{ type: 'link', attrs: { href: m[1] } }] });
    if (m[2]) nodes.push({ type: 'text', text: m[2], marks: [{ type: 'code' }] });
    if (m[3]) nodes.push({ type: 'text', text: m[3], marks: [{ type: 'strong' }] });
    last = re.lastIndex;
  }
  if (last < text.length) nodes.push({ type: 'text', text: text.slice(last) });
  return nodes.length ? nodes : [{ type: 'text', text: ' ' }];
}

export function markdownToAdf(md = '') {
  const lines = md.replace(/\r/g, '').split('\n');
  const content = [];
  let list = null;
  let code = null;
  const flushList = () => { if (list) { content.push(list); list = null; } };

  for (const line of lines) {
    if (code) {
      if (line.startsWith('```')) { content.push(code); code = null; }
      else code.content[0].text += (code.content[0].text ? '\n' : '') + line;
      continue;
    }
    if (line.startsWith('```')) {
      flushList();
      code = { type: 'codeBlock', attrs: { language: line.slice(3).trim() || null }, content: [{ type: 'text', text: '' }] };
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const b = line.match(/^\s*[-*]\s+(.*)/);
    if (h) { flushList(); content.push({ type: 'heading', attrs: { level: Math.min(h[1].length + 1, 6) }, content: inline(h[2]) }); }
    else if (b) {
      list ||= { type: 'bulletList', content: [] };
      list.content.push({ type: 'listItem', content: [{ type: 'paragraph', content: inline(b[1]) }] });
    } else if (line.trim() === '') flushList();
    else { flushList(); content.push({ type: 'paragraph', content: inline(line) }); }
  }
  if (code) { if (!code.content[0].text) code.content[0].text = ' '; content.push(code); }
  flushList();
  for (const c of content) if (c.type === 'codeBlock' && !c.content[0].text) c.content[0].text = ' ';
  return { type: 'doc', version: 1, content };
}

/* ---------- search (duplicate check) ---------- */

export async function searchTickets(text) {
  if (modes.jira === 'mock') {
    const t = (text || '').toLowerCase();
    return store.get().tickets
      .filter((x) => `${x.summary} ${(x.sentryIssues || []).join(' ')} ${(x.labels || []).join(' ')}`.toLowerCase().includes(t))
      .map((x) => ({ key: x.key, summary: x.summary, status: x.status || 'To Do', url: x.url }));
  }
  const safe = String(text).replace(/["\\]/g, ' ').trim();
  const label = safe.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const jql = `project = "${projectKey}" AND (labels = "sentry-${label}" OR text ~ "\\"${safe}\\"") ORDER BY created DESC`;
  if (atlassianOn()) {
    try {
      return (await mcpSearchJql(jql)).map((i) => ({ ...i, url: `${baseUrl}/browse/${i.key}` }));
    } catch (err) {
      console.warn(`[jira] Atlassian MCP search failed, using REST: ${err.message}`);
    }
  }
  const r = await jiraFetch(`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: 'summary,status', maxResults: '10' })}`);
  return (r.issues || []).map((i) => ({
    key: i.key, summary: i.fields?.summary, status: i.fields?.status?.name, url: `${baseUrl}/browse/${i.key}`,
  }));
}

/* ---------- create ---------- */

let mockCounter = 0;

export const ticketUrl = (key) => (modes.jira === 'mock' ? `#mock-jira/${key}` : `${baseUrl}/browse/${key}`);

/** Current Jira status for a set of ticket keys (best effort; {} when unavailable). */
export async function ticketStatuses(keys) {
  const list = [...new Set(keys.filter(Boolean))];
  if (!list.length) return {};
  if (modes.jira === 'mock') {
    return Object.fromEntries(list.map((k) => [k, store.get().tickets.find((t) => t.key === k)?.status || 'To Do']));
  }
  const jql = `key in (${list.map((k) => `"${k}"`).join(',')})`;
  try {
    let rows;
    if (atlassianOn()) rows = await mcpSearchJql(jql, ['summary', 'status'], list.length).catch(() => null);
    if (!rows) {
      const r = await jiraFetch(`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: 'summary,status', maxResults: String(list.length) })}`);
      rows = (r.issues || []).map((i) => ({ key: i.key, status: i.fields?.status?.name }));
    }
    return Object.fromEntries(rows.filter((r) => r.status).map((r) => [r.key, r.status]));
  } catch {
    return {};
  }
}

export async function createTicket({ summary, description, priority, labels = [], sentryIssues = [], issueType: typeOverride }) {
  const allLabels = [...new Set(['sentry', ...labels, ...sentryIssues.map((s) => `sentry-${s.toLowerCase()}`)])]
    .map((l) => l.replace(/\s+/g, '-'));

  if (modes.jira === 'mock') {
    mockCounter = Math.max(mockCounter, store.get().tickets.filter((t) => t.key.startsWith('MOCK-')).length);
    const key = `MOCK-${++mockCounter}`;
    return { key, url: `#mock-jira/${key}`, labels: allLabels, mock: true };
  }

  const type = typeOverride || issueType;
  // Project-required custom fields (JIRA_EXTRA_FIELDS), plus discovery-only extras.
  const extra = { ...config.jira.extraFields, ...(typeOverride ? config.jira.discoveryExtraFields : {}) };

  if (atlassianOn()) {
    try {
      const { key } = await mcpCreateIssue({ projectKey, issueType: type, summary: summary.slice(0, 250), description, labels: allLabels, priority: setPriority ? priority : undefined, extraFields: extra });
      return { key, url: `${baseUrl}/browse/${key}`, labels: allLabels, via: 'atlassian-mcp' };
    } catch (err) {
      console.warn(`[jira] Atlassian MCP create failed, falling back to REST: ${err.message}`);
    }
  }

  const fields = {
    project: { key: projectKey },
    issuetype: { name: type },
    summary: summary.slice(0, 250),
    description: markdownToAdf(description),
    labels: allLabels,
    ...extra,
  };
  if (setPriority && priority) fields.priority = { name: priority };

  let created;
  try {
    created = await jiraFetch('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) });
  } catch (err) {
    // Some projects hide the priority field on the create screen; retry without it.
    if (err.status === 400 && err.body?.errors?.priority) {
      delete fields.priority;
      created = await jiraFetch('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) });
    } else throw err;
  }
  return { key: created.key, url: `${baseUrl}/browse/${created.key}`, labels: allLabels, via: 'rest' };
}

/* ---------- which fields does this project require on create? ---------- */

const STANDARD = new Set(['project', 'issuetype', 'summary', 'description', 'reporter', 'labels', 'priority']);

/** For the bug and discovery issue types: required custom fields, their allowed values, and a ready-to-paste example. */
export async function requiredFields() {
  if (modes.jira === 'mock') return { error: 'Jira is in mock mode. Fill in JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN and JIRA_PROJECT_KEY first.' };
  const list = await jiraFetch(`/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`);
  const types = list.issueTypes || list.values || [];
  const out = { project: projectKey, issueTypes: {} };
  for (const name of [...new Set([issueType, config.jira.discoveryIssueType])]) {
    const t = types.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!t) { out.issueTypes[name] = { error: `No issue type called "${name}" in project ${projectKey}. Available: ${types.map((x) => x.name).join(', ')}` }; continue; }
    const meta = await jiraFetch(`/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${t.id}?maxResults=200`);
    const fields = (meta.fields || meta.values || [])
      .filter((f) => f.required && !STANDARD.has(f.fieldId || f.key) && !f.hasDefaultValue)
      .map((f) => {
        const id = f.fieldId || f.key;
        const allowed = (f.allowedValues || []).slice(0, 500).map((v) => ({ id: v.id, label: v.value || v.name || v.title || v.key }));
        const custom = f.schema?.custom || '';
        let example = null;
        if (allowed.length) example = { [id]: { id: allowed[0].id } };
        else if (/atlassian-team/.test(custom)) example = { [id]: '<team id, a UUID>' };
        return { fieldId: id, name: f.name, type: f.schema?.type, custom: custom.split(':').pop() || undefined, allowed: allowed.length ? allowed : undefined, example };
      });
    out.issueTypes[name] = { requiredFields: fields };
  }
  return out;
}
