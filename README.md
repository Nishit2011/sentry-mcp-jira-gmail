# Sentry Insights

An agent-driven triage app. A Claude agent investigates your Sentry org, deciding for itself which issues, stack traces, releases and tag splits to look at. It records **insights** with **Jira ticket drafts**, and you review and approve each ticket before it is created.

```
 React (Vite) UI ──POST /api/agent/run (SSE stream)──► Express server
   │  insights · drawer · ticket editor                    │
   │                                                       ▼
   │                                           Claude agent loop (tool use)
   │                                     ┌──────────┬──────────┬─────────────┐
   │                                     ▼          ▼          ▼             ▼
   │                                Sentry API   Sentry API  Jira search   record_insight
   │                               (issues,     (events,    (duplicates)  (saved to store)
   │                                releases)    tags)
   │
   └── "Approve & create" ──POST /api/insights/:id/ticket──► Jira REST API (create issue)
```

## Run it

```bash
npm install
cp server/.env.example server/.env    # optional: works without keys in demo mode
npm run dev                           # server :4000 + UI :5173
```

Open http://localhost:5173.

With no keys, everything still runs: Sentry uses built-in demo data (a storefront that shipped a bad 1.5.0), Jira tickets are stored locally as `MOCK-n`, and a scripted **demo agent** walks the same tools. The header pills show which parts are live.

| Add to `server/.env` | Turns on |
|---|---|
| `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` (scopes: `org:read project:read event:read`) | Your real Sentry data |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` | Real Jira tickets |
| `ANTHROPIC_API_KEY` | The real Claude agent (default model `claude-sonnet-5-5`) |
| `MCP_MODE=remote` or `stdio` (needs the Sentry token above) | Agent uses the **Sentry MCP server's** tools instead of the built-in REST tools |

## Sentry MCP server

```
Agent ──► Sentry MCP server ──► Sentry
  │         remote: https://mcp.sentry.dev/mcp/<org>   (header: Sentry-Bearer <token>)
  │         stdio:  npx @sentry/mcp-server --skills=inspect   (child process)
  └──► search_jira_tickets, record_insight   (this app's own tools)
```

- **`MCP_MODE=remote`**: Sentry's hosted server, for sentry.io orgs. Nothing extra to run.
- **`MCP_MODE=stdio`**: starts `@sentry/mcp-server` locally with `npx` (first start downloads it). Use it for self-hosted Sentry, with `SENTRY_HOST` set to your instance.
- **Tools are discovered at runtime** from the server, so new Sentry MCP tools show up without code changes. `MCP_TOOLS=triage` (default) exposes a curated set of about 16 triage tools. The full server has about 50, roughly 22k tokens of definitions on every agent step. Use `MCP_TOOLS=all` or a comma-separated list to change it.
- **Read-only**: `MCP_SKILLS=inspect` exposes read tools only. The app also blocks any tool that changes Sentry or reports to Sentry's team. Add `seer` to `MCP_SKILLS` if your plan has Seer root-cause analysis.
- **`search_issues` runs its own AI step.** Over stdio it uses your `ANTHROPIC_API_KEY`, which the server child process inherits. The hosted server brings its own.
- **Prompt caching** is on for the tool definitions and the playbook, so steps after the first are cheaper.
- The UI still uses the Sentry REST API, with the same token, for card counts, trend sparklines and the stack-trace tab.
- Check the connection: `curl localhost:4000/api/mcp/tools`. The server log also lists the tools at startup.

Production: `npm run build && npm start` serves the UI and API from http://localhost:4000.

## How the agent works (`server/src/agent.js`)

1. **Tools**: `list_projects`, `list_releases`, `list_issues` (sortable by events, users, new, trending), `get_issue_details`, `get_latest_event` (stack frames with source lines and breadcrumbs), `get_tag_distribution` (for example the `release` split), `search_jira_tickets`, and `record_insight`.
2. **Playbook** (system prompt): orient → triage by user impact and critical flows → investigate before concluding → group issues that share a root cause → check Jira for duplicates → record evidence-backed insights. It is told never to invent causes and to lower its confidence when data is thin.
3. **Loop**: call Claude → run the tools it asked for → return the results → repeat until it stops or hits `AGENT_MAX_STEPS`. Every step streams to the Agent activity panel.
4. **Human in the loop**: the agent can only *draft* tickets. Creating one in Jira takes your click, after you've edited the draft if needed.

Two modes:
- **Run insight scan**: an open-ended sweep of a project or the whole org for the chosen period.
- **Ask**: a specific question, e.g. "Why did checkout errors increase after the latest release?"

Re-scanning refreshes the existing open insight for a Sentry issue instead of duplicating it. Tickets get the labels `sentry` and `sentry-<shortid>`, so the duplicate check finds them later.

## Files

```
server/src/
  index.js      routes, SSE streaming, ticket approval
  agent.js      tools, playbook, Claude loop, demo agent
  sentryMcp.js  Sentry MCP client (remote/stdio), tool discovery + filtering
  sentry.js     Sentry REST client (+ mock), trims payloads before they reach the model
  jira.js       Jira create/search, Markdown → Atlassian Document Format
  store.js      JSON file store (server/data/store.json)
  mockData.js   demo scenario
client/src/
  App.jsx                    command bar, KPIs, tabs
  components/AgentPanel.jsx  live trace of tool calls
  components/InsightCard.jsx
  components/InsightDrawer.jsx  analysis · stack trace · editable ticket draft
  components/TicketsView.jsx, RunsView.jsx
```

## Notes

- **Data policy**: the agent sends Sentry error data (messages, stack frames, source lines and breadcrumbs, which can contain URLs or user data) to the Anthropic API. Fine for a personal org; check your company's policy before pointing it at a work org.
- **EU or self-hosted Sentry**: set `SENTRY_HOST` (e.g. `https://de.sentry.io`).
- **Jira priority errors**: if your project's create screen hides Priority, the server retries without it automatically. Set `JIRA_SET_PRIORITY=false` to skip it entirely.
- **MCP off** (`MCP_MODE=off`): the agent falls back to the built-in REST tools in `agent.js` / `sentry.js`.
