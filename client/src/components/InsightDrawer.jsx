import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Badge, Markdown, Sparkline, fmt, CATEGORY_LABEL } from './ui.jsx';
import InsightBrief from './InsightBrief.jsx';

const PRIORITIES = ['Highest', 'High', 'Medium', 'Low'];

function StackTrace({ issueId }) {
  const [event, setEvent] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setEvent(null);
    api.issueEvent(issueId).then(setEvent).catch((e) => setErr(e.message));
  }, [issueId]);

  if (err) return <p className="muted small">Could not load event: {err}</p>;
  if (!event) return <p className="muted small">Loading latest event…</p>;
  const ex = event.exceptions?.[0];
  return (
    <div className="stack">
      {ex && <div className="stack-head"><strong>{ex.type}</strong>: {ex.value}</div>}
      {ex?.frames?.slice().reverse().map((f, i) => (
        <div key={i} className={`frame ${f.inApp ? 'in-app' : ''}`}>
          <div className="frame-loc">{f.file} <span className="muted">in</span> {f.function} <span className="muted">line {f.line}</span></div>
          {f.code && <pre>{f.code}</pre>}
        </div>
      ))}
      {!!event.breadcrumbs?.length && (
        <>
          <div className="eyebrow mt">Breadcrumbs</div>
          <ul className="crumbs">
            {event.breadcrumbs.map((b, i) => (
              <li key={i} className={`crumb-${b.level}`}><span className="muted">{b.category}</span> {b.message}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default function InsightDrawer({ insight, onClose, onChanged }) {
  const [draft, setDraft] = useState(insight.ticket || { summary: '', priority: 'Medium', labels: [], description: '' });
  const [tab, setTab] = useState('edit');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [section, setSection] = useState('analysis');

  useEffect(() => {
    setDraft(insight.ticket || { summary: `[${insight.sentryIssues?.[0]}] ${insight.title}`.slice(0, 120), priority: 'Medium', labels: [], description: `## Summary\n${insight.summary}\n\n## Impact\n${insight.impact}\n\n## Evidence\n${(insight.evidence || []).map((e) => `- ${e}`).join('\n')}\n\n## Suspected root cause\n${insight.rootCauseHypothesis}\n\n## Suggested fix\n${insight.recommendedAction}` });
    setError('');
  }, [insight.id]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ticketed = insight.status === 'ticketed';
  const set = (k) => (e) => setDraft({ ...draft, [k]: k === 'labels' ? e.target.value.split(',').map((s) => s.trim()).filter(Boolean) : e.target.value });

  async function act(label, fn) {
    setBusy(label);
    setError('');
    try {
      await fn();
      await onChanged();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <section className="drawer" onClick={(e) => e.stopPropagation()} aria-label="Insight detail">
        <header className="drawer-head">
          <div className="card-top">
            <Badge kind={insight.severity}>{insight.severity}</Badge>
            <span className="card-cat">{CATEGORY_LABEL[insight.category]}</span>
            <span className={`conf conf-${insight.confidence}`}>{insight.confidence} confidence</span>
          </div>
          <button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <h2 className="drawer-title">{insight.title}</h2>

        <div className="issue-strip">
          {insight.issues?.map((i) => (
            <a key={i.shortId} className="issue-chip" href={i.permalink} target="_blank" rel="noreferrer">
              <span className="mono">{i.shortId}</span>
              <span>{fmt(i.events)} ev · {fmt(i.users)} users</span>
              <Sparkline data={i.trend} width={70} height={18} />
            </a>
          ))}
        </div>

        <nav className="seg">
          {['analysis', 'stack trace', 'ticket'].map((s) => (
            <button key={s} className={section === s ? 'on' : ''} onClick={() => setSection(s)}>{s}</button>
          ))}
        </nav>

        {section === 'analysis' && (
          <div className="drawer-body">
            <InsightBrief insight={insight} />
            <details className="tech-details">
              <summary>Technical details: evidence the agent found</summary>
              <ul className="evidence">{insight.evidence?.map((e, i) => <li key={i}>{e}</li>)}</ul>
              <div className="eyebrow">Impact</div>
              <p>{insight.impact}</p>
              <div className="eyebrow">Root-cause hypothesis</div>
              <p>{insight.rootCauseHypothesis}</p>
              <div className="eyebrow">Recommended action</div>
              <p>{insight.recommendedAction}</p>
            </details>
          </div>
        )}

        {section === 'stack trace' && (
          <div className="drawer-body">
            <StackTrace issueId={insight.sentryIssues?.[0]} />
          </div>
        )}

        {section === 'ticket' && (
          <div className="drawer-body">
            {ticketed ? (
              <div className="ticketed">
                Ticket <a href={insight.ticketUrl} target="_blank" rel="noreferrer" className="mono">{insight.ticketKey}</a> created.
              </div>
            ) : insight.existingTicket ? (
              <div className="notice">Jira already has <span className="mono">{insight.existingTicket}</span> for this issue. You can still create a new one below.</div>
            ) : !insight.ticketRecommended ? (
              <div className="notice">The agent didn't recommend a ticket for this. You can still create one.</div>
            ) : null}

            <label className="field">
              <span>Summary</span>
              <input value={draft.summary} onChange={set('summary')} disabled={ticketed} maxLength={250} />
            </label>
            <div className="field-row">
              <label className="field">
                <span>Priority</span>
                <select value={draft.priority} onChange={set('priority')} disabled={ticketed}>
                  {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
                </select>
              </label>
              <label className="field grow">
                <span>Labels (comma separated)</span>
                <input value={(draft.labels || []).join(', ')} onChange={set('labels')} disabled={ticketed} />
              </label>
            </div>
            <div className="field">
              <span className="field-label-row">
                Description
                <span className="seg mini">
                  <button className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>edit</button>
                  <button className={tab === 'preview' ? 'on' : ''} onClick={() => setTab('preview')}>preview</button>
                </span>
              </span>
              {tab === 'edit'
                ? <textarea rows={16} value={draft.description} onChange={set('description')} disabled={ticketed} />
                : <div className="preview"><Markdown text={draft.description} /></div>}
            </div>
          </div>
        )}

        {error && <div className="error">{error}</div>}

        <footer className="drawer-foot">
          {insight.status === 'dismissed' ? (
            <button className="btn ghost" disabled={!!busy} onClick={() => act('reopen', () => api.updateInsight(insight.id, { status: 'open' }))}>Reopen</button>
          ) : !ticketed && (
            <button className="btn ghost" disabled={!!busy} onClick={() => act('dismiss', () => api.updateInsight(insight.id, { status: 'dismissed' }))}>Dismiss</button>
          )}
          <span className="spacer" />
          {!ticketed && section === 'ticket' && (
            <>
              <button className="btn ghost" disabled={!!busy} onClick={() => act('save', () => api.updateInsight(insight.id, { ticket: draft }))}>
                {busy === 'save' ? 'Saving…' : 'Save draft'}
              </button>
              <button className="btn primary" disabled={!!busy} onClick={() => act('create', () => api.createTicket(insight.id, draft))}>
                {busy === 'create' ? 'Creating…' : 'Approve & create Jira ticket'}
              </button>
            </>
          )}
          {!ticketed && section !== 'ticket' && (
            <button className="btn primary" onClick={() => setSection('ticket')}>Review ticket draft →</button>
          )}
        </footer>
      </section>
    </div>
  );
}
