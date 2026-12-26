// Runs against a real MongoDB. Skipped unless TEST_MONGO_URI is set, for example with the dev
// database from compose.yaml (see README). Each run uses and then drops its own database.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { migrationStatus, runMigrations } from '../src/migrations.js';
import { applySeed } from '../src/seeds.js';
import { Category, Department } from '../src/models.js';

const baseUri = process.env.TEST_MONGO_URI;
const skip = baseUri ? false : 'set TEST_MONGO_URI to run database tests';

before(async () => {
  if (skip) return;
  const dbName = `vts_test_${process.pid}_${Date.now()}`;
  await mongoose.connect(baseUri, { dbName, autoIndex: false, serverSelectionTimeoutMS: 5000 });
});

after(async () => {
  if (skip) return;
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('migrations create the indexes once and record what ran', { skip }, async () => {
  const db = mongoose.connection.db;
  assert.deepEqual(await runMigrations(db), [
    '001-initial-indexes',
    '002-master-data',
    '003-intake-and-accounts',
    '004-speech-usage',
    '005-routing',
    '006-work-queue',
    '007-notifications',
    '008-reports-and-settings-history',
    '009-linked-tickets',
    '010-department-queues',
    '011-default-password',
    '012-recordings',
  ]);
  assert.deepEqual(await runMigrations(db), [], 'a second run applies nothing');

  const status = await migrationStatus(db);
  assert.ok(status.every((item) => item.applied && !item.changedSinceApplied));

  const ticketIndexes = (await db.collection('tickets').indexes()).map((index) => index.name);
  assert.ok(!ticketIndexes.includes('hod_1_status_1_createdAt_-1'), 'removed by 010');
  assert.ok(ticketIndexes.includes('group_1'));
  const employeeIndex = (await db.collection('employees').indexes()).find(
    (index) => index.name === 'employeeId_1',
  );
  assert.equal(employeeIndex.unique, true);
});

test('the migrations build exactly the indexes the models declare', { skip }, async () => {
  for (const model of Object.values(mongoose.models)) {
    await model.createCollection(); // diffIndexes needs the collection to exist
    const { toCreate, toDrop } = await model.diffIndexes();
    assert.deepEqual({ toCreate, toDrop }, { toCreate: [], toDrop: [] }, model.modelName);
  }
});

test('a held lock stops a concurrent migration run', { skip }, async () => {
  const db = mongoose.connection.db;
  await db.collection('schema_migrations_lock').insertOne({ _id: 'migration-lock' });
  await assert.rejects(runMigrations(db), /holds the lock/);
  await db.collection('schema_migrations_lock').deleteMany({});
});

test('seeding is idempotent and matches records by code', { skip }, async () => {
  const seed = {
    departments: [{ code: 'it', name: 'IT' }],
    categories: [{ code: 'it-printer', name: 'Printers', department: 'IT', keywords: ['printer'] }],
  };
  const first = await applySeed(seed);
  assert.deepEqual(first.departments, { inserted: 1, updated: 0, unchanged: 0 });
  assert.deepEqual(first.categories, { inserted: 1, updated: 0, unchanged: 0 });

  const second = await applySeed(seed);
  assert.deepEqual(second.departments, { inserted: 0, updated: 0, unchanged: 1 });
  assert.deepEqual(second.categories, { inserted: 0, updated: 0, unchanged: 1 });

  seed.categories[0].keywords.push('printing');
  const third = await applySeed(seed);
  assert.deepEqual(third.categories, { inserted: 0, updated: 1, unchanged: 0 });
  const category = await Category.findOne({ code: 'IT-PRINTER' }).lean();
  assert.deepEqual(category.keywords, ['printer', 'printing']);

  await assert.rejects(
    applySeed({ categories: [{ code: 'X', name: 'X', department: 'NOPE', keywords: [] }] }),
    /unknown department NOPE/,
  );
});

test(
  'a seed links HR departments as staff by code, and refuses unknown ones',
  { skip },
  async () => {
    const hr = await Department.create({ code: 'SEED-HR-IT', name: 'Seed HR IT' });
    const seed = {
      departments: [{ code: 'SEED-IT', name: 'Seed IT', staffDepartments: ['seed-hr-it'] }],
    };
    assert.deepEqual((await applySeed(seed)).staffLinks, { inserted: 0, updated: 1, unchanged: 0 });
    assert.deepEqual((await applySeed(seed)).staffLinks, { inserted: 0, updated: 0, unchanged: 1 });
    const linked = await Department.findOne({ code: 'SEED-IT' }).lean();
    assert.deepEqual(linked.staffDepartments.map(String), [hr.id]);

    // A file that says nothing about staff leaves the links alone.
    await applySeed({ departments: [{ code: 'SEED-IT', name: 'Seed IT' }] });
    assert.equal((await Department.findOne({ code: 'SEED-IT' }).lean()).staffDepartments.length, 1);

    for (const wrong of ['NOT-IMPORTED', 'SEED-IT'])
      await assert.rejects(
        applySeed({
          departments: [{ code: 'SEED-IT', name: 'Seed IT', staffDepartments: [wrong] }],
        }),
        /run the HR import first/,
      );
  },
);

test('migration 002 upgrades Phase 1 departments and is safe to re-run', { skip }, async () => {
  const { up } = await import('../migrations/002-master-data.js');
  const db = mongoose.connection.db;
  const hod = new mongoose.Types.ObjectId();
  const { insertedIds } = await db.collection('departments').insertMany([
    { code: 'P1-SERVICE', name: 'Phase 1 service', hod, active: true },
    { code: 'P1-HOME', name: 'Phase 1 home', active: true },
  ]);
  await db.collection('categories').insertOne({
    code: 'P1-CAT',
    name: 'Phase 1 category',
    keywords: [],
    department: insertedIds[0],
  });

  await up(db);
  await up(db);

  const service = await db.collection('departments').findOne({ _id: insertedIds[0] });
  const home = await db.collection('departments').findOne({ _id: insertedIds[1] });
  assert.equal(service.receivesTickets, true);
  assert.equal(home.receivesTickets, false);
  const assignments = await db
    .collection('hod_assignments')
    .find({ department: insertedIds[0] })
    .toArray();
  assert.equal(assignments.length, 1);
  assert.deepEqual(
    [assignments[0].role, String(assignments[0].employee)],
    ['PRIMARY', String(hod)],
  );
});

test(
  'migration 010 moves HoD ownership to department queues and is safe to re-run',
  { skip },
  async () => {
    const { up } = await import('../migrations/010-department-queues.js');
    const db = mongoose.connection.db;
    const hod = new mongoose.Types.ObjectId();
    const helper = new mongoose.Types.ObjectId();
    const { insertedId: employee } = await db
      .collection('employees')
      .insertOne({ employeeId: 'M010-HOD', name: 'Former HoD', role: 'HOD', active: true });
    const { insertedId: department } = await db.collection('departments').insertOne({
      code: 'M010',
      name: 'Migration 010',
      receivesTickets: true,
      hod: employee,
      backupHod: hod,
      active: true,
    });
    const base = { department, requester: helper, routing: 'AUTO', events: [] };
    const { insertedIds } = await db.collection('tickets').insertMany([
      { ...base, number: 'M010-1', status: 'IN_PROGRESS', hod: employee },
      { ...base, number: 'M010-2', status: 'ASSIGNED', hod: employee },
      { ...base, number: 'M010-3', status: 'IN_PROGRESS', hod: employee, assignee: helper },
    ]);

    await up(db);
    await up(db);

    const tickets = await db
      .collection('tickets')
      .find({ _id: { $in: Object.values(insertedIds) } })
      .sort({ number: 1 })
      .toArray();
    assert.deepEqual(
      tickets.map((t) => [t.number, t.hod, t.assignee && String(t.assignee)]),
      [
        ['M010-1', undefined, String(employee)], // work in progress stays with them
        ['M010-2', undefined, undefined], // waits in the department queue
        ['M010-3', undefined, String(helper)],
      ],
    );
    const after = await db.collection('departments').findOne({ _id: department });
    assert.equal(after.hod, undefined);
    assert.equal(after.backupHod, undefined);
    assert.equal((await db.collection('employees').findOne({ _id: employee })).role, 'EMPLOYEE');
  },
);
