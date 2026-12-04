// Employee import: upload → map columns → preview → commit.
//
// Rules (plan, Phase 2):
// - Employees are matched on employee ID; a changed name never creates a second account.
// - Imports never change role, password, sessions or the account's _id.
// - A blank cell never erases an existing value. A phone entered by an admin is not overwritten.
// - Rows with problems are skipped and listed; the rest can still be imported.
// - Employees absent from the file are deactivated only when the admin asks for it, and only if
//   they came from an earlier HR import (never admin-created accounts).
// - Leavers go through deactivateEmployee, which ends sessions and moves their open tickets.
// - Commit re-plans against current data and refuses if the result differs from the preview.
// MongoDB is standalone (no transactions): a failed commit can be previewed and committed again,
// because every step is an upsert by employee ID or code.
import crypto from 'node:crypto';
import { recordAudit } from '../audit.js';
import { HttpError } from '../http.js';
import { deactivateEmployee, reactivateEmployee } from '../masters/hod.js';
import {
  AuditEvent,
  Department,
  Employee,
  ImportRun,
  OPEN_TICKET_STATUSES,
  Ticket,
} from '../models.js';
import { flagDuplicateIds, mapRows, suggestMapping, validateMapping } from './mapping.js';
import { parseSpreadsheet } from './parse.js';

const SYNCED_FIELDS = ['name', 'department', 'designation', 'employmentType', 'email', 'phone'];
const PREVIEW_LIST_LIMIT = 200;

function departmentResolver(departments) {
  const byCode = new Map(departments.map((d) => [d.code, d]));
  const byName = new Map(departments.map((d) => [d.name.toLowerCase(), d]));
  const planned = new Map(); // code -> name
  const plannedByName = new Map(); // lower name -> code
  return (value) => {
    const name = value.trim();
    const found = byCode.get(name.toUpperCase()) ?? byName.get(name.toLowerCase());
    if (found) return String(found._id);
    const plannedCode = plannedByName.get(name.toLowerCase());
    if (plannedCode) return `new:${plannedCode}`;
    const base =
      name
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40) || 'DEPT';
    let code = base;
    for (let n = 2; byCode.has(code) || planned.has(code); n += 1) code = `${base}-${n}`;
    planned.set(code, name);
    plannedByName.set(name.toLowerCase(), code);
    return `new:${code}`;
  };
}

