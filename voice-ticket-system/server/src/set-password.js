// Rotates one account's password and ends that account's existing sessions.
// Set SET_PASSWORD_EMPLOYEE_ID and SET_PASSWORD (12+ characters) in the shell,
// run `npm run set-password`, then clear the variables.
import { runScript } from './cli.js';
import { Employee } from './models.js';
import { hashPassword, isAcceptablePassword, MIN_PASSWORD_LENGTH } from './passwords.js';

await runScript('set-password', async ({ logger }) => {
  const employeeId = process.env.SET_PASSWORD_EMPLOYEE_ID?.trim();
  const password = process.env.SET_PASSWORD;
  if (!employeeId || !isAcceptablePassword(password))
    throw new Error(
      `Set SET_PASSWORD_EMPLOYEE_ID and SET_PASSWORD (${MIN_PASSWORD_LENGTH}+ characters)`,
    );
  const result = await Employee.updateOne(
    { employeeId },
    { $set: { passwordHash: await hashPassword(password) }, $inc: { sessionVersion: 1 } },
  );
  if (!result.matchedCount) throw new Error(`No employee with ID ${employeeId}`);
  logger.info({ employeeId }, 'Password changed; existing sessions ended');
});
