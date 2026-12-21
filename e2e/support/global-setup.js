// Prepares a fresh throwaway database before the browser tests: migrations, the example
// departments and categories, a staff member for every service department (there are no HoDs:
// each department's staff pick its tickets up), two IT staff whose HR department is IT's staff, an admin, employees, and automatic routing so clear tickets reach
// their department at once.
import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { runMigrations } from '../../server/src/migrations.js';
import { Department, Employee, Setting } from '../../server/src/models.js';
import { hashPassword } from '../../server/src/passwords.js';
import { applySeed } from '../../server/src/seeds.js';
import { assertThrowaway, MONGO_URI, PASSWORD } from './env.js';

export const EMPLOYEES = ['E2E-E1', 'E2E-E2', 'E2E-E3', 'E2E-E4', 'E2E-E5', 'E2E-E6'];
export const IT_STAFF = ['E2E-IT1', 'E2E-IT2'];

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
    await Employee.create({
      employeeId: `E2E-STAFF-${department.code}`,
      name: `${department.name} Staff`,
      department: department._id,
      passwordHash,
    });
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
  // IT's staff: everyone in the HR department "Information Technology".
  const itHome = await Department.create({ name: 'Information Technology', code: 'E2E-ITHR' });
  await Department.updateOne({ code: 'IT' }, { $set: { staffDepartments: [itHome._id] } });
  await Employee.insertMany(
    IT_STAFF.map((employeeId, i) => ({
      employeeId,
      name: `IT Engineer ${i + 1}`,
      department: itHome._id,
      passwordHash,
    })),
  );
  // Everyone so far has given their WhatsApp number, so sign-in does not stop to ask for it.
  await Employee.updateMany(
    {},
    { $set: { phone: '+919000000000', phoneVerified: true, phoneVerifiedBy: 'SELF' } },
  );
  // Just imported: on the default password, and one with a number from the HR file.
  await Employee.create({
    employeeId: 'E2E-NEW1',
    name: 'New Joiner',
    designation: 'Technician',
    phone: '+919111111111',
    phoneSource: 'HR_IMPORT',
  });
  await Employee.create({
    employeeId: 'E2E-NEW2',
    name: 'New Nurse',
    passwordHash,
    phone: '+919876543210',
    phoneSource: 'HR_IMPORT',
  });
  await Setting.create({ _id: 'routing.settings', value: { mode: 'AUTO' } });
  await mongoose.disconnect();
}
