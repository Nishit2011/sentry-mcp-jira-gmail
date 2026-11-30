import { config, modes } from './config.js';
import { mockProjects, mockIssues, mockEvents, mockReleases, mockTagValues } from './mockData.js';

const { host, token, org } = config.sentry;

async function sentryGet(path, params = {}) {
  const url = new URL(`${host}/api/0${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
    else url.searchParams.set(k, v);
  }
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  } catch (cause) {
    const err = new Error(`Could not reach ${host}. Check SENTRY_HOST (e.g. https://us.sentry.io or https://de.sentry.io) and your network/VPN. (${cause.message})`);
    err.status = 502;
    throw err;
  }
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    const hint = {
      401: 'The token was rejected. Check SENTRY_AUTH_TOKEN: copied in full, not revoked, a Personal Token (sntryu_…).',
      403: 'The token lacks permission. Create a Personal Token with Read on Organization, Project, Team and Issue & Event, and make sure your user is a member of the org.',
      404: `Organization "${org}" not found at ${host}. Check SENTRY_ORG and that SENTRY_HOST matches your data region (US: https://us.sentry.io, EU: https://de.sentry.io).`,
    }[res.status];
    const err = new Error(`Sentry ${res.status}: ${hint || body}`);
    err.status = res.status === 401 || res.status === 403 || res.status === 404 ? res.status : 502;
    throw err;
  }
  return res.json();
}

/* ---------- shaping helpers: keep what the agent and UI need, drop the rest ---------- */

function trendFromStats(stats) {
  const buckets = stats?.['14d'] || stats?.['24h'] || [];
  return buckets.map(([, c]) => c);
}

export function compactIssue(i) {
  return {
    id: String(i.id),
    shortId: i.shortId,
    title: i.title,
    culprit: i.culprit,
    level: i.level,
    status: i.status,
    substatus: i.substatus,
    sentryPriority: i.priority,
    project: i.project?.slug,
    events: Number(i.count),
    users: i.userCount,
    firstSeen: i.firstSeen,
    lastSeen: i.lastSeen,
    unhandled: i.isUnhandled,
    dailyTrend14d: trendFromStats(i.stats),
    permalink: i.permalink || `${host}/organizations/${org || 'demo'}/issues/${i.id}/`,
  };
}

function compactEvent(e) {
  const exception = e.entries?.find((x) => x.type === 'exception');
  const breadcrumbs = e.entries?.find((x) => x.type === 'breadcrumbs');
  const request = e.entries?.find((x) => x.type === 'request');

  const exceptions = (exception?.data?.values || []).map((v) => {
    const frames = v.stacktrace?.frames || [];
    const inApp = frames.filter((f) => f.inApp);
    const chosen = (inApp.length ? inApp : frames).slice(-6); // innermost frames are last
    return {
      type: v.type,
      value: v.value,
      frames: chosen.map((f) => ({
        file: f.filename || f.absPath,
        function: f.function,
        line: f.lineNo,
        inApp: !!f.inApp,
        code: (f.context || []).map(([n, src]) => `${n}: ${src}`).join('\n'),
      })),
    };
  });

  return {
    eventId: e.eventID || e.id,
    timestamp: e.dateCreated,
    tags: Object.fromEntries((e.tags || []).map((t) => [t.key, t.value])),
    exceptions,
    breadcrumbs: (breadcrumbs?.data?.values || []).slice(-10).map((b) => ({
      category: b.category, level: b.level, message: b.message || JSON.stringify(b.data || {}).slice(0, 160),
    })),
    request: request ? { method: request.data?.method, url: request.data?.url } : undefined,
  };
}

/* ---------- project lookup (agent may pass slugs; the API wants ids) ---------- */

let projectCache;
export async function listProjects() {
  if (modes.sentry === 'mock') return mockProjects;
  if (!projectCache) {
    const raw = await sentryGet(`/organizations/${org}/projects/`, { per_page: 100 });
    // Projects you're a member of first (Sentry's "My Projects"), then the rest.
    projectCache = raw
      .map((p) => ({ id: String(p.id), slug: p.slug, name: p.name, platform: p.platform, isMember: !!p.isMember }))
      .sort((a, b) => Number(b.isMember) - Number(a.isMember) || a.slug.localeCompare(b.slug));
  }
  return projectCache;
}

