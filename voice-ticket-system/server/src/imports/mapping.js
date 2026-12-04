// Column mapping and per-row validation for the employee import. Pure functions.
import { HttpError } from '../http.js';
import { normalizeEmail, normalizeMobile } from '../masters/contact.js';

export const IMPORT_FIELDS = [
  {
    key: 'employeeId',
    label: 'Employee ID',
    required: true,
    aliases: [
      'employee id',
      'emp id',
      'empid',
      'emp code',
      'employee code',
      'staff id',
      'emp no',
      'employee no',
      'employee number',
      'staff code',
    ],
  },
  {
    key: 'name',
    label: 'Name',
    required: true,
    aliases: ['name', 'employee name', 'emp name', 'staff name', 'full name'],
  },
  {
    key: 'department',
    label: 'Home department',
    aliases: ['department', 'dept', 'department name', 'dept name'],
  },
  { key: 'designation', label: 'Designation', aliases: ['designation', 'job title', 'position'] },
  {
    key: 'employmentType',
    label: 'Employment type',
    aliases: ['employment type', 'emp type', 'staff type'],
  },
  {
    key: 'phone',
    label: 'Mobile number',
    aliases: [
      'mobile',
      'mobile no',
      'mobile number',
      'phone',
      'phone no',
      'phone number',
      'contact no',
      'contact number',
      'cell',
    ],
  },
  {
    key: 'email',
    label: 'Email',
    aliases: ['email', 'e mail', 'email id', 'mail id', 'official email'],
  },
  {
    key: 'status',
    label: 'Employment status',
    aliases: ['status', 'employee status', 'emp status', 'working status'],
  },
];

export const DEFAULT_ACTIVE_VALUES = ['active', 'working', 'in service', 'yes', 'y', '1', 'true'];
export const DEFAULT_INACTIVE_VALUES = [
  'inactive',
  'left',
  'resigned',
  'relieved',
  'terminated',
  'retired',
  'absconding',
  'no',
  'n',
  '0',
  'false',
];

const LIMITS = {
  employeeId: 64,
  name: 200,
  department: 200,
  designation: 200,
  employmentType: 100,
};

const normalizeHeader = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Proposes a mapping from header names; the admin confirms or corrects it. */
export function suggestMapping(headers) {
  const used = new Set();
  const mapping = {};
  for (const field of IMPORT_FIELDS) {
    const header = headers.find(
      (candidate) => !used.has(candidate) && field.aliases.includes(normalizeHeader(candidate)),
    );
    if (header) {
      mapping[field.key] = header;
      used.add(header);
    }
  }
  return mapping;
}

function normalizeValues(list, fallback) {
  const values = Array.isArray(list) && list.length ? list : fallback;
  return values.map((value) => String(value).trim().toLowerCase()).filter(Boolean);
}

/** Validates the admin's mapping and options; returns them in canonical form. */
export function validateMapping(headers, mapping, options = {}) {
  const clean = {};
  const used = new Set();
  for (const field of IMPORT_FIELDS) {
    const header = mapping?.[field.key];
    if (!header) {
      if (field.required) throw new HttpError(400, `Choose the column for ${field.label}`);
      continue;
    }
    if (!headers.includes(header))
      throw new HttpError(400, `Column "${header}" is not in the file`);
    if (used.has(header))
      throw new HttpError(400, `Column "${header}" is mapped to more than one field`);
    used.add(header);
    clean[field.key] = header;
  }
  const activeValues = normalizeValues(options.activeValues, DEFAULT_ACTIVE_VALUES);
  const inactiveValues = normalizeValues(options.inactiveValues, DEFAULT_INACTIVE_VALUES);
  const overlap = activeValues.find((value) => inactiveValues.includes(value));
  if (overlap)
    throw new HttpError(400, `Status value "${overlap}" is listed as both active and inactive`);
  return {
    mapping: clean,
    options: {
      activeValues,
      inactiveValues,
      deactivateMissing: options.deactivateMissing === true,
    },
  };
}

/**
 * Reads each row through the mapping. Problems block a row; warnings do not.
 * @returns {Array<{ row: number, employeeId: string, name: string, active: boolean,
 *   department?: string, designation?: string, employmentType?: string, phone?: string,
 *   email?: string, problems: string[], warnings: string[] }>}
 */
export function mapRows(headers, rows, rowNumbers, mapping, options) {
  const column = Object.fromEntries(
    Object.entries(mapping).map(([key, header]) => [key, headers.indexOf(header)]),
  );
  const read = (cells, key) => (column[key] === undefined ? '' : (cells[column[key]] ?? '').trim());

  return rows.map((cells, index) => {
    const record = { row: rowNumbers[index], problems: [], warnings: [], active: true };
    for (const key of ['employeeId', 'name', 'department', 'designation', 'employmentType']) {
      const value = read(cells, key);
      if (value.length > LIMITS[key])
        record.problems.push(`${key} is longer than ${LIMITS[key]} characters`);
      else if (value) record[key] = value;
    }
    if (!record.employeeId) record.problems.push('Employee ID is blank');
    if (!record.name) record.problems.push('Name is blank');

    const phone = normalizeMobile(read(cells, 'phone'));
    if (phone.invalid)
      record.warnings.push(
        `Mobile number "${read(cells, 'phone')}" is not a valid Indian mobile; not imported`,
      );
    else if (phone.value) record.phone = phone.value;

    const email = normalizeEmail(read(cells, 'email'));
    if (email.invalid)
      record.warnings.push(`Email "${read(cells, 'email')}" is not valid; not imported`);
    else if (email.value) record.email = email.value;

    if (column.status !== undefined) {
      const status = read(cells, 'status').toLowerCase();
      if (options.activeValues.includes(status)) record.active = true;
      else if (options.inactiveValues.includes(status)) record.active = false;
      else
        record.problems.push(status ? `Status "${status}" is not recognised` : 'Status is blank');
    }
    return record;
  });
}

/** Marks every row that shares an employee ID with another row. */
export function flagDuplicateIds(records) {
  const rowsById = new Map();
  for (const record of records) {
    if (!record.employeeId) continue;
    const rows = rowsById.get(record.employeeId) ?? [];
    rows.push(record.row);
    rowsById.set(record.employeeId, rows);
  }
  for (const record of records) {
    const rows = rowsById.get(record.employeeId);
    if (rows && rows.length > 1) record.duplicate = true;
    if (rows && rows.length > 1)
      record.problems.push(`Employee ID ${record.employeeId} appears on rows ${rows.join(', ')}`);
  }
  return records;
}
