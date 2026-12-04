// Recovery drill (plan Phase 10, load and recovery layer). Against a throwaway database in a
// throwaway MongoDB container, it checks three things and prints a report:
//
//   A. MongoDB restarts while employees are submitting. The API stays up, /health/ready reports
//      the outage and recovers, and every submission eventually succeeds exactly once: the
//      client's retry with the same clientRequestId never makes a second ticket.
//   B. The worker catches up the alerts the API could not write during the outage.
//   C. A backlog of alerts (every outbox record set back to PENDING, every alert row deleted)
//      drains even when the worker is killed half-way and started again, and ends with exactly
//      the same alert rows as before: none lost, none twice.
//
//   RECOVERY_MONGO_URI=mongodb://127.0.0.1:27117/vts_recovery \
//   RECOVERY_MONGO_CONTAINER=vts-verify npm run recovery-drill -w server
//
//   RECOVERY_USERS (10)          employees submitting at once
//   RECOVERY_SECONDS (25)        how long they keep submitting, one ticket each every ~1.5 s
//   RECOVERY_RESTART_AFTER (8)   seconds into the traffic when MongoDB is restarted
//   RECOVERY_REPORT              also write the Markdown report to this file
//
// The database name must contain "recovery"; it is dropped at the start and at the end. The
// container is restarted with `docker restart`, so it must keep its data across a restart (no
// tmpfs) and must publish the URI's port: the drill refuses any other container.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { runMigrations } from '../src/migrations.js';
import { Department, Employee, Notification, Setting, Ticket } from '../src/models.js';
import { queueStatus } from '../src/ops/status.js';
import { hashPassword } from '../src/passwords.js';
import { applySeed } from '../src/seeds.js';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const uri = process.env.RECOVERY_MONGO_URI;
const container = process.env.RECOVERY_MONGO_CONTAINER;
const USERS = Number(process.env.RECOVERY_USERS ?? 10);
const SECONDS = Number(process.env.RECOVERY_SECONDS ?? 25);
const RESTART_AFTER = Number(process.env.RECOVERY_RESTART_AFTER ?? 8);
const PASSWORD = 'recovery-drill-password-1';
const ISSUES = [
  'The printer in ward 3 is not printing discharge papers',
  'AC in the OPD waiting area is not cooling',
  'Water leaking from the ceiling near the lift lobby',
  'Computer in the pharmacy counter is very slow',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (!uri || !/recovery/i.test(new URL(uri).pathname))
  fail('Set RECOVERY_MONGO_URI to a throwaway database whose name contains "recovery"');
if (!container) fail('Set RECOVERY_MONGO_CONTAINER to the throwaway MongoDB container to restart');

/** Refuses a container that does not publish the URI's port (it would be the wrong MongoDB). */
async function checkContainer() {
  const port = new URL(uri).port || '27017';
  const { stdout } = await run('docker', ['port', container, '27017']).catch(() => ({
    stdout: '',
  }));
  if (!stdout.split('\n').some((line) => line.trim().endsWith(`:${port}`)))
    fail(
      `Container "${container}" does not publish port ${port} from ${uri}; refusing to restart it`,
    );
}

function childEnv(extra = {}) {
  return {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    NODE_ENV: 'development',
    LOG_LEVEL: 'error',
    MONGO_URI: uri,
    MONGO_AUTO_INDEX: 'false',
    ...extra,
  };
}

/** The real API, from an empty folder so a developer's server/.env is not read. */
async function startApi() {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(here, '../src/index.js')], {
    cwd: os.tmpdir(),
    env: childEnv({
      PORT: String(port),
      JWT_SECRET: crypto.randomBytes(32).toString('hex'),
      RATE_LIMIT_MAX: '1000000',
      ADMIN_MFA_REQUIRED: 'false',
    }),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health/ready`)).ok) return { child, base };
    } catch {
      // not listening yet
    }
    await sleep(200);
  }
  child.kill();
  throw new Error('The API did not start');
}

const startWorker = () =>
  spawn(process.execPath, [path.join(here, '../../worker/src/index.js')], {
    cwd: os.tmpdir(),
    env: childEnv(),
    stdio: ['ignore', 'ignore', 'inherit'],
  });

async function stopProcess(child, signal = 'SIGTERM') {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill(signal);
  await exited;
}

const pendingOutbox = () =>
  Ticket.countDocuments({
    $or: [{ 'events.outbox': 'PENDING' }, { 'messages.outbox': 'PENDING' }],
  });

/** Waits until no outbox record is pending; returns the seconds it took, or null on timeout. */
async function waitForDrain(limitSeconds) {
  const start = performance.now();
  while ((performance.now() - start) / 1000 < limitSeconds) {
    if ((await pendingOutbox()) === 0) return (performance.now() - start) / 1000;
    await sleep(500);
  }
  return null;
}

const alertKeys = async () =>
  (await Notification.find().select('dedupeKey').lean()).map((n) => n.dedupeKey).sort();

async function setUp() {
  await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  await db.dropDatabase();
  await runMigrations(db);
  await applySeed(JSON.parse(await readFile(path.join(here, '../seeds/example.json'), 'utf8')));
  const passwordHash = await hashPassword(PASSWORD);
  for (const department of await Department.find({ receivesTickets: true })) {
    const hod = await Employee.create({
      employeeId: `HOD-${department.code}`,
      name: `Head of ${department.name}`,
      role: 'HOD',
      passwordHash,
    });
    await Department.updateOne({ _id: department._id }, { $set: { hod: hod._id } });
  }
  await Setting.create({ _id: 'routing.settings', value: { mode: 'AUTO' } });
  await Employee.insertMany(
    Array.from({ length: USERS }, (_, i) => ({
      employeeId: `REC${String(i + 1).padStart(3, '0')}`,
      name: `Recovery Drill ${i + 1}`,
      passwordHash,
    })),
  );
}

/** A: employees submit continuously; MongoDB restarts in the middle. */
async function mongoRestart(base) {
  const tokens = [];
  for (let i = 0; i < USERS; i++) {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        employeeId: `REC${String(i + 1).padStart(3, '0')}`,
        password: PASSWORD,
      }),
    });
    tokens.push((await response.json()).token);
  }

  const health = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const at = Date.now();
      const status = await fetch(`${base}/health/ready`, { signal: AbortSignal.timeout(3000) })
        .then((r) => r.status)
        .catch(() => 0);
      health.push({ at, status });
      await sleep(250);
    }
  })();

  const attempts = [];
  const sent = []; // { requestId, employee }
  const acknowledged = new Map(); // clientRequestId -> ticket id
  const start = Date.now();
  const deadline = start + SECONDS * 1000;
  const giveUp = deadline + 90_000;

  let restartAt = null;
  let restartDone = null;
  const restart = (async () => {
    await sleep(RESTART_AFTER * 1000);
    restartAt = Date.now();
    await run('docker', ['restart', '-t', '10', container]);
    restartDone = Date.now();
  })();

  await Promise.all(
    tokens.map(async (token, i) => {
      let n = 0;
      while (Date.now() < deadline) {
        n += 1;
        const clientRequestId = crypto.randomUUID();
        sent.push({ clientRequestId, employee: i });
        // Like the phone: the same request id until the server confirms it.
        while (Date.now() < giveUp) {
          const t0 = Date.now();
          let status = 0;
          let body = null;
          try {
            const response = await fetch(`${base}/api/tickets`, {
              method: 'POST',
              headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
              body: JSON.stringify({
                clientRequestId,
                description: `${ISSUES[(i + n) % ISSUES.length]} (drill ${i + 1}.${n})`,
                location: `Block ${(i % 4) + 1}`,
              }),
              signal: AbortSignal.timeout(30_000),
            });
            status = response.status;
            body = await response.json().catch(() => null);
          } catch {
            // No connection or a timeout: the status stays 0.
          }
          attempts.push({
            at: t0,
            ms: Date.now() - t0,
            status,
            hasRequestId: Boolean(body?.requestId),
          });
          if (status === 200 || status === 201) {
            acknowledged.set(clientRequestId, body._id);
            break;
          }
          await sleep(1000);
        }
        await sleep(1000 + Math.random() * 1000);
      }
    }),
  );
  await restart;
  // Let the sampler see the recovered state for a moment.
  await sleep(1000);
  sampling = false;
  await sampler;

  // The drill's own connection reconnects by itself as well.
  const stored = await Ticket.find({ clientRequestId: { $in: sent.map((s) => s.clientRequestId) } })
    .select('_id clientRequestId')
    .lean();
  const perRequest = new Map();
  for (const t of stored)
    perRequest.set(t.clientRequestId, (perRequest.get(t.clientRequestId) ?? 0) + 1);
  const ackStored = [...acknowledged].filter(([id, ticketId]) =>
    stored.some((t) => t.clientRequestId === id && String(t._id) === ticketId),
  ).length;

  const outage = health.filter((h) => h.status !== 200);
  const failedAttempts = attempts.filter((a) => a.status !== 200 && a.status !== 201);
  const firstOkAfterRestart = attempts.find(
    (a) =>
      restartAt &&
      a.at >= restartAt &&
      (a.status === 200 || a.status === 201) &&
      a.at > (restartDone ?? 0),
  );
  const replays = attempts.filter((a) => a.status === 200).length;
  return {
    submissions: sent.length,
    attempts: attempts.length,
    acknowledged: acknowledged.size,
    ackStored,
    stored: stored.length,
    duplicates: [...perRequest.values()].filter((count) => count > 1).length,
    missing: sent.length - perRequest.size,
    failedAttempts: failedAttempts.length,
    failedStatuses: failedAttempts.reduce(
      (acc, a) => ({ ...acc, [a.status]: (acc[a.status] ?? 0) + 1 }),
      {},
    ),
    failedWithoutRequestId: failedAttempts.filter((a) => a.status >= 500 && !a.hasRequestId).length,
    replays,
    slowestMs: Math.max(0, ...attempts.map((a) => a.ms)),
    restartSeconds: restartAt && restartDone ? (restartDone - restartAt) / 1000 : null,
    readyDownSeconds: outage.length ? (outage.at(-1).at - outage[0].at) / 1000 + 0.25 : 0,
    readyAtEnd: health.at(-1)?.status === 200,
    recoveredSeconds:
      firstOkAfterRestart && restartDone ? (firstOkAfterRestart.at - restartDone) / 1000 : null,
  };
}

async function main() {
  await checkContainer();
  await setUp();
  const { child: apiProcess, base } = await startApi();

  const a = await mongoRestart(base);
  const apiAlive = apiProcess.exitCode === null;
  await stopProcess(apiProcess);

  // B: whatever the API could not dispatch during the outage is left for the worker.
  const missedByApi = await pendingOutbox();
  let worker = startWorker();
  const catchUpSeconds = await waitForDrain(120);
  // Triage tickets alert nobody in the app (the receipt is WhatsApp only, and admins work the
  // triage queue); every ticket with an owner must have alerted that owner.
  const triage = await Ticket.countDocuments({ hod: null });
  const ownedWithoutAlert = await Ticket.countDocuments({
    hod: { $ne: null },
    _id: { $nin: await Notification.distinct('ticket', { kind: 'ASSIGNED' }) },
  });
  const before = await alertKeys();

  // C: a backlog of every ticket, and a worker killed half-way through it.
  await stopProcess(worker);
  await Notification.deleteMany({});
  for (const field of ['events', 'messages'])
    await Ticket.updateMany(
      { [`${field}.outbox`]: 'DONE' },
      { $set: { [`${field}.$[r].outbox`]: 'PENDING' } },
      { arrayFilters: [{ 'r.outbox': 'DONE' }] },
    );
  const backlog = await pendingOutbox();
  const drainStart = performance.now();
  worker = startWorker();
  while ((await Notification.estimatedDocumentCount()) < before.length / 3) await sleep(100);
  await stopProcess(worker, 'SIGKILL');
  const atKill = await Notification.countDocuments();
  worker = startWorker();
  const drained = await waitForDrain(300);
  const drainSeconds = (performance.now() - drainStart) / 1000;
  const after = await alertKeys();
  // Wait for the restarted worker's heartbeat, then ask the same question as ops-status.
  await sleep(2000);
  const status = await queueStatus();
  await stopProcess(worker);

  const sameAlerts = before.length === after.length && before.every((key, i) => key === after[i]);
  const checks = [
    ['API process stayed up through the MongoDB restart', apiAlive],
    ['/health/ready reported the outage', a.readyDownSeconds > 0],
    ['/health/ready recovered', a.readyAtEnd],
    ['Every submission stored exactly once', a.missing === 0 && a.duplicates === 0],
    [
      'Every acknowledged ticket is in the database',
      a.ackStored === a.acknowledged && a.acknowledged === a.submissions,
    ],
    ['Every 5xx answer carried a request id', a.failedWithoutRequestId === 0],
    ['The worker caught up the alerts missed during the outage', catchUpSeconds !== null],
    ['Every assigned ticket alerted its owner', ownedWithoutAlert === 0],
    ['Backlog drained after the worker was killed and restarted', drained !== null],
    ['Same alert rows after the backlog as before: none lost, none twice', sameAlerts],
    ['ops-status is clean afterwards', status.ok],
  ];

  const report = [
    `# Recovery drill, ${new Date().toISOString()}`,
    '',
    `${USERS} employees submitting for ${SECONDS} s (one ticket each every 1–2 s, retrying with the same request id until confirmed); MongoDB container restarted after ${RESTART_AFTER} s. Node ${process.version}.`,
    '',
    '## A. MongoDB restart during traffic',
    '',
    `- Submissions: ${a.submissions}; HTTP attempts: ${a.attempts}; acknowledged: ${a.acknowledged}; stored: ${a.stored}; missing: ${a.missing}; duplicates: ${a.duplicates}`,
    `- Failed attempts during the outage: ${a.failedAttempts} ${JSON.stringify(a.failedStatuses)} (0 = no connection or timeout); replays answered 200 with the existing ticket: ${a.replays}`,
    `- \`docker restart\` took ${a.restartSeconds?.toFixed(1)} s; /health/ready was not 200 for ${a.readyDownSeconds.toFixed(1)} s; first stored submission ${a.recoveredSeconds?.toFixed(1) ?? '–'} s after the restart finished; slowest attempt ${a.slowestMs} ms`,
    '',
    '## B. Alerts missed during the outage',
    '',
    `- Tickets with pending outbox records after the outage: ${missedByApi}; the worker cleared them in ${catchUpSeconds?.toFixed(1) ?? 'more than 120'} s`,
    `- Assigned tickets without an ASSIGNED alert: ${ownedWithoutAlert} (${triage} in triage, which alert nobody in the app); alert rows: ${before.length}`,
    '',
    '## C. Backlog with a worker restart',
    '',
    `- Backlog: ${backlog} tickets with pending outbox records, all ${before.length} alert rows deleted`,
    `- Worker killed at ${atKill} rows and started again; outbox ${drained === null ? 'NOT drained within 300 s' : 'empty'} ${drainSeconds.toFixed(1)} s after the first start`,
    `- Alert rows afterwards: ${after.length} (${sameAlerts ? 'identical to before' : 'DIFFERENT from before'})`,
    `- ops-status: ${status.ok ? 'ok' : status.problems.map((p) => p.code).join(', ')}`,
    '',
    '## Result',
    '',
    ...checks.map(([name, ok]) => `- ${ok ? 'PASS' : 'FAIL'}: ${name}`),
    '',
  ].join('\n');

  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  console.log(report);
  if (process.env.RECOVERY_REPORT) await writeFile(process.env.RECOVERY_REPORT, report);
  process.exitCode = checks.every(([, ok]) => ok) ? 0 : 1;
}

await main();