async function projectId(slugOrId) {
  if (!slugOrId) return undefined;
  const projects = await listProjects();
  const p = projects.find((x) => x.slug === slugOrId || x.id === String(slugOrId));
  if (!p) throw new Error(`Unknown project "${slugOrId}". Known: ${projects.map((x) => x.slug).join(', ')}`);
  return p.id;
}

async function resolveIssueId(idOrShortId) {
  const s = String(idOrShortId);
  if (/^\d+$/.test(s)) return s;
  if (modes.sentry === 'mock') {
    const hit = mockIssues.find((i) => i.shortId === s);
    if (!hit) throw new Error(`Issue ${s} not found`);
    return hit.id;
  }
  const r = await sentryGet(`/organizations/${org}/shortids/${encodeURIComponent(s)}/`);
  return String(r.groupId);
}

/* ---------- public API used by agent tools and routes ---------- */

export async function listIssues({ project, query = 'is:unresolved', statsPeriod = '14d', sort = 'freq', limit = 15 } = {}) {
  limit = Math.min(Number(limit) || 15, 50);
  if (modes.sentry === 'mock') {
    let list = mockIssues.filter((i) => !project || i.project.slug === project || i.project.id === String(project));
    const q = (query || '').replace('is:unresolved', '').trim().toLowerCase();
    if (q) list = list.filter((i) => `${i.title} ${i.culprit} ${i.shortId}`.toLowerCase().includes(q));
    const key = { freq: (i) => Number(i.count), user: (i) => i.userCount, new: (i) => Date.parse(i.firstSeen), date: (i) => Date.parse(i.lastSeen), trends: (i) => i.stats['14d'].at(-1)[1] }[sort] || ((i) => Number(i.count));
    return [...list].sort((a, b) => key(b) - key(a)).slice(0, limit).map(compactIssue);
  }
  const raw = await sentryGet(`/organizations/${org}/issues/`, {
    project: await projectId(project), query, statsPeriod, sort, limit, groupStatsPeriod: '14d',
  });
  return raw.map(compactIssue);
}

export async function getIssue(idOrShortId) {
  const id = await resolveIssueId(idOrShortId);
  if (modes.sentry === 'mock') {
    const i = mockIssues.find((x) => x.id === id);
    if (!i) throw new Error(`Issue ${id} not found`);
    return { ...compactIssue(i), firstRelease: i.firstRelease?.version, lastRelease: i.lastRelease?.version, metadata: i.metadata };
  }
  const i = await sentryGet(`/organizations/${org}/issues/${id}/`);
  return { ...compactIssue(i), firstRelease: i.firstRelease?.version, lastRelease: i.lastRelease?.version, metadata: i.metadata };
}

export async function getLatestEvent(idOrShortId) {
  const id = await resolveIssueId(idOrShortId);
  if (modes.sentry === 'mock') {
    const e = mockEvents[id];
    if (!e) throw new Error(`No events for issue ${id}`);
    return compactEvent(e);
  }
  try {
    return compactEvent(await sentryGet(`/organizations/${org}/issues/${id}/events/latest/`));
  } catch (err) {
    if (err.status !== 404) throw err;
    return compactEvent(await sentryGet(`/issues/${id}/events/latest/`)); // older self-hosted Sentry
  }
}

export async function getTagDistribution(idOrShortId, key) {
  const id = await resolveIssueId(idOrShortId);
  if (modes.sentry === 'mock') {
    const values = mockTagValues[id]?.[key] || [];
    return { key, topValues: values.map(([value, count]) => ({ value, count })) };
  }
  const r = await sentryGet(`/organizations/${org}/issues/${id}/tags/${encodeURIComponent(key)}/`);
  return { key, totalValues: r.totalValues, topValues: (r.topValues || []).slice(0, 8).map((v) => ({ value: v.value, count: v.count })) };
}

export async function listReleases({ project, limit = 5 } = {}) {
  if (modes.sentry === 'mock') {
    return mockReleases
      .filter((r) => !project || r.projects.some((p) => p.slug === project))
      .slice(0, limit)
      .map((r) => ({ version: r.version, created: r.dateCreated, newIssues: r.newGroups, commits: r.commitCount }));
  }
  const raw = await sentryGet(`/organizations/${org}/releases/`, { project: await projectId(project), per_page: limit });
  return raw.slice(0, limit).map((r) => ({ version: r.version, created: r.dateCreated, newIssues: r.newGroups, commits: r.commitCount }));
}