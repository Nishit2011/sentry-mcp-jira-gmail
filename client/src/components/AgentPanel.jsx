import { Markdown } from './ui.jsx';

const TOOL_LABEL = {
  list_projects: 'Listing projects',
  list_releases: 'Checking releases',
  list_issues: 'Scanning issues',
  get_issue_details: 'Reading issue',
  get_latest_event: 'Reading stack trace',
  get_tag_distribution: 'Comparing tag values',
  search_jira_tickets: 'Checking Jira for duplicates',
  record_insight: 'Recording insight',
};

const label = (name) => TOOL_LABEL[name] || name.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

function describeInput(name, input = {}) {
  if (name === 'list_issues') return [input.project, input.sort && `sort: ${input.sort}`, input.query && input.query !== 'is:unresolved' && input.query].filter(Boolean).join(' · ');
  if (name === 'get_tag_distribution') return `${input.issue_id} · ${input.key}`;
  if (name === 'record_insight') return input.title;
  if (input.issue_id || input.project || input.text) return input.issue_id || input.project || input.text;
  // Sentry MCP tools: show their arguments, minus the org/region boilerplate.
  return Object.entries(input)
    .filter(([k, v]) => !['organizationSlug', 'regionUrl'].includes(k) && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ')
    .slice(0, 160);
}

export default function AgentPanel({ events, running, engine, onCancel }) {
  // Pair each tool_call with its result.
  const results = Object.fromEntries(events.filter((e) => e.type === 'tool_result').map((e) => [e.id, e]));
  const items = events.filter((e) => ['tool_call', 'text', 'error', 'done'].includes(e.type));
  const steps = events.filter((e) => e.type === 'tool_call').length;

  return (
    <aside className="agent-panel">
      <div className="agent-head">
        <div>
          <div className="eyebrow">Agent activity</div>
          <div className="agent-sub">
            {running ? <><span className="pulse" /> Investigating · {steps} tool calls</> : events.length ? `Last run · ${steps} tool calls` : 'Idle'}
            {engine && <span className="muted"> · {engine}</span>}
          </div>
        </div>
        {running && <button className="btn ghost sm" onClick={onCancel}>Stop</button>}
      </div>

      {!events.length && (
        <div className="agent-empty">
          <p>Run a scan and the agent decides what to look at: releases, issue lists, stack traces, tag splits, Jira duplicates.</p>
          <p>Every step shows up here, so you can check its reasoning before you approve a ticket.</p>
        </div>
      )}

      <ol className="trace">
        {items.map((e, i) => {
          if (e.type === 'tool_call') {
            const r = results[e.id];
            return (
              <li key={i} className={`trace-tool ${r?.error ? 'err' : ''} ${e.name === 'record_insight' ? 'insight' : ''}`}>
                <div className="trace-row">
                  <span className={`dot ${r ? 'done' : 'live'}`} />
                  <span className="trace-name">{label(e.name)}</span>
                  {r?.mcp && <span className="mcp-tag">MCP</span>}
                </div>
                <div className="trace-detail">{describeInput(e.name, e.input)}</div>
                {r && <div className="trace-result">→ {r.summary}</div>}
              </li>
            );
          }
          if (e.type === 'text') return <li key={i} className="trace-text"><Markdown text={e.text} /></li>;
          if (e.type === 'error') return <li key={i} className="trace-error">Error: {e.message}</li>;
          if (e.type === 'done') return <li key={i} className="trace-done">Run complete</li>;
          return null;
        })}
      </ol>
    </aside>
  );
}
