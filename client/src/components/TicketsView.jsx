import { Badge, ago } from './ui.jsx';

export default function TicketsView({ tickets }) {
  if (!tickets.length) return <div className="empty">No tickets yet. Open an insight, review its draft and approve it.</div>;
  return (
    <table className="table">
      <thead>
        <tr><th>Key</th><th>Type</th><th>Summary</th><th>Priority</th><th>Sentry issues</th><th>Created</th></tr>
      </thead>
      <tbody>
        {tickets.map((t) => (
          <tr key={t.key}>
            <td className="mono">
              {t.mock ? t.key : <a href={t.url} target="_blank" rel="noreferrer">{t.key}</a>}
              {t.mock && <Badge kind="muted">mock</Badge>}
            </td>
            <td>{t.type ? <Badge kind={t.type === 'discovery' ? 'draft' : 'ticket'}>{t.type}</Badge> : null}{t.auto && <Badge kind="muted">auto</Badge>}</td>
            <td>{t.summary}</td>
            <td>{t.priority}</td>
            <td className="mono small">{t.sentryIssues?.join(', ')}</td>
            <td className="muted">{ago(t.createdAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
