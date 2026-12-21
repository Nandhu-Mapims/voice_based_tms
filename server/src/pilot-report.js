// Writes the pilot and routing evaluation report (Markdown) for a period: unowned cases (the
// go-live gate), volume, SLA, routing and misroutes, rule versions, employee feedback and voice.
// Figures and ticket numbers only; see src/pilot/report.js.
//
//   PILOT_FROM=2027-01-04 PILOT_TO=2027-01-22 PILOT_OUT=pilot-report.md npm run pilot-report
//
// Dates are India time and inclusive; PILOT_TO defaults to today, PILOT_FROM to 30 days before.
// Without PILOT_OUT the report is printed. Exit code 2 when the unowned-cases gate fails.
import { writeFile } from 'node:fs/promises';
import { runScript } from './cli.js';
import { pilotMarkdown, pilotReport } from './pilot/report.js';

await runScript('pilot-report', async ({ logger }) => {
  const report = await pilotReport({
    from: process.env.PILOT_FROM || undefined,
    to: process.env.PILOT_TO || undefined,
  });
  const markdown = pilotMarkdown(report);
  if (process.env.PILOT_OUT) {
    await writeFile(process.env.PILOT_OUT, markdown);
    logger.info({ file: process.env.PILOT_OUT, gate: report.gate }, 'Pilot report written');
  } else process.stdout.write(markdown);
  if (!report.gate.pass) process.exitCode = 2;
});
