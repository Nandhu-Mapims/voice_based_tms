// Creates the first admin once. Refuses to overwrite an existing account.
// Set BOOTSTRAP_ADMIN_ID, BOOTSTRAP_ADMIN_PASSWORD (12+ characters) and optionally
// BOOTSTRAP_ADMIN_NAME in the shell, run `npm run bootstrap-admin`, then clear the variables.
import { runScript } from './cli.js';
import { Employee } from './models.js';
import { hashPassword, isAcceptablePassword, MIN_BOOTSTRAP_PASSWORD_LENGTH } from './passwords.js';

await runScript('bootstrap-admin', async ({ logger }) => {
  const employeeId = process.env.BOOTSTRAP_ADMIN_ID?.trim();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!employeeId || !isAcceptablePassword(password, MIN_BOOTSTRAP_PASSWORD_LENGTH))
    throw new Error(
      `Set BOOTSTRAP_ADMIN_ID and BOOTSTRAP_ADMIN_PASSWORD (${MIN_BOOTSTRAP_PASSWORD_LENGTH}+ characters)`,
    );
  if (await Employee.exists({ employeeId }))
    throw new Error('Employee ID already exists; bootstrap does not overwrite accounts');
  await Employee.create({
    employeeId,
    name: process.env.BOOTSTRAP_ADMIN_NAME || 'System Admin',
    role: 'ADMIN',
    passwordHash: await hashPassword(password),
  });
  logger.info({ employeeId }, 'Created admin');
});
