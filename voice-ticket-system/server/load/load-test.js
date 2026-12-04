// Load test (plan Phase 9): many employees recording and submitting at the same moment.
// It starts the real API as its own process against a throwaway database, with a local stand-in
// for Sarvam that answers after a realistic delay (no credits are used), then sends bursts of
// simultaneous transcriptions and ticket submissions. It samples MongoDB's queue and connections
// throughout, waits for the alert outbox to drain, and prints a report.
//
//   LOAD_MONGO_URI=mongodb://127.0.0.1:27117/vts_load npm run load-test -w server
//
//   LOAD_USERS (60)         employees acting at once in each burst
//   LOAD_BURSTS (3)         bursts, LOAD_PAUSE_MS (5000) apart
//   LOAD_SARVAM_MS (1500)   stand-in Sarvam reply time (±40 %)
//   LOAD_REPORT             also write the Markdown report to this file
//   LOAD_NODE_ARGS          extra node options for the API, e.g. --cpu-prof --cpu-prof-dir=prof
//
// The database name must contain "load"; it is dropped at the start and at the end.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { runMigrations } from '../src/migrations.js';
import { Department, Employee, Setting, Ticket } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';
import { applySeed } from '../src/seeds.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const uri = process.env.LOAD_MONGO_URI;
const USERS = Number(process.env.LOAD_USERS ?? 60);
const BURSTS = Number(process.env.LOAD_BURSTS ?? 3);
const PAUSE_MS = Number(process.env.LOAD_PAUSE_MS ?? 5000);
const SARVAM_MS = Number(process.env.LOAD_SARVAM_MS ?? 1500);
const PASSWORD = 'load-test-password-1';

if (!uri || !/load/i.test(new URL(uri).pathname)) {
  console.error('Set LOAD_MONGO_URI to a throwaway database whose name contains "load"');
  process.exit(1);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};

/** 3 seconds of a quiet 440 Hz tone, 16 kHz mono 16-bit WAV. */
function wav(seconds = 3, rate = 16000) {
  const samples = seconds * rate;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0, 'latin1');
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8, 'latin1');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'latin1');
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    buffer.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return buffer;
}

const ISSUES = [
  'The printer in ward 3 is not printing discharge papers',
  'AC in the OPD waiting area is not cooling',
  'Wheelchair needed urgently at the casualty entrance',
  'Water leaking from the ceiling near the lift lobby',
  'Computer in the pharmacy counter is very slow',
  'Bed lights in ward 6 are not working',
];

/** Stand-in for Sarvam: reads the upload, waits, answers like the real API. */
async function startSarvamStub() {
  let calls = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', async () => {
      calls += 1;
      await sleep(SARVAM_MS * (0.6 + Math.random() * 0.8));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          request_id: crypto.randomUUID(),
          transcript: ISSUES[calls % ISSUES.length],
          language_code: 'en-IN',
          language_probability: 0.93,
        }),
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: server.address().port, calls: () => calls };
}

