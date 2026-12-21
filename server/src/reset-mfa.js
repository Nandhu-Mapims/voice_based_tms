// Turns off one account's two-step sign-in and ends its sessions, for when no other admin can do
// it from the Employees page (for example the only admin lost their phone). The person sets it up
// again at the next sign-in. Set RESET_MFA_EMPLOYEE_ID and RESET_MFA_REASON, run
// `npm run reset-mfa`, then clear the variables.
import { recordAudit } from './audit.js';
import { runScript } from './cli.js';
import { Employee } from './models.js';

await runScript('reset-mfa', async ({ logger }) => {
  const employeeId = process.env.RESET_MFA_EMPLOYEE_ID?.trim();
  const reason = process.env.RESET_MFA_REASON?.trim();
  if (!employeeId || !reason || reason.length < 3)
    throw new Error('Set RESET_MFA_EMPLOYEE_ID and RESET_MFA_REASON');
  const employee = await Employee.findOneAndUpdate(
    { employeeId, 'mfa.enabledAt': { $exists: true } },
    { $unset: { mfa: 1 }, $inc: { sessionVersion: 1 } },
  );
  if (!employee) throw new Error(`No employee ${employeeId} with two-step sign-in on`);
  await recordAudit({
    action: 'MFA_RESET',
    entity: 'Employee',
    entityId: employee._id,
    reason: `Server script: ${reason}`,
    changes: { mfa: { from: 'on', to: 'off' } },
  });
  logger.info({ employeeId }, 'Two-step sign-in reset; existing sessions ended');
});
