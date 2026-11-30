import { useCallback, useEffect, useRef, useState } from 'react';
import { api, streamAgentRun } from './api.js';
import AgentPanel from './components/AgentPanel.jsx';
import InsightCard from './components/InsightCard.jsx';
import InsightDrawer from './components/InsightDrawer.jsx';
import TicketsView from './components/TicketsView.jsx';
import RunsView from './components/RunsView.jsx';
import { fmt } from './components/ui.jsx';

const SUGGESTIONS = [
  'Why did checkout errors increase after the latest release?',
  'Which errors started with the most recent deploy?',
  'Is anything affecting payments right now?',
];

function ModePill({ label, mode, live }) {
  return <span className={`pill ${live ? 'live' : 'mock'}`} title={live ? 'Connected' : 'Demo mode: add credentials in server/.env'}>{label}: {mode}</span>;
}

export default function App() {
  const [health, setHealth] = useState(null);
  const [projects, setProjects] = useState([]);
  const [sentryCheck, setSentryCheck] = useState(null);
  const [project, setProject] = useState('');
  const [period, setPeriod] = useState('14d');
  const [question, setQuestion] = useState('');

  const [insights, setInsights] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [runs, setRuns] = useState([]);
  const [tab, setTab] = useState('insights');
  const [statusFilter, setStatusFilter] = useState('open');

  const [events, setEvents] = useState([]);
  const [engine, setEngine] = useState('');
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [fresh, setFresh] = useState(new Set());
  const [selectedId, setSelectedId] = useState(null);
  const abortRef = useRef(null);

  const refresh = useCallback(async () => {
    const [i, t, r] = await Promise.all([api.insights('all'), api.tickets(), api.runs()]);
    api.health().then(setHealth).catch(() => {});
    setInsights(i);
    setTickets(t);
    setRuns(r);
  }, []);

  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth({ offline: true }));
    api.sentryCheck().then(setSentryCheck).catch(() => {});
    api.projects().then(setProjects).catch((e) => setSentryCheck({ ok: false, reason: e.message }));
    refresh().catch(() => {});
  }, [refresh]);

  async function start(body) {
    setRunError('');
    setEvents([]);
    setFresh(new Set());
    setRunning(true);
    setTab('insights');
    setStatusFilter('open');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamAgentRun(
        { project: project || undefined, statsPeriod: period, ...body },
        (e) => {
          if (e.type === 'run') setEngine(e.model || 'demo agent');
          if (e.type === 'insight') {
            setFresh((s) => new Set(s).add(e.insight.id));
            setInsights((list) => [e.insight, ...list.filter((x) => x.id !== e.insight.id)]);
          } else setEvents((list) => [...list, e]);
        },
        controller.signal,
      );
    } catch (e) {
      if (e.name !== 'AbortError') setRunError(e.message);
    } finally {
      setRunning(false);
      refresh();
    }
  }

  async function replay(runId) {
    const run = await api.run(runId);
    setEvents([...(run.trace || []), ...(run.status === 'done' ? [{ type: 'done' }] : [])]);
    setEngine(run.engine === 'claude' ? 'claude' : 'demo agent');
  }

  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  const visible = insights
    .filter((i) => statusFilter === 'all' || i.status === statusFilter)
    .sort((a, b) => order[a.severity] - order[b.severity]);
  const open = insights.filter((i) => i.status === 'open');
  const selected = insights.find((i) => i.id === selectedId);
  const counts = {
    critical: open.filter((i) => i.severity === 'critical').length,
    drafts: open.filter((i) => i.ticketRecommended && !i.existingTicket).length,
    users: open.reduce((s, i) => s + (i.issues || []).reduce((a, x) => a + (x.users || 0), 0), 0),
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">◆</span>
          <div>
            <div className="brand-name">Sentry Insights</div>
            <div className="brand-sub">agent-driven triage → Jira</div>
          </div>
        </div>
        <span className="spacer" />
        {health?.offline && <span className="pill err">Server offline: run npm run dev</span>}
        {health?.modes && (
          <>
            <ModePill label="Sentry" mode={health.modes.sentry === 'live' ? health.sentryOrg : 'demo data'} live={health.modes.sentry === 'live'} />
            {health.mcp?.mode !== 'off' && (
              <span
                className={`pill ${health.mcp.connected ? 'live' : health.mcp.error ? 'err' : 'mock'}`}
                title={health.mcp.error || `Skills: ${health.mcp.skills}`}
              >
                MCP: {health.mcp.mode} · {health.mcp.connected ? `${health.mcp.toolCount} tools` : health.mcp.error ? 'error' : 'connecting'}
              </span>
            )}
            <ModePill label="Jira" mode={health.modes.jira === 'live' ? health.jiraProject : 'mock'} live={health.modes.jira === 'live'} />
            <ModePill label="Agent" mode={health.model || 'demo script'} live={health.modes.agent === 'claude'} />
          </>
        )}
      </header>

      {sentryCheck && !sentryCheck.ok && (
        <div className="banner">
          <strong>{health?.modes?.sentry === 'mock' ? 'Showing demo data, not your Sentry org.' : 'Could not load your Sentry projects.'}</strong>{' '}
          {sentryCheck.reason}
          {health?.modes?.sentry === 'mock' && <> · Fill in server/.env and restart <code>npm run dev</code>.</>}
        </div>
      )}

      <section className="command">
        <div className="command-row">
          <select value={project} onChange={(e) => setProject(e.target.value)} disabled={running}>
            <option value="">All projects ({projects.length})</option>
            {projects.some((p) => p.isMember) ? (
              <>
                <optgroup label="My projects">
                  {projects.filter((p) => p.isMember).map((p) => <option key={p.id} value={p.slug}>{p.slug}</option>)}
                </optgroup>
                {projects.some((p) => !p.isMember) && (
                  <optgroup label="Other projects">
                    {projects.filter((p) => !p.isMember).map((p) => <option key={p.id} value={p.slug}>{p.slug}</option>)}
                  </optgroup>
                )}
              </>
            ) : (
              projects.map((p) => <option key={p.id} value={p.slug}>{p.slug}</option>)
            )}
          </select>
          <select value={period} onChange={(e) => setPeriod(e.target.value)} disabled={running}>
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
            <option value="14d">Last 14 days</option>
          </select>
          <button className="btn primary" disabled={running} onClick={() => start({ mode: 'scan' })}>
            {running ? 'Agent running…' : 'Run insight scan'}
          </button>
          <form className="ask" onSubmit={(e) => { e.preventDefault(); if (question.trim()) start({ mode: 'ask', question }); }}>
            <input placeholder="Ask the agent about your errors…" value={question} onChange={(e) => setQuestion(e.target.value)} disabled={running} />
            <button className="btn" disabled={running || !question.trim()}>Ask</button>
          </form>
        </div>
        <div className="suggest">
          {SUGGESTIONS.map((s) => (
            <button key={s} className="chip" disabled={running} onClick={() => { setQuestion(s); start({ mode: 'ask', question: s }); }}>{s}</button>
          ))}
        </div>
        {runError && <div className="error">{runError}</div>}
      </section>

      <div className="layout">
        <main>
          <div className="kpis">
            <div className="kpi"><span>{open.length}</span>open insights</div>
            <div className="kpi crit"><span>{counts.critical}</span>critical</div>
            <div className="kpi"><span>{counts.drafts}</span>ticket drafts to review</div>
            <div className="kpi"><span>{fmt(counts.users)}</span>users affected</div>
            <div className="kpi"><span>{tickets.length}</span>tickets created</div>
          </div>

          <nav className="tabs">
            <button className={tab === 'insights' ? 'on' : ''} onClick={() => setTab('insights')}>Insights</button>
            <button className={tab === 'tickets' ? 'on' : ''} onClick={() => setTab('tickets')}>Tickets <span className="count">{tickets.length}</span></button>
            <button className={tab === 'runs' ? 'on' : ''} onClick={() => setTab('runs')}>Agent runs <span className="count">{runs.length}</span></button>
            <span className="spacer" />
            {tab === 'insights' && (
              <div className="seg">
                {['open', 'ticketed', 'dismissed', 'all'].map((s) => (
                  <button key={s} className={statusFilter === s ? 'on' : ''} onClick={() => setStatusFilter(s)}>{s}</button>
                ))}
              </div>
            )}
          </nav>

          {tab === 'insights' && (
            visible.length ? (
              <div className="cards">
                {visible.map((i) => <InsightCard key={i.id} insight={i} fresh={fresh.has(i.id)} onOpen={() => setSelectedId(i.id)} />)}
              </div>
            ) : (
              <div className="empty">
                {insights.length ? `No ${statusFilter} insights.` : 'No insights yet. Run an insight scan or ask the agent a question.'}
              </div>
            )
          )}
          {tab === 'tickets' && <TicketsView tickets={tickets} />}
          {tab === 'runs' && <RunsView runs={runs} onReplay={replay} />}
        </main>

        <AgentPanel events={events} running={running} engine={engine} onCancel={() => abortRef.current?.abort()} />
      </div>

      {selected && <InsightDrawer insight={selected} onClose={() => setSelectedId(null)} onChanged={refresh} />}
    </div>
  );
}