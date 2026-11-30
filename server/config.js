import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Always load server/.env, whichever folder the app is started from.
export const envFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
export const envFileFound = fs.existsSync(envFile);
dotenv.config({ path: envFile });

const env = process.env;

export const config = {
  port: Number(env.PORT || 4000),

  sentry: {
    host: (env.SENTRY_HOST || 'https://sentry.io').replace(/\/$/, ''),
    // Same user auth token works for the REST API and the MCP server.
    token: env.SENTRY_AUTH_TOKEN || env.SENTRY_ACCESS_TOKEN || '',
    org: env.SENTRY_ORG || '',
  },

  mcp: {
    // remote = Sentry's hosted server (mcp.sentry.dev); stdio = run @sentry/mcp-server locally; off = REST tools
    mode: (env.MCP_MODE || 'off').toLowerCase(),
    // Read-only by default. Add "seer" if your plan has Seer. Never add "triage" unless you want the agent editing issues.
    skills: env.MCP_SKILLS || 'inspect',
    remoteUrl: (env.MCP_REMOTE_URL || 'https://mcp.sentry.dev/mcp').replace(/\/$/, ''),
  },

  jira: {
    baseUrl: (env.JIRA_BASE_URL || '').replace(/\/$/, ''),
    email: env.JIRA_EMAIL || '',
    token: env.JIRA_API_TOKEN || '',
    projectKey: env.JIRA_PROJECT_KEY || '',
    issueType: env.JIRA_ISSUE_TYPE || 'Bug',
    setPriority: (env.JIRA_SET_PRIORITY || 'true') === 'true',
  },

  // Outgoing email (SMTP). Gmail: smtp.gmail.com / 465 / an App Password. Office 365: smtp.office365.com / 587.
  mail: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 465),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || env.SMTP_USER || '',
  },

  // Daily leadership briefing
  briefing: {
    enabled: (env.BRIEFING_ENABLED || 'false') === 'true',
    cron: env.BRIEFING_CRON || '0 8 * * *', // every day 08:00. Weekdays only: 0 8 * * 1-5
    timezone: env.BRIEFING_TZ || 'Asia/Kolkata',
    to: (env.BRIEFING_TO || '').split(',').map((s) => s.trim()).filter(Boolean),
    adminTo: (env.BRIEFING_ADMIN_TO || '').split(',').map((s) => s.trim()).filter(Boolean), // told when a run fails
    title: env.BRIEFING_TITLE || 'Site health briefing',
    dryRun: (env.BRIEFING_DRY_RUN || 'false') === 'true', // write HTML to server/data/briefings instead of emailing
  },

  anthropic: {
    apiKey: env.ANTHROPIC_API_KEY || '',
    model: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    maxSteps: Number(env.AGENT_MAX_STEPS || 16),
  },
};

// Each integration falls back to a mock when its credentials are missing,
// so the app runs end-to-end before you add any keys.
export const modes = {
  sentry: config.sentry.token && config.sentry.org ? 'live' : 'mock',
  jira:
    config.jira.baseUrl && config.jira.email && config.jira.token && config.jira.projectKey
      ? 'live'
      : 'mock',
  agent: config.anthropic.apiKey ? 'claude' : 'demo',
  mcp: ['remote', 'stdio'].includes(config.mcp.mode) && config.sentry.token ? config.mcp.mode : 'off',
};
