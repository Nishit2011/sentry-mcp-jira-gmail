// Tiny JSON-file store. Swap for SQLite/Postgres when you outgrow it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const file = path.join(dir, 'store.json');

const empty = { runs: [], insights: [], tickets: [] };
let db = { ...empty };

try {
  db = { ...empty, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
} catch {
  /* first run */
}

function save() {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 2));
}

export const store = {
  get: () => db,

  addRun(run) {
    db.runs.unshift(run);
    db.runs = db.runs.slice(0, 50);
    save();
  },
  updateRun(id, patch) {
    const r = db.runs.find((x) => x.id === id);
    if (r) Object.assign(r, patch);
    save();
  },

  addInsight(insight) {
    db.insights.unshift(insight);
    save();
    return insight;
  },
  updateInsight(id, patch) {
    const i = db.insights.find((x) => x.id === id);
    if (!i) return null;
    Object.assign(i, patch);
    save();
    return i;
  },
  findInsight: (id) => db.insights.find((x) => x.id === id),

  addTicket(ticket) {
    db.tickets.unshift(ticket);
    save();
    return ticket;
  },
  ticketForIssue: (sentryShortId) => db.tickets.find((t) => t.sentryIssues?.includes(sentryShortId)),
};
