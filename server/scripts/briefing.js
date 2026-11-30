// Run the briefing once from the command line.
//   npm run briefing:preview   → generate and save HTML only (nothing is emailed)
//   npm run briefing:send      → generate and email it now
// Use this form from system cron / launchd if you don't keep the server running.
import { generateBriefing } from '../src/briefing.js';
import { closeMcp } from '../src/sentryMcp.js';

const send = process.argv.includes('--send');
let code = 0;
try {
  const r = await generateBriefing({ send });
  if (r.ok) {
    console.log(`Briefing ${r.status.toUpperCase()} · ${r.issues} issue(s) · ${r.note}`);
    console.log(`Subject: ${r.subject}`);
    console.log(`Saved:   ${r.file}`);
  } else {
    console.error(`Briefing NOT generated: ${r.reason}`);
    code = 1;
  }
} catch (err) {
  console.error(err.message);
  code = 1;
} finally {
  await closeMcp();
  process.exit(code);
}
