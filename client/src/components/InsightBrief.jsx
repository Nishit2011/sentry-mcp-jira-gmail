import { Sparkline } from './ui.jsx';

// The insight in a fixed, plain-language template:
// what is happening → why → what to check → how often → should we raise a ticket.
// Each plain sentence carries a one-line technical version underneath for engineers.

const STATUS = {
  confirmed: { label: 'Confirmed', cls: 'ok' },
  likely: { label: 'Likely, not yet proven', cls: 'warn' },
  unknown: { label: 'Not yet known', cls: 'unk' },
};

export function decisionFor(insight) {
  if (insight.ticketKey) return { answer: 'done', text: `Ticket ${insight.ticketKey} has been raised.` };
  if (insight.existingTicket) return { answer: 'no', text: `No new ticket: ${insight.existingTicket} already covers this.` };
  if (insight.ticketDecision) return insight.ticketDecision;
  return insight.ticketRecommended
    ? { answer: 'yes', text: 'Yes, the agent recommends a ticket.' }
    : { answer: 'no', text: 'No ticket recommended.' };
}

const TREND = { growing: '▲ getting worse', shrinking: '▼ easing off', new: '★ new', steady: '● steady' };
const num = (x) => (x == null ? '–' : Number(x).toLocaleString('en-US'));

export default function InsightBrief({ insight }) {
  const p = insight.plain;
  const f = insight.frequency;
  const d = decisionFor(insight);
  const st = STATUS[p?.rootCauseStatus];

  return (
    <div className="brief">
      <section>
        <h4><span className="q">1</span> What is happening?</h4>
        <p>{p?.issue || insight.summary}</p>
        {p?.issueTech && <code className="tech">{p.issueTech}</code>}
      </section>

      <section>
        <h4><span className="q">2</span> Why is it happening? {st && <span className={`pill ${st.cls}`}>{st.label}</span>}</h4>
        <p>{p?.rootCause || insight.rootCauseHypothesis}</p>
        {p?.rootCauseTech && <code className="tech">{p.rootCauseTech}</code>}
      </section>

      <section>
        <h4><span className="q">3</span> What should be checked?</h4>
        {p?.checks?.length ? (
          <ol className="checks">
            {p.checks.map((c, i) => (
              <li key={i}>
                <div>{c.step}</div>
                <code className="tech">{c.detail}</code>
              </li>
            ))}
          </ol>
        ) : <p>{insight.recommendedAction}</p>}
      </section>

      <section>
        <h4><span className="q">4</span> How often does it happen?</h4>
        <p>{f?.text || insight.impact}</p>
        {f && (
          <div className="freq">
            <div><span>{num(f.last24h)}</span>last 24h</div>
            <div><span>{num(f.perDay)}</span>per day (avg)</div>
            <div><span>{num(f.users)}</span>customers</div>
            <div><span className="trend">{TREND[f.trend] || f.trend}</span>trend</div>
            <Sparkline data={insight.issues?.[0]?.trend} width={140} height={30} />
          </div>
        )}
      </section>

      <section>
        <h4><span className="q">5</span> Should a ticket be raised?</h4>
        <p className={`decision ${d.answer}`}>{d.text}</p>
        {insight.severityRationale && (
          <p className="muted small">Severity <strong>{insight.severity}</strong>: {insight.severityRationale}</p>
        )}
      </section>
    </div>
  );
}
