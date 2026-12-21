// Removes patient details (or other text that must not be kept) from one ticket: the description,
// chosen messages and chosen attachments. For when an identifier was sent despite the warning.
// The removed text is not kept anywhere; the ticket records that a redaction happened, by whom
// (the server operator) and why, and an audit event is written. Restore from a backup taken
// before the redaction is the only way back, so check the ticket number first.
//
//   REDACT_TICKET=TKT-...           the ticket number (required)
//   REDACT_REASON="..."             why, e.g. the privacy request reference (required)
//   REDACT_DESCRIPTION=true         replace the description
//   REDACT_MESSAGES=<id>,<id>       message ids to replace (from the ticket's JSON)
//   REDACT_ATTACHMENTS=<id>|all     attachment file ids to delete
//   npm run redact-ticket
import { runScript } from './cli.js';
import { redactTicket } from './tickets/redact.js';

const list = (value) =>
  String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

await runScript('redact-ticket', async ({ logger }) => {
  const number = process.env.REDACT_TICKET?.trim();
  const reason = process.env.REDACT_REASON?.trim() ?? '';
  if (!number || reason.length < 3) throw new Error('Set REDACT_TICKET and REDACT_REASON');
  const removed = await redactTicket({
    number,
    reason: `Server script: ${reason}`,
    description: process.env.REDACT_DESCRIPTION === 'true',
    messages: list(process.env.REDACT_MESSAGES),
    attachments: list(process.env.REDACT_ATTACHMENTS),
  });
  logger.info({ ticket: number, removed }, 'Ticket redacted');
});