/** Works out exactly what a commit would do, without writing anything. */
async function planImport(run, mapping, options) {
  const records = flagDuplicateIds(
    mapRows(run.headers, run.rows, run.rowNumbers, mapping, options),
  );
  const valid = records.filter((record) => !record.problems.length);

  const existing = await Employee.find({ employeeId: { $in: valid.map((r) => r.employeeId) } })
    .select('employeeId name department designation employmentType email phone phoneSource active')
    .lean();
  const existingById = new Map(existing.map((employee) => [employee.employeeId, employee]));
  const departments = await Department.find().select('code name').lean();
  const departmentNames = new Map(departments.map((d) => [String(d._id), d.name]));
  const resolveDepartment = departmentResolver(departments);

  const plan = {
    creates: [],
    updates: [],
    unchangedIds: [],
    deactivations: [],
    reactivations: [],
    skippedInactive: [],
    newDepartments: new Map(),
  };

  for (const record of valid) {
    const fields = {};
    for (const key of ['name', 'designation', 'employmentType', 'email', 'phone']) {
      if (record[key]) fields[key] = record[key];
    }
    if (record.department) {
      fields.department = resolveDepartment(record.department);
      if (fields.department.startsWith('new:'))
        plan.newDepartments.set(fields.department.slice(4), record.department.trim());
    }

    const current = existingById.get(record.employeeId);
    if (!current) {
      if (record.active)
        plan.creates.push({ row: record.row, employeeId: record.employeeId, fields });
      else plan.skippedInactive.push(record.employeeId);
      continue;
    }

    if (
      current.phoneSource === 'ADMIN' &&
      current.phone &&
      fields.phone &&
      fields.phone !== current.phone
    ) {
      record.warnings.push(
        'Mobile number differs from the one an admin entered; kept the admin value',
      );
      delete fields.phone;
    }
    const changes = {};
    for (const key of SYNCED_FIELDS) {
      if (!(key in fields)) continue;
      const from =
        current[key] === undefined || current[key] === null ? null : String(current[key]);
      if (from !== fields[key]) changes[key] = { from, to: fields[key] };
    }
    const entry = {
      row: record.row,
      employeeId: record.employeeId,
      _id: String(current._id),
      name: record.name,
    };
    if (Object.keys(changes).length) plan.updates.push({ ...entry, changes });
    else plan.unchangedIds.push(record.employeeId);
    if (record.active && !current.active) plan.reactivations.push(entry);
    if (!record.active && current.active)
      plan.deactivations.push({ ...entry, reason: 'Marked inactive in HR file' });
  }

  const idsInFile = new Set(records.map((record) => record.employeeId).filter(Boolean));
  const missing = await Employee.find({
    active: true,
    'source.system': 'HR_IMPORT',
    employeeId: { $nin: [...idsInFile] },
  })
    .select('employeeId name')
    .lean();
  if (options.deactivateMissing) {
    for (const employee of missing) {
      plan.deactivations.push({
        employeeId: employee.employeeId,
        _id: String(employee._id),
        name: employee.name,
        reason: 'Not in HR file',
      });
    }
  }

  // Effects of deactivations on HoD posts and open tickets.
  const leaverIds = plan.deactivations.map((d) => d._id);
  const heldPosts = await Department.find({
    $or: [{ hod: { $in: leaverIds } }, { backupHod: { $in: leaverIds } }],
  })
    .select('name hod backupHod')
    .lean();
  const hodLeavers = plan.deactivations
    .map((leaver) => ({
      employeeId: leaver.employeeId,
      name: leaver.name,
      posts: heldPosts.flatMap((d) => [
        ...(String(d.hod) === leaver._id ? [`HoD of ${d.name}`] : []),
        ...(String(d.backupHod) === leaver._id ? [`Backup HoD of ${d.name}`] : []),
      ]),
    }))
    .filter((leaver) => leaver.posts.length);
  const openTicketsToMove = leaverIds.length
    ? await Ticket.countDocuments({
        hod: { $in: leaverIds },
        status: { $in: OPEN_TICKET_STATUSES },
      })
    : 0;

  const activeAfter = valid.filter((record) => record.active);
  const errorRows = records.filter((record) => record.problems.length);
  const warningRows = records.filter((record) => record.warnings.length);
  const summary = {
    rows: records.length,
    valid: valid.length,
    errors: errorRows.length,
    duplicateRows: records.filter((record) => record.duplicate).length,
    warnings: warningRows.length,
    create: plan.creates.length,
    update: plan.updates.length,
    unchanged: plan.unchangedIds.length,
    deactivate: plan.deactivations.length,
    reactivate: plan.reactivations.length,
    skippedInactive: plan.skippedInactive.length,
    missingFromFile: missing.length,
    newDepartments: plan.newDepartments.size,
    departmentChanges: plan.updates.filter((u) => u.changes.department).length,
    phones: {
      present: activeAfter.filter((r) => r.phone).length,
      missing: activeAfter.filter((r) => !r.phone).length,
      invalid: records.filter((r) => r.warnings.some((w) => w.startsWith('Mobile number "')))
        .length,
    },
    openTicketsToMove,
  };

  const describeDepartment = (value) =>
    value?.startsWith('new:')
      ? plan.newDepartments.get(value.slice(4))
      : (departmentNames.get(value) ?? value);
  const preview = {
    summary,
    errors: errorRows
      .slice(0, PREVIEW_LIST_LIMIT)
      .map(({ row, employeeId, name, problems }) => ({ row, employeeId, name, problems })),
    warnings: warningRows
      .slice(0, PREVIEW_LIST_LIMIT)
      .map(({ row, employeeId, warnings }) => ({ row, employeeId, warnings })),
    samples: {
      creates: plan.creates.slice(0, PREVIEW_LIST_LIMIT).map((c) => ({
        row: c.row,
        employeeId: c.employeeId,
        name: c.fields.name,
        department: describeDepartment(c.fields.department) ?? null,
      })),
      updates: plan.updates.slice(0, PREVIEW_LIST_LIMIT).map((u) => ({
        row: u.row,
        employeeId: u.employeeId,
        name: u.name,
        changes: Object.fromEntries(
          Object.entries(u.changes).map(([key, change]) =>
            key === 'department'
              ? [key, { from: describeDepartment(change.from), to: describeDepartment(change.to) }]
              : [key, change],
          ),
        ),
      })),
      deactivations: plan.deactivations
        .slice(0, PREVIEW_LIST_LIMIT)
        .map(({ employeeId, name, reason }) => ({ employeeId, name, reason })),
      reactivations: plan.reactivations
        .slice(0, PREVIEW_LIST_LIMIT)
        .map(({ employeeId, name }) => ({ employeeId, name })),
      newDepartments: [...plan.newDepartments].map(([code, name]) => ({ code, name })),
      hodLeavers,
    },
    fingerprint: fingerprintOf(plan),
  };
  return { plan, preview, records };
}

