// Atlassian Rovo MCP client (Jira + Confluence)
// ─────────────────────────────────────────────────────────────
// Same idea as sentryMcp.js: one shared connection to Atlassian's hosted MCP server.
// Used two ways:
//   1. The agent gets READ-ONLY Confluence/Jira lookup tools (runbooks, known issues).
//   2. The app itself calls createJiraIssue / searchJiraIssuesUsingJql to file tickets.
//      If the MCP call fails, jira.js falls back to the Jira REST API.
//
// Auth: personal API token (Basic email:token) or service-account key (Bearer).
// An Atlassian org admin must enable "API token authentication" for the Rovo MCP server.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config, modes } from './config.js';

const a = config.atlassian;

// What the agent may use while investigating. Writes are done by the app, never the model.
const AGENT_TOOLS = new Set(['searchConfluenceUsingCql', 'getConfluencePage', 'getJiraIssue']);

let client;
let connecting;
let toolNames;
let cloudIdPromise;
export const atlassianStatus = { connected: false, error: null, toolCount: 0, cloudId: null };

function authHeader() {
  return a.auth === 'bearer' ? `Bearer ${a.token}` : `Basic ${Buffer.from(`${a.email}:${a.token}`).toString('base64')}`;
}

async function getClient() {
  if (client) return client;
  connecting ||= (async () => {
    const c = new Client({ name: 'sentry-insights', version: '1.0.0' });
    try {
      await c.connect(new StreamableHTTPClientTransport(new URL(a.url), { requestInit: { headers: { Authorization: authHeader() } } }));
      client = c;
      atlassianStatus.connected = true;
      atlassianStatus.error = null;
      return c;
    } catch (err) {
      atlassianStatus.connected = false;
      atlassianStatus.error = err.message;
      throw new Error(`Could not connect to Atlassian MCP: ${err.message}`);
    } finally {
      connecting = undefined;
    }
  })();
  return connecting;
}

async function listAll() {
  if (toolNames) return toolNames;
  const { tools } = await (await getClient()).listTools();
  toolNames = new Map(tools.map((t) => [t.name, t]));
  atlassianStatus.toolCount = tools.length;
  return toolNames;
}

export async function callAtlassian(name, args = {}) {
  const c = await getClient();
  const res = await c.callTool({ name, arguments: args });
  const text = (res.content || []).map((p) => (p.type === 'text' ? p.text : `[${p.type} omitted]`)).join('\n');
  if (res.isError) throw new Error(text || `Atlassian MCP tool ${name} failed`);
  return text;
}

/** Tools handed to Claude: read-only lookups, converted to the tool-use API shape. */
export async function listAtlassianAgentTools() {
  const all = await listAll();
  return [...all.values()]
    .filter((t) => AGENT_TOOLS.has(t.name))
    .map((t) => {
      const { $schema, ...schema } = t.inputSchema || { type: 'object', properties: {} };
      return { name: t.name, description: (t.description || '').slice(0, 3000), input_schema: { type: 'object', properties: {}, ...schema } };
    });
}

export const atlassianToolNames = () => AGENT_TOOLS;

/** The site id Atlassian tools need. Taken from config, else matched against JIRA_BASE_URL. */
export function resolveCloudId() {
  if (a.cloudId) return Promise.resolve(a.cloudId);
  cloudIdPromise ||= (async () => {
    const host = config.jira.baseUrl ? new URL(config.jira.baseUrl).host : '';
    try {
      const sites = JSON.parse(await callAtlassian('getAccessibleAtlassianResources', {}));
      const match = (Array.isArray(sites) ? sites : []).find((s) => host && String(s.url || '').includes(host)) || sites?.[0];
      if (match?.id) return match.id;
    } catch { /* fall through to hostname, which the tools also accept */ }
    return host;
  })();
  return cloudIdPromise.then((id) => { atlassianStatus.cloudId = id; return id; });
}

/* ---------- app-side Jira helpers (MCP flavour) ---------- */

const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/;

export async function mcpCreateIssue({ projectKey, issueType, summary, description, labels, priority, extraFields = {} }) {
  const cloudId = await resolveCloudId();
  const additional = { labels, ...extraFields };
  if (priority) additional.priority = { name: priority };
  const text = await callAtlassian('createJiraIssue', {
    cloudId, projectKey, issueTypeName: issueType, summary, description, additional_fields: additional,
  });
  let key;
  try { key = JSON.parse(text)?.key; } catch { /* not JSON */ }
  key ||= text.match(KEY)?.[0];
  if (!key) throw new Error(`Atlassian MCP created an issue but returned no key: ${text.slice(0, 200)}`);
  return { key };
}

export async function mcpSearchJql(jql, fields = ['summary', 'status'], maxResults = 20) {
  const cloudId = await resolveCloudId();
  const text = await callAtlassian('searchJiraIssuesUsingJql', { cloudId, jql, fields, maxResults });
  try {
    const data = JSON.parse(text);
    const issues = data.issues || data.results || (Array.isArray(data) ? data : []);
    return issues.map((i) => ({ key: i.key, summary: i.fields?.summary ?? i.summary, status: i.fields?.status?.name ?? i.status }));
  } catch {
    return [...new Set(text.match(new RegExp(KEY.source, 'g')) || [])].map((key) => ({ key }));
  }
}

export async function closeAtlassian() {
  if (client) await client.close().catch(() => {});
  client = undefined;
  toolNames = undefined;
  atlassianStatus.connected = false;
}

export const atlassianOn = () => modes.atlassian === 'on';
