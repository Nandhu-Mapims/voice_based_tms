import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSpreadsheet } from '../src/imports/parse.js';
import { toCsv, toXlsx } from '../src/reports/export.js';
import { dimensionFilter, parseReportQuery } from '../src/reports/query.js';
import { cleanRetention } from '../src/settings/retention.js';

const NOW = new Date('2026-12-04T06:30:00Z'); // 12:00 in India

test('report dates default to the last 30 days in India time, end day included', () => {
  const parsed = parseReportQuery({}, NOW);
  assert.equal(parsed.fromDate, '2026-11-05');
  assert.equal(parsed.toDate, '2026-12-04');
  assert.deepEqual(parsed.from, new Date('2026-11-04T18:30:00Z'));
  assert.deepEqual(parsed.to, new Date('2026-12-04T18:30:00Z'));
  assert.deepEqual(parsed.applied, { from: '2026-11-05', to: '2026-12-04' });
});

test('report filters are validated', () => {
  const bad = (query, pattern) => assert.throws(() => parseReportQuery(query, NOW), pattern);
  bad({ from: '01-12-2026' }, /YYYY-MM-DD/);
  bad({ from: '2026-12-05', to: '2026-12-01' }, /before the start/);
  bad({ from: '2025-01-01', to: '2026-12-01' }, /at most 366/);
  bad({ status: 'OPEN,DONE' }, /Unknown status/);
  bad({ department: 'IT' }, /Unknown department/);
  bad({ sla: 'LATE' }, /Unknown SLA/);
  bad({ priority: 'LOW' }, /Unknown priority/);
});

test('filters become one query within the viewer scope; text is matched literally', () => {
  const scope = { filter: { restricted: { $ne: true } } };
  const parsed = parseReportQuery(
    { status: 'OPEN', location: 'Ward (3)', priority: 'URGENT', source: 'VOICE' },
    NOW,
  );
  const filter = dimensionFilter(scope, parsed.dimensions, NOW);
  assert.deepEqual(filter.$and[0], scope.filter);
  assert.deepEqual(filter.$and[1], { priority: 'URGENT' });
  assert.deepEqual(filter.$and[2], { source: 'VOICE' });
  assert.ok(filter.$and[3].status.$in.includes('TRIAGE'));
  assert.ok(!filter.$and[3].status.$in.includes('CLOSED'));
  assert.equal(filter.$and[4].location.$regex, 'Ward \\(3\\)');
  // No filters: the scope alone.
  assert.deepEqual(dimensionFilter(scope, parseReportQuery({}, NOW).dimensions, NOW), scope.filter);
});

const columns = [
  ['Ticket', (r) => r.number],
  ['Location', (r) => r.location],
  ['Opened', (r) => r.at, Date],
  ['Count', (r) => r.n, Number],
];
const rows = [
  { number: 'T-1', location: '=HYPERLINK("http://x")', at: new Date('2026-12-01T05:00:00Z'), n: 2 },
  { number: 'T-2', location: 'Ward 3, "east"', at: null, n: 0 },
];

test('CSV export: Excel-friendly, and a cell can never run as a formula', () => {
  const csv = toCsv(columns, rows);
  assert.ok(csv.startsWith('\uFEFFTicket,Location,Opened,Count\r\n'));
  const lines = csv.slice(1).trim().split('\r\n');
  assert.equal(lines[1], `T-1,"'=HYPERLINK(""http://x"")",2026-12-01T05:00:00.000Z,2`);
  assert.equal(lines[2], 'T-2,"Ward 3, ""east""",,0');
});

test('XLSX export reads back with the same cells', async () => {
  const parsed = await parseSpreadsheet(await toXlsx(columns, rows), 'report.xlsx');
  assert.deepEqual(parsed.headers, ['Ticket', 'Location', 'Opened', 'Count']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0][1], '=HYPERLINK("http://x")', 'stored as text, not a formula');
  assert.equal(parsed.rows[1][3], '0');
});

test('retention values have floors so reports keep their history', () => {
  assert.deepEqual(cleanRetention({ transcriptionLogDays: 365, notificationDays: 90 }), {
    transcriptionLogDays: 365,
    notificationDays: 90,
  });
  assert.throws(() => cleanRetention({ transcriptionLogDays: 7, notificationDays: 90 }), /90 to/);
  assert.throws(() => cleanRetention({ transcriptionLogDays: 365 }), /notificationDays/);
});