async function startApi(sarvamPort) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  // From an empty folder, so a developer's server/.env is not read into the test.
  const child = spawn(
    process.execPath,
    [
      ...(process.env.LOAD_NODE_ARGS?.split(' ').filter(Boolean) ?? []),
      path.join(here, '../src/index.js'),
    ],
    {
      cwd: os.tmpdir(),
      env: {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        NODE_ENV: 'development',
        LOG_LEVEL: 'warn',
        PORT: String(port),
        MONGO_URI: uri,
        MONGO_AUTO_INDEX: 'false',
        JWT_SECRET: crypto.randomBytes(32).toString('hex'),
        SARVAM_API_KEY: 'load-test',
        SARVAM_URL: `http://localhost:${sarvamPort}/speech-to-text`,
        // One test machine stands in for a whole hospital network.
        RATE_LIMIT_MAX: '1000000',
        SARVAM_RATE_LIMIT_PER_EMPLOYEE: '1000',
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health/ready`)).ok) return { child, base: `${base}/api` };
    } catch {
      // not listening yet
    }
    await sleep(200);
  }
  child.kill();
  throw new Error('The API did not start');
}

/** MongoDB's own view while the load runs: queued operations, connections, operations/s. */
function startSampler(db) {
  const samples = [];
  let stop = false;
  const loop = (async () => {
    while (!stop) {
      const s = await db.admin().command({ serverStatus: 1 });
      samples.push({
        at: Date.now(),
        queue: s.globalLock?.currentQueue?.total ?? 0,
        active: s.globalLock?.activeClients?.total ?? 0,
        connections: s.connections?.current ?? 0,
        ops: Object.values(s.opcounters ?? {}).reduce((a, b) => a + Number(b), 0),
        residentMb: s.mem?.resident ?? 0,
      });
      await sleep(250);
    }
  })();
  return {
    samples,
    async stop() {
      stop = true;
      await loop;
    },
  };
}

async function main() {
  await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  await db.dropDatabase();
  await runMigrations(db);
  await applySeed(JSON.parse(await readFile(path.join(here, '../seeds/example.json'), 'utf8')));
  const passwordHash = await hashPassword(PASSWORD);
  // Every receiving department gets a head and routing is automatic, so tickets are assigned,
  // SLA clocks start and alerts are written, as in production.
  for (const department of await Department.find({ receivesTickets: true })) {
    const hod = await Employee.create({
      employeeId: `HOD-${department.code}`,
      name: `Head of ${department.name}`,
      role: 'HOD',
      passwordHash,
    });
    await Department.updateOne({ _id: department._id }, { $set: { hod: hod._id } });
  }
  await Employee.create({
    employeeId: 'LOAD-ADMIN',
    name: 'Load Admin',
    role: 'ADMIN',
    passwordHash,
  });
  await Setting.create({ _id: 'routing.settings', value: { mode: 'AUTO' } });
  await Employee.insertMany(
    Array.from({ length: USERS }, (_, i) => ({
      employeeId: `LOAD${String(i + 1).padStart(4, '0')}`,
      name: `Load Test ${i + 1}`,
      passwordHash,
    })),
  );

  const sarvam = await startSarvamStub();
  const { child, base } = await startApi(sarvam.port);
  const results = [];
  const timed = async (op, fn) => {
    const start = performance.now();
    let status = 0;
    try {
      const response = await fn();
      status = response.status;
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    } finally {
      results.push({ op, status, ms: performance.now() - start });
    }
  };

  // Sign-ins are part of a morning rush too, but bcrypt is meant to be slow: 10 at a time.
  const tokens = [];
  for (let i = 0; i < USERS; i += 10) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(10, USERS - i) }, (_, j) =>
        timed('login', () =>
          fetch(`${base}/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              employeeId: `LOAD${String(i + j + 1).padStart(4, '0')}`,
              password: PASSWORD,
            }),
          }),
        ),
      ),
    );
    tokens.push(...batch.map((r) => r?.token));
  }

  const audio = wav();
  const sampler = startSampler(db);
  const before = (await db.admin().command({ serverStatus: 1 })).opcounters;
  const runStart = performance.now();

  for (let burst = 0; burst < BURSTS; burst++) {
    await Promise.all(
      tokens.map(async (token, i) => {
        const auth = { authorization: `Bearer ${token}` };
        // Half the employees speak, half type, all at the same moment.
        let voice;
        let description = `${ISSUES[i % ISSUES.length]} (burst ${burst + 1}, employee ${i + 1})`;
        if (i % 2 === 0) {
          const form = new FormData();
          form.append('audio', new Blob([audio], { type: 'audio/wav' }), 'rec.wav');
          form.append('languageCode', 'unknown');
          const transcribed = await timed('transcribe', () =>
            fetch(`${base}/transcribe`, { method: 'POST', headers: auth, body: form }),
          );
          if (transcribed) {
            voice = { transcriptionIds: [transcribed.transcriptionId], editedPercent: 0 };
            description = `${transcribed.transcript} (burst ${burst + 1}, employee ${i + 1})`;
          }
        }
        await timed('submit', () =>
          fetch(`${base}/tickets`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json' },
            body: JSON.stringify({
              clientRequestId: crypto.randomUUID(),
              description,
              location: `Block ${(i % 4) + 1}`,
              voice,
            }),
          }),
        );
        await timed('my-tickets', () => fetch(`${base}/tickets?scope=mine`, { headers: auth }));
      }),
    );
    if (burst < BURSTS - 1) await sleep(PAUSE_MS);
  }
  const loadSeconds = (performance.now() - runStart) / 1000;

  // Alerts for the new tickets are written by the API straight after each save.
  const drainStart = performance.now();
  let pendingOutbox = -1;
  for (let i = 0; i < 120; i++) {
    pendingOutbox = await Ticket.countDocuments({
      $or: [{ 'events.outbox': 'PENDING' }, { 'messages.outbox': 'PENDING' }],
    });
    if (pendingOutbox === 0) break;
    await sleep(250);
  }
  const drainSeconds = (performance.now() - drainStart) / 1000;
  await sampler.stop();
  const after = (await db.admin().command({ serverStatus: 1 })).opcounters;
  const tickets = await Ticket.countDocuments();
  const assigned = await Ticket.countDocuments({ status: 'ASSIGNED' });
  const notifications = await db.collection('notifications').countDocuments();

  child.kill();
  sarvam.server.close();
  await db.dropDatabase();
  await mongoose.disconnect();

  const ops = ['login', 'transcribe', 'submit', 'my-tickets'].map((op) => {
    const rows = results.filter((r) => r.op === op);
    const ok = rows.filter((r) => r.status >= 200 && r.status < 300);
    const errors = {};
    for (const r of rows.filter((x) => !(x.status >= 200 && x.status < 300)))
      errors[r.status] = (errors[r.status] ?? 0) + 1;
    const ms = ok.map((r) => r.ms);
    return {
      op,
      requests: rows.length,
      ok: ok.length,
      errors,
      p50: Math.round(percentile(ms, 50) ?? 0),
      p95: Math.round(percentile(ms, 95) ?? 0),
      max: Math.round(Math.max(0, ...ms)),
    };
  });
  const samples = sampler.samples;
  const mongo = {
    maxQueued: Math.max(0, ...samples.map((s) => s.queue)),
    maxActiveClients: Math.max(0, ...samples.map((s) => s.active)),
    maxConnections: Math.max(0, ...samples.map((s) => s.connections)),
    maxResidentMb: Math.max(0, ...samples.map((s) => s.residentMb)),
    operations: Object.keys(after).reduce(
      (sum, key) => sum + Number(after[key]) - Number(before[key] ?? 0),
      0,
    ),
    samples: samples.length,
  };

  const report = [
    `# Load test, ${new Date().toISOString()}`,
    '',
    `${USERS} employees at once, ${BURSTS} bursts ${PAUSE_MS / 1000} s apart; half record (stand-in Sarvam replying in ~${SARVAM_MS} ms) and half type, then all submit and open their ticket list. Node ${process.version}.`,
    '',
    '| Operation | Requests | OK | Errors | p50 ms | p95 ms | max ms |',
    '| --- | ---: | ---: | --- | ---: | ---: | ---: |',
    ...ops.map(
      (o) =>
        `| ${o.op} | ${o.requests} | ${o.ok} | ${JSON.stringify(o.errors) === '{}' ? 'none' : JSON.stringify(o.errors)} | ${o.p50} | ${o.p95} | ${o.max} |`,
    ),
    '',
    `- Load phase: ${loadSeconds.toFixed(1)} s; tickets created: ${tickets} (${assigned} assigned automatically, the rest to triage); stand-in Sarvam calls: ${sarvam.calls()}`,
    `- Alert outbox: ${pendingOutbox === 0 ? `empty ${drainSeconds.toFixed(1)} s after the last submission` : `${pendingOutbox} ticket(s) still pending after ${drainSeconds.toFixed(0)} s`}; ${notifications} alert rows written`,
    `- MongoDB (${mongo.samples} samples, every 250 ms): queued operations max ${mongo.maxQueued}, active clients max ${mongo.maxActiveClients}, connections max ${mongo.maxConnections}, resident memory max ${mongo.maxResidentMb} MB, ${mongo.operations} operations in total`,
    '',
  ].join('\n');
  console.log(report);
  if (process.env.LOAD_REPORT) await writeFile(process.env.LOAD_REPORT, report);
  const failed = ops.some((o) => o.ok < o.requests) || pendingOutbox !== 0;
  process.exitCode = failed ? 1 : 0;
}

await main();
