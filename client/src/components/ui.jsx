export function Sparkline({ data = [], width = 120, height = 28 }) {
  if (!data.length) return null;
  const max = Math.max(...data, 1);
  const step = width / Math.max(data.length - 1, 1);
  const pts = data.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - (v / max) * (height - 4)).toFixed(1)}`);
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-label="14-day event trend">
      <polyline points={`0,${height} ${pts.join(' ')} ${width},${height}`} className="spark-fill" />
      <polyline points={pts.join(' ')} className="spark-line" />
    </svg>
  );
}

export function Badge({ kind, children }) {
  return <span className={`badge badge-${kind}`}>{children}</span>;
}

export const fmt = (n) => (n == null ? '–' : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

export const ago = (iso) => {
  if (!iso) return '';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

export const CATEGORY_LABEL = {
  release_regression: 'Release regression',
  new_issue: 'New issue',
  spike: 'Spike',
  recurring_regression: 'Regressed',
  infrastructure: 'Infrastructure',
  third_party: 'Third party',
  noise: 'Noise',
  other: 'Other',
};

// Minimal, safe markdown: escapes HTML first, then headings, bold, inline code, code fences, bullets.
export function Markdown({ text = '' }) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" target="_blank" rel="noreferrer">$1</a>');

  let html = '';
  let inList = false;
  let inCode = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += inCode ? '</pre>' : '<pre>';
      inCode = !inCode;
      continue;
    }
    if (inCode) { html += esc(line) + '\n'; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const b = line.match(/^\s*[-*]\s+(.*)/);
    if (b) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(b[1])}</li>`;
      continue;
    }
    if (inList) { html += '</ul>'; inList = false; }
    if (h) html += `<h4>${inline(h[2])}</h4>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  if (inList) html += '</ul>';
  if (inCode) html += '</pre>';
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}
