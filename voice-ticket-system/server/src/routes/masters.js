// Admin master data: employees, departments with HoDs, categories, exceptions and audit history.
import express from 'express';
import mongoose from 'mongoose';
import { issueAccessCode, MAX_BATCH_CODES, unlockAccount } from '../accounts.js';
import { resetMfa } from '../mfa.js';
import { diffFields, recordAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { normalizeEmail, normalizeMobile } from '../masters/contact.js';
import { masterExceptions } from '../masters/exceptions.js';
import { deactivateEmployee, reactivateEmployee, setHod } from '../masters/hod.js';
import {
  AccessCode,
  AuditEvent,
  Category,
  Department,
  Employee,
  HodAssignment,
  OPEN_TICKET_STATUSES,
  Ticket,
} from '../models.js';
import { hashPassword, isAcceptablePassword, MIN_PASSWORD_LENGTH } from '../passwords.js';
import { PRIORITIES } from '../routing/engine.js';
import { DEPARTMENT_OWNER_POPULATE } from '../routing/owner.js';
import { currentRules } from '../routing/service.js';
import { cleanCategorySla, cleanHours } from '../sla/policy.js';

const PAGE_SIZE = 50;
const EMPLOYEE_FIELDS =
  'employeeId name department designation employmentType email phone phoneSource phoneVerified phoneVerifiedBy whatsappOptOut role active deactivatedAt activatedAt lockedUntil mfa.enabledAt source createdAt updatedAt';

const text = (value, max) => {
  if (value === undefined) return undefined;
  if (value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Text fields must be text');
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, `Text must be at most ${max} characters`);
  return trimmed;
};
const flag = (value, name) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new HttpError(400, `${name} must be true or false`);
  return value;
};
const requireReason = (body) => {
  const reason = text(body?.reason, 500);
  if (!reason) throw new HttpError(400, 'A reason is required');
  return reason;
};
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const idOrNull = (value, name) => {
  if (value === null || value === '' || value === undefined) return null;
  if (!mongoose.isValidObjectId(value)) throw new HttpError(400, `${name} is not a valid id`);
  return String(value);
};

function cleanKeywords(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((k) => typeof k !== 'string'))
    throw new HttpError(400, 'Keywords must be a list of text');
  const seen = new Set();
  const keywords = [];
  for (const keyword of value.map((k) => k.trim()).filter(Boolean)) {
    if (keyword.length > 100)
      throw new HttpError(400, 'Each keyword must be at most 100 characters');
    if (seen.has(keyword.toLowerCase())) continue;
    seen.add(keyword.toLowerCase());
    keywords.push(keyword);
  }
  if (keywords.length > 200) throw new HttpError(400, 'At most 200 keywords per category');
  return keywords;
}

function priorityOf(value) {
  if (value === undefined) return undefined;
  if (!PRIORITIES.includes(value)) throw new HttpError(400, 'Unknown priority');
  return value;
}

// Publishes the new routing ruleset version now, so it records who changed the category.
const publishRules = (actor, category, verb) =>
  currentRules({ actor, reason: `Category ${category.code} ${verb}` });

async function requireReceivingDepartment(id) {
  const department = await Department.findById(idOrNull(id, 'Department'));
  if (!department?.active || !department.receivesTickets)
    throw new HttpError(400, 'Choose an active department that receives tickets');
  return department;
}

