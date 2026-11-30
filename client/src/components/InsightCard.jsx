import { Badge, Sparkline, fmt, ago, CATEGORY_LABEL } from './ui.jsx';
import { decisionFor } from './InsightBrief.jsx';

export default function InsightCard({ insight, onOpen, fresh }) {
  const primary = insight.issues?.[0] || {};
  const users = insight.issues?.reduce((s, i) => s + (i.users || 0), 0);
  const events = insight.issues?.reduce((s, i) => s + (i.events || 0), 0);

  return (
    <article
      className={`card sev-${insight.severity} ${fresh ? 'fresh' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
    >
      <div className="card-top">
        <Badge kind={insight.severity}>{insight.severity}</Badge>
        <span className="card-cat">{CATEGORY_LABEL[insight.category] || insight.category}</span>
        <span className="card-ids">{insight.sentryIssues?.join(', ')}</span>
        <span className="spacer" />
        {insight.status === 'ticketed' && <Badge kind="ticket">{insight.ticketType ? `${insight.ticketType} · ` : ''}{insight.ticketKey}</Badge>}
        {insight.ticketError && <Badge kind="critical">ticket failed</Badge>}
        {insight.status !== 'ticketed' && insight.existingTicket && <Badge kind="ticket">exists · {insight.existingTicket}</Badge>}
        {insight.status === 'open' && insight.ticketRecommended && !insight.existingTicket && <Badge kind="draft">{insight.ticketType === 'discovery' ? 'discovery draft' : 'ticket draft'}</Badge>}
        {insight.status === 'dismissed' && <Badge kind="muted">dismissed</Badge>}
      </div>

      <h3 className="card-title">{insight.title}</h3>
      <p className="card-summary">{insight.plain?.issue || insight.summary}</p>
      {insight.plain?.rootCause && (
        <p className="card-why"><span className="muted">Why:</span> {insight.plain.rootCause}</p>
      )}
      {insight.frequency?.text && <p className="card-why"><span className="muted">How often:</span> {insight.frequency.text}</p>}
      {(() => {
        const d = decisionFor(insight);
        return <p className={`card-why decision ${d.answer}`}><span className="muted">Ticket:</span> {d.text}</p>;
      })()}

      <div className="card-foot">
        <div className="metric"><span>{fmt(events)}</span>events</div>
        <div className="metric"><span>{fmt(users)}</span>users</div>
        <div className="metric"><span className={`conf conf-${insight.confidence}`}>{insight.confidence}</span>confidence</div>
        <span className="spacer" />
        <Sparkline data={primary.trend} />
        <span className="muted small">{ago(insight.updatedAt)}</span>
      </div>
    </article>
  );
}