function fingerprintOf(plan) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        plan.creates.map((c) => [c.employeeId, c.fields]),
        plan.updates.map((u) => [u.employeeId, u.changes]),
        plan.deactivations.map((d) => d.employeeId),
        plan.reactivations.map((r) => r.employeeId),
        [...plan.newDepartments],
      ]),
    )
    .digest('hex');
}

function loadRun(runId, select = '') {
  return ImportRun.findById(runId).select(select);
}

export async function uploadEmployeeFile({ buffer, fileName, actor }) {
  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const { headers, rows, rowNumbers } = await parseSpreadsheet(buffer, fileName);
  const alreadyImported = await ImportRun.findOne({ checksum, status: 'COMMITTED' })
    .sort({ committedAt: -1 })
    .select('_id committedAt')
    .lean();
  const run = await ImportRun.create({
    kind: 'EMPLOYEES',
    status: 'UPLOADED',
    fileName,
    fileSize: buffer.length,
    checksum,
    headers,
    rows,
    rowNumbers,
    uploadedBy: actor,
  });
  return {
    id: run.id,
    fileName,
    rowCount: rows.length,
    headers,
    sampleRows: rows.slice(0, 5),
    sampleRowNumbers: rowNumbers.slice(0, 5),
    suggestedMapping: suggestMapping(headers),
    alreadyImported,
  };
}

export async function previewEmployeeImport({ runId, mapping, options, actor }) {
  const run = await loadRun(runId);
  if (!run) throw new HttpError(404, 'Import not found');
  if (!['UPLOADED', 'PREVIEWED', 'FAILED'].includes(run.status))
    throw new HttpError(409, `This import is ${run.status.toLowerCase()} and cannot be previewed`);
  const clean = validateMapping(run.headers, mapping, options);
  const { preview } = await planImport(run, clean.mapping, clean.options);
  run.set({
    status: 'PREVIEWED',
    mapping: clean.mapping,
    options: clean.options,
    preview,
    previewedBy: actor,
    failure: undefined,
  });
  await run.save();
  return preview;
}

