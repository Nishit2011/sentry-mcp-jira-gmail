async function json(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

export const api = {
  health: () => fetch('/api/health').then(json),
  projects: () => fetch('/api/projects').then(json),
  sentryCheck: () => fetch('/api/sentry/check').then(json),
  insights: (status = 'all') => fetch(`/api/insights?status=${status}`).then(json),
  tickets: () => fetch('/api/tickets').then(json),
  runs: () => fetch('/api/runs').then(json),
  run: (id) => fetch(`/api/runs/${id}`).then(json),
  issueEvent: (id) => fetch(`/api/issues/${encodeURIComponent(id)}/event`).then(json),
  updateInsight: (id, patch) =>
    fetch(`/api/insights/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(json),
  createTicket: (id, draft) =>
    fetch(`/api/insights/${id}/ticket`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) }).then(json),
};

// POST that streams Server-Sent Events back; calls onEvent for each event.
export async function streamAgentRun(body, onEvent, signal) {
  const res = await fetch('/api/agent/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop();
    for (const part of parts) {
      const line = part.split('\n').find((l) => l.startsWith('data: '));
      if (line) onEvent(JSON.parse(line.slice(6)));
    }
  }
}