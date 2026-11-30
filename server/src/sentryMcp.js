// Sentry MCP client
// ─────────────────────────────────────────────────────────────
// One shared connection to the Sentry MCP server. The agent asks it which
// tools exist (listTools) and runs them (callTool), so Sentry's own tool set
// replaces the hand-written REST tools whenever MCP_MODE is remote or stdio.
//
// Web parallel: like an API client module, except the server describes its
// own endpoints at runtime instead of us hard-coding routes.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { config, modes } from './config.js';

const { token, org, host } = config.sentry;
const { skills, remoteUrl } = config.mcp;

// Belt and braces: even if someone widens MCP_SKILLS, the agent never gets tools that
// change Sentry or send data to Sentry's team.
const WRITE_TOOL = /^(update|create|delete|resolve|assign|add|remove)_|^onboarding_status_update$|^submit_feedback/;

// The Sentry MCP server exposes ~50 tools (~22k tokens of definitions, sent on every agent
// step). This curated set covers error triage. MCP_TOOLS=all exposes everything;
// MCP_TOOLS=a,b,c picks your own. Names the server doesn't offer are skipped.
const TRIAGE_TOOLS = [
  'find_organizations', 'find_projects', 'find_releases', 'get_release_details',
  'search_issues', 'get_issue_details', 'get_event_stacktrace', 'get_issue_breadcrumbs',
  'get_issue_tag_values', 'search_issue_events', 'find_related_issues', 'search_errors',
  'get_issue_activity', 'get_trace_details', 'get_sentry_resource', 'analyze_issue_with_seer',
];
const pick = (process.env.MCP_TOOLS || 'triage').trim();
const allow = pick === 'all' ? null : new Set(pick === 'triage' ? TRIAGE_TOOLS : pick.split(',').map((s) => s.trim()));

function buildTransport() {
  if (modes.mcp === 'stdio') {
    // Starts @sentry/mcp-server as a child process; talks over stdin/stdout.
    const args = ['-y', '@sentry/mcp-server@latest', `--skills=${skills}`];
    const hostname = new URL(host).host;
    if (hostname !== 'sentry.io') args.push(`--host=${hostname}`); // self-hosted / EU
    return new StdioClientTransport({
      command: process.platform === 'win32' ? 'npx.cmd' : 'npx',
      args,
      env: { ...process.env, SENTRY_ACCESS_TOKEN: token },
      stderr: 'pipe',
    });
  }

  // Remote: Sentry's hosted MCP server. Scoping the URL to the org keeps every call inside it.
  const url = new URL(`${remoteUrl}${org ? `/${org}` : ''}`);
  url.searchParams.set('skills', skills);
  return new StreamableHTTPClientTransport(url, {
    // "Sentry-Bearer" (not "Bearer") marks a raw Sentry user token rather than an OAuth token.
    requestInit: { headers: { Authorization: `Sentry-Bearer ${token}` } },
  });
}

let client;
let connecting;
let cachedTools;
export const mcpStatus = { connected: false, toolCount: 0, error: null };

async function getClient() {
  if (client) return client;
  connecting ||= (async () => {
    const c = new Client({ name: 'sentry-insights', version: '1.0.0' });
    try {
      await c.connect(buildTransport());
      client = c;
      mcpStatus.connected = true;
      mcpStatus.error = null;
      return c;
    } catch (err) {
      mcpStatus.connected = false;
      mcpStatus.error = err.message;
      throw new Error(`Could not connect to Sentry MCP (${modes.mcp}): ${err.message}`);
    } finally {
      connecting = undefined;
    }
  })();
  return connecting;
}

// MCP tool definitions converted to the shape Claude's tool-use API expects.
export async function listMcpTools() {
  if (cachedTools) return cachedTools;
  const c = await getClient();
  const { tools } = await c.listTools();
  cachedTools = tools
    .filter((t) => !WRITE_TOOL.test(t.name) && (!allow || allow.has(t.name)))
    .map((t) => {
      const { $schema, ...schema } = t.inputSchema || { type: 'object', properties: {} };
      return { name: t.name, description: (t.description || '').slice(0, 4000), input_schema: { type: 'object', properties: {}, ...schema } };
    });
  mcpStatus.toolCount = cachedTools.length;
  mcpStatus.serverToolCount = tools.length;
  return cachedTools;
}

export async function callMcpTool(name, args = {}) {
  const c = await getClient();
  const res = await c.callTool({ name, arguments: args });
  const text = (res.content || [])
    .map((part) => (part.type === 'text' ? part.text : `[${part.type} content omitted]`))
    .join('\n');
  if (res.isError) throw new Error(text || `Sentry MCP tool ${name} failed`);
  return text;
}

export async function closeMcp() {
  if (client) await client.close().catch(() => {});
  client = undefined;
  cachedTools = undefined;
  mcpStatus.connected = false;
}