export async function commitEmployeeImport({ runId, actor }) {
  const run = await ImportRun.findOneAndUpdate(
    { _id: runId, status: 'PREVIEWED' },
    { $set: { status: 'COMMITTING' } },
    { new: true },
  );
  if (!run) throw new HttpError(409, 'Only a previewed import can be committed, once');

  let plan;
  try {
    const planned = await planImport(run, run.mapping, run.options);
    plan = planned.plan;
    if (planned.preview.fingerprint !== run.preview.fingerprint) {
      run.set({ status: 'PREVIEWED', preview: planned.preview });
      await run.save();
      throw new HttpError(
        409,
        'Employee data changed since the preview. Review the updated preview and commit again.',
      );
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    await ImportRun.updateOne(
      { _id: run._id },
      { $set: { status: 'FAILED', failure: error.message } },
    );
    throw error;
  }

  try {
    const result = await applyPlan(run, plan, actor);
    run.set({ status: 'COMMITTED', result, committedBy: actor, committedAt: new Date() });
    await run.save();
    await recordAudit({
      actor,
      action: 'IMPORT_COMMITTED',
      entity: 'ImportRun',
      entityId: run._id,
      changes: result,
      reason: run.fileName,
      importRun: run._id,
    });
    return result;
  } catch (error) {
    await ImportRun.updateOne(
      { _id: run._id },
      { $set: { status: 'FAILED', failure: error.message } },
    );
    throw error;
  }
}

async function applyPlan(run, plan, actor) {
  const now = new Date();
  const result = {
    inserted: 0,
    updated: 0,
    unchanged: plan.unchangedIds.length,
    deactivated: 0,
    reactivated: 0,
    skippedInactive: plan.skippedInactive.length,
    departmentsCreated: 0,
    ticketsMoved: 0,
  };

  const departmentIds = new Map();
  for (const [code, name] of plan.newDepartments) {
    const department = await Department.findOneAndUpdate(
      { code },
      { $setOnInsert: { code, name, receivesTickets: false, active: true } },
      { upsert: true, new: true },
    );
    departmentIds.set(`new:${code}`, department._id);
    result.departmentsCreated += 1;
    await recordAudit({
      actor,
      action: 'DEPARTMENT_CREATED',
      entity: 'Department',
      entityId: department._id,
      changes: { code: { from: null, to: code }, name: { from: null, to: name } },
      reason: 'New home department in HR import',
      importRun: run._id,
    });
  }
  const resolve = (fields) =>
    fields.department && departmentIds.has(fields.department)
      ? { ...fields, department: departmentIds.get(fields.department) }
      : fields;
  const sourceFields = {
    'source.system': 'HR_IMPORT',
    'source.lastImportRun': run._id,
    'source.lastSyncedAt': now,
  };

  const operations = [
    ...plan.creates.map(({ employeeId, fields }) => ({
      updateOne: {
        filter: { employeeId },
        update: {
          $set: {
            ...resolve(fields),
            ...sourceFields,
            ...(fields.phone && {
              phoneSource: 'HR_IMPORT',
              phoneVerified: false,
              phoneVerifiedBy: null,
            }),
          },
          $setOnInsert: { employeeId, role: 'EMPLOYEE', active: true, sessionVersion: 0 },
        },
        upsert: true,
      },
    })),
    ...plan.updates.map(({ employeeId, changes }) => {
      const set = Object.fromEntries(
        Object.entries(changes).map(([key, change]) => [key, change.to]),
      );
      return {
        updateOne: {
          filter: { employeeId },
          update: {
            $set: {
              ...resolve(set),
              ...sourceFields,
              ...(changes.phone && {
                phoneSource: 'HR_IMPORT',
                phoneVerified: false,
                phoneVerifiedBy: null,
              }),
            },
          },
        },
      };
    }),
  ];
  if (operations.length) {
    const outcome = await Employee.bulkWrite(operations, { ordered: false });
    result.inserted = outcome.upsertedCount;
    result.updated = outcome.modifiedCount;
  }
  if (plan.unchangedIds.length) {
    await Employee.updateMany(
      { employeeId: { $in: plan.unchangedIds } },
      { $set: sourceFields },
      { timestamps: false },
    );
  }

  const created = await Employee.find({
    employeeId: { $in: plan.creates.map((c) => c.employeeId) },
  })
    .select('_id employeeId')
    .lean();
  const audits = [
    ...created.map((employee) => ({
      actor,
      action: 'EMPLOYEE_IMPORTED',
      entity: 'Employee',
      entityId: employee._id,
      importRun: run._id,
    })),
    ...plan.updates.map((update) => ({
      actor,
      action: 'EMPLOYEE_UPDATED',
      entity: 'Employee',
      entityId: update._id,
      changes: update.changes,
      importRun: run._id,
    })),
  ];
  if (audits.length) await recordManyAudits(audits);

  for (const leaver of plan.deactivations) {
    const outcome = await deactivateEmployee({
      employeeId: leaver._id,
      actor,
      reason: leaver.reason,
      importRun: run._id,
    });
    result.deactivated += 1;
    result.ticketsMoved += outcome.ticketsMoved;
  }
  for (const returning of plan.reactivations) {
    await reactivateEmployee({
      employeeId: returning._id,
      actor,
      reason: 'Active in HR file',
      importRun: run._id,
    });
    result.reactivated += 1;
  }
  return result;
}

async function recordManyAudits(events) {
  await AuditEvent.insertMany(
    events.map((event) => ({ at: new Date(), ...event })),
    { ordered: false },
  );
}

export async function discardImport(runId) {
  const run = await ImportRun.findOneAndUpdate(
    { _id: runId, status: { $in: ['UPLOADED', 'PREVIEWED', 'FAILED'] } },
    { $set: { status: 'DISCARDED' }, $unset: { rows: 1, rowNumbers: 1 } },
  );
  if (!run) throw new HttpError(409, 'Only an uncommitted import can be discarded');
}

/** Every row with a problem or warning, for download. Recomputed from the stored file and mapping. */
export async function importIssueRows(runId) {
  const run = await loadRun(runId);
  if (!run) throw new HttpError(404, 'Import not found');
  if (!run.mapping) throw new HttpError(409, 'Preview the import first');
  if (!run.rows?.length) throw new HttpError(409, 'The rows of this import are no longer stored');
  const { records } = await planImport(run, run.mapping, run.options);
  return records
    .filter((record) => record.problems.length || record.warnings.length)
    .map((record) => ({
      row: record.row,
      employeeId: record.employeeId ?? '',
      name: record.name ?? '',
      problems: record.problems.join('; '),
      warnings: record.warnings.join('; '),
    }));
}