export function masterRoutes({ config, requireAuth }) {
  const router = express.Router();
  router.use(
    ['/employees', '/departments', '/categories', '/masters', '/audit'],
    requireAuth,
    requireRole('ADMIN'),
  );

  // ---- Employees ----
  router.get(
    '/employees',
    wrap(async (req, res) => {
      const filter = {};
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      if (q) {
        const pattern = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ employeeId: pattern }, { name: pattern }];
      }
      if (req.query.status === 'active') filter.active = true;
      if (req.query.status === 'inactive') filter.active = false;
      if (req.query.department) filter.department = idOrNull(req.query.department, 'Department');
      if (req.query.account === 'pending') filter.passwordHash = { $exists: false };
      if (req.query.account === 'locked') filter.lockedUntil = { $gt: new Date() };
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const [items, total] = await Promise.all([
        Employee.find(filter)
          .select(EMPLOYEE_FIELDS)
          .sort({ name: 1 })
          .skip((page - 1) * PAGE_SIZE)
          .limit(PAGE_SIZE)
          .populate('department', 'code name'),
        Employee.countDocuments(filter),
      ]);
      res.json({ items, total, page, pageSize: PAGE_SIZE });
    }),
  );

  router.get(
    '/employees/:id',
    wrap(async (req, res) => {
      const employee = await Employee.findById(req.params.id)
        .select(`${EMPLOYEE_FIELDS} +passwordHash`)
        .populate('department', 'code name');
      if (!employee) throw new HttpError(404, 'Employee not found');
      const [assignments, openTickets, history, accessCode] = await Promise.all([
        HodAssignment.find({ employee: employee._id })
          .sort({ effectiveFrom: -1 })
          .populate('department', 'code name'),
        Ticket.countDocuments({ hod: employee._id, status: { $in: OPEN_TICKET_STATUSES } }),
        AuditEvent.find({ entity: 'Employee', entityId: employee._id })
          .sort({ at: -1 })
          .limit(50)
          .populate('actor', 'employeeId name'),
        AccessCode.findOne({ employee: employee._id, expiresAt: { $gt: new Date() } }).select(
          'purpose expiresAt attempts',
        ),
      ]);
      const { passwordHash, ...rest } = employee.toObject();
      res.json({
        ...rest,
        activated: Boolean(passwordHash),
        locked: employee.lockedUntil > new Date(),
        accessCode,
        assignments,
        openTickets,
        history,
      });
    }),
  );

  router.post(
    '/employees',
    wrap(async (req, res) => {
      const { employeeId, name, designation, department, password } = req.body;
      const role = req.body.role ?? 'EMPLOYEE';
      if (!['EMPLOYEE', 'ADMIN'].includes(role))
        throw new HttpError(400, 'Role must be EMPLOYEE or ADMIN; HoDs are set on the department');
      if (password !== undefined && !isAcceptablePassword(password))
        throw new HttpError(
          400,
          `Initial password must have at least ${MIN_PASSWORD_LENGTH} characters`,
        );
      const phone = normalizeMobile(req.body.phone);
      if (phone.invalid) throw new HttpError(400, 'Mobile number is not a valid Indian mobile');
      const email = normalizeEmail(req.body.email);
      if (email.invalid) throw new HttpError(400, 'Email is not valid');
      const employee = await Employee.create({
        employeeId: text(employeeId, 64),
        name: text(name, 200),
        designation: text(designation, 200),
        department: idOrNull(department, 'Department') ?? undefined,
        role,
        phone: phone.value ?? undefined,
        phoneSource: phone.value ? 'ADMIN' : undefined,
        email: email.value ?? undefined,
        passwordHash: password ? await hashPassword(password) : undefined,
        activatedAt: password ? new Date() : undefined,
        source: { system: 'ADMIN' },
      });
      await recordAudit({
        actor: req.employee._id,
        action: 'EMPLOYEE_CREATED',
        entity: 'Employee',
        entityId: employee._id,
        changes: {
          employeeId: { from: null, to: employee.employeeId },
          role: { from: null, to: role },
        },
      });
      res.status(201).json({ id: employee.id, employeeId: employee.employeeId });
    }),
  );

  router.patch(
    '/employees/:id',
    wrap(async (req, res) => {
      const employee = await Employee.findById(req.params.id);
      if (!employee) throw new HttpError(404, 'Employee not found');
      const actor = req.employee._id;
      const body = req.body ?? {};

      const active = flag(body.active, 'active');
      if (active === false) {
        if (employee._id.equals(actor))
          throw new HttpError(400, 'You cannot deactivate your own account');
        const outcome = await deactivateEmployee({
          employeeId: employee._id,
          actor,
          reason: requireReason(body),
        });
        return res.json({ ok: true, ticketsMoved: outcome.ticketsMoved });
      }
      if (active === true)
        await reactivateEmployee({ employeeId: employee._id, actor, reason: requireReason(body) });

      const updates = {};
      if (body.role !== undefined) {
        if (!['EMPLOYEE', 'ADMIN'].includes(body.role))
          throw new HttpError(
            400,
            'Role must be EMPLOYEE or ADMIN; HoDs are set on the department',
          );
        if (employee._id.equals(actor)) throw new HttpError(400, 'You cannot change your own role');
        const holdsPost = await HodAssignment.exists({ employee: employee._id, effectiveTo: null });
        updates.role = body.role === 'EMPLOYEE' && holdsPost ? 'HOD' : body.role;
      }
      if (body.phone !== undefined) {
        const phone = normalizeMobile(body.phone);
        if (phone.invalid) throw new HttpError(400, 'Mobile number is not a valid Indian mobile');
        if ((phone.value ?? null) !== (employee.phone ?? null)) {
          updates.phone = phone.value;
          updates.phoneSource = phone.value ? 'ADMIN' : null;
          updates.phoneVerified = false;
          updates.phoneVerifiedBy = null;
        }
      }
      // The admin confirmed with the employee that WhatsApp messages reach this number.
      const verified = flag(body.phoneVerified, 'phoneVerified');
      if (
        verified !== undefined &&
        !('phoneVerified' in updates) &&
        verified !== Boolean(employee.phoneVerified)
      ) {
        if (verified && !employee.phone)
          throw new HttpError(400, 'Add a mobile number before marking it verified');
        updates.phoneVerified = verified;
        updates.phoneVerifiedBy = verified ? 'ADMIN' : null;
      }
      if (body.email !== undefined) {
        const email = normalizeEmail(body.email);
        if (email.invalid) throw new HttpError(400, 'Email is not valid');
        updates.email = email.value;
      }
      const designation = text(body.designation, 200);
      if (designation !== undefined) updates.designation = designation || null;
      if (body.department !== undefined)
        updates.department = idOrNull(body.department, 'Department');

      const changes = diffFields(employee.toObject(), updates, Object.keys(updates));
      if (Object.keys(changes).length) {
        employee.set(updates);
        await employee.save();
        await recordAudit({
          actor,
          action: 'EMPLOYEE_UPDATED',
          entity: 'Employee',
          entityId: employee._id,
          changes,
          reason: text(body.reason, 500) || undefined,
        });
      }
      res.json({ ok: true });
    }),
  );

  // ---- Sign-in support ----
  // Activation (no password yet) or reset code for one employee. The code is shown only once.
  router.post(
    '/employees/:id/access-code',
    wrap(async (req, res) => {
      const employee = await Employee.findById(req.params.id).select('+passwordHash');
      if (!employee) throw new HttpError(404, 'Employee not found');
      res.json(
        await issueAccessCode({
          employee,
          actor: req.employee._id,
          ttlHours: config.accounts.accessCodeTtlHours,
          reason: text(req.body?.reason, 500) || undefined,
        }),
      );
    }),
  );

  // Activation codes for every active employee who has not activated yet, optionally one
  // department, for printing and handing out. Issuing replaces any earlier unused code.
  router.post(
    '/employees/access-codes',
    wrap(async (req, res) => {
      const filter = { active: true, passwordHash: { $exists: false } };
      const department = idOrNull(req.body?.department, 'Department');
      if (department) filter.department = department;
      const employees = await Employee.find(filter)
        .select('employeeId name department active +passwordHash')
        .populate('department', 'name')
        .sort({ name: 1 })
        .limit(MAX_BATCH_CODES + 1);
      if (employees.length > MAX_BATCH_CODES)
        throw new HttpError(
          400,
          `More than ${MAX_BATCH_CODES} employees match; choose one department at a time`,
        );
      const reason = text(req.body?.reason, 500) || 'Batch activation codes';
      const codes = [];
      for (const employee of employees) {
        const issued = await issueAccessCode({
          employee,
          actor: req.employee._id,
          ttlHours: config.accounts.accessCodeTtlHours,
          reason,
        });
        codes.push({
          employeeId: employee.employeeId,
          name: employee.name,
          department: employee.department?.name ?? null,
          ...issued,
        });
      }
      codes.sort(
        (a, b) =>
          (a.department ?? '').localeCompare(b.department ?? '') || a.name.localeCompare(b.name),
      );
      res.json({ codes });
    }),
  );

  router.post(
    '/employees/:id/unlock',
    wrap(async (req, res) => {
      const employee = await Employee.findById(req.params.id);
      if (!employee) throw new HttpError(404, 'Employee not found');
      await unlockAccount({ employee, actor: req.employee._id, reason: requireReason(req.body) });
      res.json({ ok: true });
    }),
  );

  // A lost or replaced phone: the employee sets up two-step sign-in again at the next sign-in.
  router.post(
    '/employees/:id/reset-mfa',
    wrap(async (req, res) => {
      const employee = await Employee.findById(req.params.id);
      if (!employee) throw new HttpError(404, 'Employee not found');
      await resetMfa({ employee, actor: req.employee._id, reason: requireReason(req.body) });
      res.json({ ok: true });
    }),
  );

  // ---- Departments ----
  router.get(
    '/departments',
    wrap(async (req, res) => {
      const filter = req.query.receiving === 'true' ? { receivesTickets: true, active: true } : {};
      const departments = await Department.find(filter)
        .sort({ name: 1 })
        .populate(DEPARTMENT_OWNER_POPULATE)
        .lean();
      const [categoryCounts, openCounts, staffCounts] = await Promise.all([
        Category.aggregate([
          { $match: { active: true } },
          { $group: { _id: '$department', n: { $sum: 1 } } },
        ]),
        Ticket.aggregate([
          { $match: { status: { $in: OPEN_TICKET_STATUSES } } },
          { $group: { _id: '$department', n: { $sum: 1 } } },
        ]),
        Employee.aggregate([
          { $match: { active: true } },
          { $group: { _id: '$department', n: { $sum: 1 } } },
        ]),
      ]);
      const count = (rows) => new Map(rows.map((row) => [String(row._id), row.n]));
      const [categories, open, staff] = [
        count(categoryCounts),
        count(openCounts),
        count(staffCounts),
      ];
      res.json(
        departments.map((d) => ({
          ...d,
          activeCategories: categories.get(String(d._id)) ?? 0,
          openTickets: open.get(String(d._id)) ?? 0,
          activeStaff: staff.get(String(d._id)) ?? 0,
        })),
      );
    }),
  );

  router.post(
    '/departments',
    wrap(async (req, res) => {
      const department = await Department.create({
        code: text(req.body.code, 40),
        name: text(req.body.name, 200),
        receivesTickets: flag(req.body.receivesTickets, 'receivesTickets') ?? false,
        serviceHours: text(req.body.serviceHours, 200),
        escalationContact: text(req.body.escalationContact, 200),
        businessHours: req.body.businessHours
          ? cleanHours(req.body.businessHours, 'Service hours')
          : undefined,
      });
      await recordAudit({
        actor: req.employee._id,
        action: 'DEPARTMENT_CREATED',
        entity: 'Department',
        entityId: department._id,
        changes: diffFields({}, department.toObject(), ['code', 'name', 'receivesTickets']),
      });
      res.status(201).json(department);
    }),
  );

  router.patch(
    '/departments/:id',
    wrap(async (req, res) => {
      const department = await Department.findById(req.params.id);
      if (!department) throw new HttpError(404, 'Department not found');
      const updates = {};
      for (const [key, max] of [
        ['name', 200],
        ['serviceHours', 200],
        ['escalationContact', 200],
      ]) {
        const value = text(req.body[key], max);
        if (value !== undefined) updates[key] = value;
      }
      if (updates.name === '') throw new HttpError(400, 'Name is required');
      // null: use the SLA policy's default hours.
      if (req.body.businessHours !== undefined)
        updates.businessHours = cleanHours(req.body.businessHours, 'Service hours') ?? {
          days: [],
        };
      for (const key of ['active', 'receivesTickets']) {
        const value = flag(req.body[key], key);
        if (value !== undefined) updates[key] = value;
      }

      const closing = updates.active === false || updates.receivesTickets === false;
      if (closing) {
        if (department.hod || department.backupHod)
          throw new HttpError(409, 'Clear the HoD and backup HoD first');
        if (await Category.exists({ department: department._id, active: true }))
          throw new HttpError(409, "Move or deactivate this department's categories first");
        if (
          await Ticket.exists({
            department: department._id,
            status: { $in: ['TRIAGE', ...OPEN_TICKET_STATUSES] },
          })
        )
          throw new HttpError(409, 'This department still has open tickets');
      }

      const changes = diffFields(department.toObject(), updates, Object.keys(updates));
      if (Object.keys(changes).length) {
        department.set(updates);
        await department.save();
        await recordAudit({
          actor: req.employee._id,
          action: 'DEPARTMENT_UPDATED',
          entity: 'Department',
          entityId: department._id,
          changes,
          reason: text(req.body.reason, 500) || undefined,
        });
      }
      res.json(department);
    }),
  );

  router.put(
    '/departments/:id/hod',
    wrap(async (req, res) => {
      const { ticketsMoved } = await setHod({
        departmentId: idOrNull(req.params.id, 'Department'),
        role: req.body.role,
        employeeId: idOrNull(req.body.employee, 'Employee'),
        actor: req.employee._id,
        reason: requireReason(req.body),
      });
      res.json({ ok: true, ticketsMoved });
    }),
  );

  router.get(
    '/departments/:id/history',
    wrap(async (req, res) => {
      const departmentId = idOrNull(req.params.id, 'Department');
      const [assignments, history] = await Promise.all([
        HodAssignment.find({ department: departmentId })
          .sort({ effectiveFrom: -1 })
          .populate('employee', 'employeeId name active')
          .populate('assignedBy endedBy', 'employeeId name'),
        AuditEvent.find({ entity: 'Department', entityId: departmentId })
          .sort({ at: -1 })
          .limit(100)
          .populate('actor', 'employeeId name'),
      ]);
      res.json({ assignments, history });
    }),
  );

  // ---- Categories ----
  router.get(
    '/categories',
    wrap(async (_req, res) =>
      res.json(
        await Category.find()
          .sort({ name: 1 })
          .populate('department', 'code name active receivesTickets'),
      ),
    ),
  );

  router.post(
    '/categories',
    wrap(async (req, res) => {
      const department = await requireReceivingDepartment(req.body.department);
      const category = await Category.create({
        code: text(req.body.code, 40),
        name: text(req.body.name, 200),
        keywords: cleanKeywords(req.body.keywords) ?? [],
        department: department._id,
        autoRoute: flag(req.body.autoRoute, 'autoRoute') ?? true,
        priority: priorityOf(req.body.priority) ?? 'NORMAL',
        restricted: flag(req.body.restricted, 'restricted') ?? false,
        sla: req.body.sla ? (cleanCategorySla(req.body.sla) ?? undefined) : undefined,
      });
      await recordAudit({
        actor: req.employee._id,
        action: 'CATEGORY_CREATED',
        entity: 'Category',
        entityId: category._id,
        changes: diffFields({}, category.toObject(), [
          'code',
          'name',
          'keywords',
          'department',
          'autoRoute',
          'priority',
          'restricted',
          'sla',
        ]),
      });
      await publishRules(req.employee._id, category, 'created');
      res.status(201).json(category);
    }),
  );

  router.patch(
    '/categories/:id',
    wrap(async (req, res) => {
      const category = await Category.findById(req.params.id);
      if (!category) throw new HttpError(404, 'Category not found');
      const updates = {};
      const name = text(req.body.name, 200);
      if (name !== undefined) {
        if (!name) throw new HttpError(400, 'Name is required');
        updates.name = name;
      }
      const keywords = cleanKeywords(req.body.keywords);
      if (keywords !== undefined) updates.keywords = keywords;
      if (req.body.department !== undefined)
        updates.department = (await requireReceivingDepartment(req.body.department))._id;
      const active = flag(req.body.active, 'active');
      if (active !== undefined) updates.active = active;
      const autoRoute = flag(req.body.autoRoute, 'autoRoute');
      if (autoRoute !== undefined) updates.autoRoute = autoRoute;
      const priority = priorityOf(req.body.priority);
      if (priority !== undefined) updates.priority = priority;
      const restricted = flag(req.body.restricted, 'restricted');
      if (restricted !== undefined) updates.restricted = restricted;
      // null: the SLA policy's targets for the ticket's priority apply.
      if (req.body.sla !== undefined)
        updates.sla = cleanCategorySla(req.body.sla) ?? {
          responseMinutes: undefined,
          resolutionMinutes: undefined,
        };
      if (updates.active === true && !updates.department)
        await requireReceivingDepartment(category.department);

      const changes = diffFields(category.toObject(), updates, Object.keys(updates));
      if (Object.keys(changes).length) {
        category.set(updates);
        await category.save();
        await recordAudit({
          actor: req.employee._id,
          action: 'CATEGORY_UPDATED',
          entity: 'Category',
          entityId: category._id,
          changes,
          reason: text(req.body.reason, 500) || undefined,
        });
        await publishRules(req.employee._id, category, 'updated');
      }
      res.json(category);
    }),
  );

  // ---- Health and history ----
  router.get(
    '/masters/exceptions',
    wrap(async (_req, res) => res.json(await masterExceptions())),
  );

  router.get(
    '/audit',
    wrap(async (req, res) => {
      const filter = {};
      if (typeof req.query.entity === 'string') filter.entity = req.query.entity;
      if (req.query.entityId) filter.entityId = idOrNull(req.query.entityId, 'entityId');
      res.json(
        await AuditEvent.find(filter)
          .sort({ at: -1 })
          .limit(200)
          .populate('actor', 'employeeId name'),
      );
    }),
  );

  return router;
}
