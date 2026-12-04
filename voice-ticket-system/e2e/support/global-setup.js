// Prepares a fresh throwaway database before the browser tests: migrations, the example
// departments and categories, a HoD for every service department, an admin, employees, and
// automatic routing so clear tickets reach their HoD at once.
import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { runMigrations } from '../../server/src/migrations.js';
import { Department, Employee, Setting } from '../../server/src/models.js';
import { hashPassword } from '../../server/src/passwords.js';
import { applySeed } from '../../server/src/seeds.js';
import { assertThrowaway, MONGO_URI, PASSWORD } from './env.js';

export const EMPLOYEES = ['E2E-E1', 'E2E-E2', 'E2E-E3', 'E2E-E4', 'E2E-E5', 'E2E-E6'];

export default async function globalSetup() {
  assertThrowaway(MONGO_URI);
  await mongoose.connect(MONGO_URI, { autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  await db.dropDatabase();
  await runMigrations(db);
  const seed = new URL('../../server/seeds/example.json', import.meta.url);
  await applySeed(JSON.parse(await readFile(seed, 'utf8')));

  const passwordHash = await hashPassword(PASSWORD);
  for (const department of await Department.find({ receivesTickets: true })) {
    const hod = await Employee.create({
      employeeId: `E2E-HOD-${department.code}`,
      name: `${department.name} Head`,
      role: 'HOD',
      passwordHash,
    });
    await Department.updateOne({ _id: department._id }, { $set: { hod: hod._id } });
  }
  await Employee.create({
    employeeId: 'E2E-ADMIN',
    name: 'E2E Admin',
    role: 'ADMIN',
    passwordHash,
  });
  await Employee.insertMany(
    EMPLOYEES.map((employeeId, i) => ({ employeeId, name: `Ward Staff ${i + 1}`, passwordHash })),
  );
  await Setting.create({ _id: 'routing.settings', value: { mode: 'AUTO' } });
  await mongoose.disconnect();
}
