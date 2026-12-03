// Import parsing, column mapping and contact normalisation. No database needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import writeExcelFile from 'write-excel-file/node';
import { parseSpreadsheet } from '../src/imports/parse.js';
import {
  DEFAULT_ACTIVE_VALUES,
  DEFAULT_INACTIVE_VALUES,
  flagDuplicateIds,
  mapRows,
  suggestMapping,
  validateMapping,
} from '../src/imports/mapping.js';
import { normalizeEmail, normalizeMobile } from '../src/masters/contact.js';

const statusOptions = {
  activeValues: DEFAULT_ACTIVE_VALUES,
  inactiveValues: DEFAULT_INACTIVE_VALUES,
};

test('reads a CSV with a byte-order mark, skips blank lines and keeps original line numbers', async () => {
  const csv =
    '﻿Emp Code,Employee Name,Dept\r\n1001,Anitha R,Nursing\r\n,,\r\n1002,"Kumar, S",IT\r\n';
  const parsed = await parseSpreadsheet(Buffer.from(csv, 'utf8'), 'staff.csv');
  assert.deepEqual(parsed.headers, ['Emp Code', 'Employee Name', 'Dept']);
  assert.deepEqual(parsed.rows, [
    ['1001', 'Anitha R', 'Nursing'],
    ['1002', 'Kumar, S', 'IT'],
  ]);
  assert.deepEqual(parsed.rowNumbers, [2, 4]);
});

test('reads UTF-16 text exports and Tamil text', async () => {
  const text = 'Emp Code,Name\r\n1001,அனிதா\r\n';
  const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const parsed = await parseSpreadsheet(buffer, 'staff.csv');
  assert.deepEqual(parsed.rows, [['1001', 'அனிதா']]);
});

test('reads an .xlsx file; numbers and dates become text', async () => {
  const buffer = await writeExcelFile([
    [{ value: 'Emp Code' }, { value: 'Name' }, { value: 'Joined' }],
    [
      { value: 1001, type: Number },
      { value: 'Anitha R' },
      { value: new Date('2024-06-01T00:00:00Z'), type: Date, format: 'yyyy-mm-dd' },
    ],
  ]).toBuffer();
  const parsed = await parseSpreadsheet(buffer, 'staff.xlsx');
  assert.deepEqual(parsed.headers, ['Emp Code', 'Name', 'Joined']);
  assert.deepEqual(parsed.rows, [['1001', 'Anitha R', '2024-06-01']]);
});

test('names blank and repeated headers so every column can be mapped', async () => {
  const parsed = await parseSpreadsheet(Buffer.from('Name,,Name\na,b,c\n'), 'x.csv');
  assert.deepEqual(parsed.headers, ['Name', 'Column 2', 'Name (2)']);
});

test('rejects other file types, corrupt files and header-only files', async () => {
  await assert.rejects(parseSpreadsheet(Buffer.from('x'), 'staff.xls'), /Save older .xls files/);
  await assert.rejects(
    parseSpreadsheet(Buffer.from('not a zip'), 'staff.xlsx'),
    /could not be read/,
  );
  await assert.rejects(
    parseSpreadsheet(Buffer.from('Emp Code,Name\n'), 'staff.csv'),
    /at least one data row/,
  );
});

test('suggests a mapping from common HR header names', () => {
  assert.deepEqual(
    suggestMapping(['Emp. Code', 'Employee Name', 'Dept', 'Mobile No', 'Status', 'Remarks']),
    {
      employeeId: 'Emp. Code',
      name: 'Employee Name',
      department: 'Dept',
      phone: 'Mobile No',
      status: 'Status',
    },
  );
});

test('validates the mapping and status values', () => {
  const headers = ['ID', 'Name', 'Status'];
  assert.throws(() => validateMapping(headers, { name: 'Name' }), /Employee ID/);
  assert.throws(
    () => validateMapping(headers, { employeeId: 'ID', name: 'Missing' }),
    /not in the file/,
  );
  assert.throws(
    () => validateMapping(headers, { employeeId: 'ID', name: 'ID' }),
    /more than one field/,
  );
  assert.throws(
    () =>
      validateMapping(
        headers,
        { employeeId: 'ID', name: 'Name' },
        { activeValues: ['x'], inactiveValues: ['X'] },
      ),
    /both active and inactive/,
  );
  const clean = validateMapping(
    headers,
    { employeeId: 'ID', name: 'Name', status: 'Status' },
    { deactivateMissing: true },
  );
  assert.equal(clean.options.deactivateMissing, true);
  assert.ok(clean.options.inactiveValues.includes('resigned'));
});

test('maps rows: required fields, status, phone and email', () => {
  const headers = ['ID', 'Name', 'Mobile', 'Email', 'Status'];
  const mapping = {
    employeeId: 'ID',
    name: 'Name',
    phone: 'Mobile',
    email: 'Email',
    status: 'Status',
  };
  const rows = [
    ['1001', 'Anitha', '98765 43210', 'Anitha@Example.org', 'Active'],
    ['1002', 'Kumar', '12345', 'not-an-email', 'Resigned'],
    ['', 'No Id', '', '', 'Active'],
    ['1004', 'Odd', '', '', 'on leave'],
  ];
  const records = mapRows(headers, rows, [2, 3, 4, 5], mapping, statusOptions);

  assert.equal(records[0].phone, '+919876543210');
  assert.equal(records[0].email, 'anitha@example.org');
  assert.equal(records[0].active, true);
  assert.deepEqual(records[0].problems, []);

  assert.equal(records[1].active, false);
  assert.equal(records[1].phone, undefined);
  assert.equal(records[1].warnings.length, 2, 'bad phone and email are warnings, not errors');

  assert.deepEqual(records[2].problems, ['Employee ID is blank']);
  assert.deepEqual(records[3].problems, ['Status "on leave" is not recognised']);
});

test('every row of a duplicated employee ID is flagged', () => {
  const records = flagDuplicateIds([
    { row: 2, employeeId: '7', problems: [] },
    { row: 3, employeeId: '8', problems: [] },
    { row: 9, employeeId: '7', problems: [] },
  ]);
  assert.deepEqual(records[0].problems, ['Employee ID 7 appears on rows 2, 9']);
  assert.deepEqual(records[1].problems, []);
  assert.deepEqual(records[2].problems, ['Employee ID 7 appears on rows 2, 9']);
});

test('normalises Indian mobile numbers and rejects others', () => {
  for (const input of [
    '9876543210',
    '+91 98765 43210',
    '09876543210',
    '919876543210',
    '(98765)-43210',
  ]) {
    assert.equal(normalizeMobile(input).value, '+919876543210', input);
  }
  assert.equal(normalizeMobile('9123456789').value, '+919123456789');
  for (const input of ['12345', '5876543210', '98765432101', '9876543210 / 9123456789']) {
    assert.equal(normalizeMobile(input).invalid, true, input);
  }
  assert.deepEqual(normalizeMobile(''), { value: null });
});

test('normalises email addresses', () => {
  assert.deepEqual(normalizeEmail(' A.B@Example.ORG '), { value: 'a.b@example.org' });
  assert.equal(normalizeEmail('a@b').invalid, true);
  assert.deepEqual(normalizeEmail(''), { value: null });
});
