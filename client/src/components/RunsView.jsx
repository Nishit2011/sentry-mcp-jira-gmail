import { Badge, Markdown, ago } from './ui.jsx';

export default function RunsView({ runs, onReplay }) {
  if (!runs.length) return <div className="empty">No agent runs yet.</div>;
  return (
    <div className="runs">
      {runs.map((r) => (
        <div key={r.id} className="run">
          <div className="card-top">
            <Badge kind={r.status === 'error' ? 'critical' : r.status === 'running' ? 'draft' : 'muted'}>{r.status}</Badge>
            <strong>{r.mode === 'ask' ? 'Question' : 'Scan'}</strong>
            <span className="muted">{r.project || 'all projects'} · {r.engine} · {r.steps} steps · {ago(r.startedAt)}</span>
            <span className="spacer" />
            <button className="btn ghost sm" onClick={() => onReplay(r.id)}>Show trace</button>
          </div>
          {r.question && <p className="run-q">“{r.question}”</p>}
          {r.summary && <Markdown text={r.summary} />}
          {r.error && <p className="error">{r.error}</p>}
        </div>
      ))}
    </div>
  );
}
