// Admin routing controls: settings and versions, a test box, the test corpus with evaluation,
// live metrics, and the review sample pilot owners check before automatic routing is enabled.
import express from 'express';
import mongoose from 'mongoose';
import { parse } from 'csv-parse/sync';
import { diffFields, recordAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import { toCsv } from '../csv.js';
import { HttpError, wrap } from '../http.js';
import {
  Category,
  Department,
  ROUTING_EXAMPLE_SOURCES,
  RoutingExample,
  RoutingRuleset,
  Ticket,
} from '../models.js';
import { compileRules, routeText } from '../routing/engine.js';
import { evaluateCorpus, REVIEW_KINDS, reviewSample, routingMetrics } from '../routing/metrics.js';
import { cleanRoutingSettings, DEFAULT_ROUTING_SETTINGS } from '../routing/settings.js';
import { emergencySettings, saveEmergencySettings } from '../routing/emergency.js';
import { currentRules, routingSettings, saveRoutingSettings } from '../routing/service.js';

const PERIODS = [7, 30, 90];
const MAX_IMPORT_ROWS = 2000;
const MAX_EXAMPLES = 5000;
const SETTING_FIELDS = [
  'mode',
  'minScore',
  'minLead',
  'locationTerms',
  'urgentTerms',
  'emergencyTerms',
  'variants',
  'classifier',
];

function exampleText(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Text is required');
  const text = value.trim();
  if (text.length < 3 || text.length > 5000)
    throw new HttpError(400, 'Example text must be 3–5000 characters');
  return text;
}

function optionalNote(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, 'Note must be text');
  return value.trim().slice(0, 500) || undefined;
}

async function receivingDepartment(id) {
  const department = mongoose.isValidObjectId(id) ? await Department.findById(id) : null;
  if (!department?.receivesTickets)
    throw new HttpError(400, 'Choose a department that receives tickets');
  return department;
}

async function categoryOf(id, department) {
  if (!id) return null;
  const category = mongoose.isValidObjectId(id) ? await Category.findById(id) : null;
  if (!category || String(category.department) !== String(department._id))
    throw new HttpError(400, 'Choose a category of that department');
  return category;
}

const period = (value) => {
  const days = Number(value ?? 30);
  if (!PERIODS.includes(days)) throw new HttpError(400, 'days must be 7, 30 or 90');
  return days;
};

async function overview(classifierAvailable) {
  const { ruleset, settings, compiled } = await currentRules();
  const versions = await RoutingRuleset.find()
    .sort({ version: -1 })
    .limit(30)
    .select('version createdAt createdBy reason settings.mode')
    .populate('createdBy', 'name employeeId')
    .lean();
  return {
    version: ruleset.version,
    settings,
    defaults: DEFAULT_ROUTING_SETTINGS,
    // Whether an AI classifier adapter is wired in at all (Gemini when its key is set).
    classifierAvailable,
    // The numbers and instruction the intake form shows for an emergency.
    emergency: await emergencySettings(),
    versions: versions.map((v) => ({
      version: v.version,
      createdAt: v.createdAt,
      createdBy: v.createdBy?.name ?? null,
      reason: v.reason ?? null,
      mode: v.settings?.mode ?? null,
    })),
    // Keywords that are place words, so they never decide the department.
    ignoredKeywords: compiled.categories
      .filter((c) => c.ignored.length)
      .map((c) => ({ code: c.code, name: c.name, terms: c.ignored })),
  };
}

export function routingRoutes({ requireAuth, classifierAvailable = false }) {
  const router = express.Router();
  router.use('/routing', requireAuth, requireRole('ADMIN'));

  router.get(
    '/routing',
    wrap(async (_req, res) => res.json(await overview(classifierAvailable))),
  );

  router.get(
    '/routing/versions/:version',
    wrap(async (req, res) => {
      const version = Number(req.params.version);
      const ruleset = Number.isInteger(version)
        ? await RoutingRuleset.findOne({ version }).populate('createdBy', 'name employeeId').lean()
        : null;
      if (!ruleset) throw new HttpError(404, 'Version not found');
      res.json(ruleset);
    }),
  );

  // Changing the mode or thresholds is a policy decision: a reason is required and audited.
  router.put(
    '/routing/settings',
    wrap(async (req, res) => {
      const reason = optionalNote(req.body?.reason);
      if (!reason || reason.length < 3) throw new HttpError(400, 'A reason is required');
      const before = await routingSettings();
      const after = cleanRoutingSettings(req.body?.settings, before);
      const changes = diffFields(before, after, SETTING_FIELDS);
      if (Object.keys(changes).length) {
        await saveRoutingSettings(after, req.employee._id, reason);
        await recordAudit({
          actor: req.employee._id,
          action: 'ROUTING_SETTINGS_UPDATED',
          entity: 'RoutingSettings',
          changes,
          reason,
        });
        await currentRules({ actor: req.employee._id, reason });
      }
      res.json(await overview(classifierAvailable));
    }),
  );

  // The emergency numbers and instruction on the intake form; versioned and audited.
  router.put(
    '/routing/emergency',
    wrap(async (req, res) => {
      const reason = optionalNote(req.body?.reason);
      if (!reason || reason.length < 3) throw new HttpError(400, 'A reason is required');
      const before = await emergencySettings();
      const after = await saveEmergencySettings(req.body?.settings, {
        actor: req.employee._id,
        reason,
      });
      await recordAudit({
        actor: req.employee._id,
        action: 'EMERGENCY_SETTINGS_UPDATED',
        entity: 'EmergencySettings',
        changes: diffFields(before, after, ['message', 'contacts']),
        reason,
      });
      res.json(await overview(classifierAvailable));
    }),
  );

  // Shows how a text would be routed, optionally with unsaved settings. Creates nothing.
  router.post(
    '/routing/test',
    wrap(async (req, res) => {
      const text = exampleText(req.body?.text);
      const rules = await currentRules();
      const settings = req.body?.settings
        ? cleanRoutingSettings(req.body.settings, rules.settings)
        : rules.settings;
      const compiled = req.body?.settings
        ? compileRules({ settings, categories: rules.categories })
        : rules.compiled;
      const result = routeText(compiled, text, {
        serviceStopped: req.body?.serviceStopped === 'YES' ? 'YES' : undefined,
      });
      res.json({
        version: rules.ruleset.version,
        draft: Boolean(req.body?.settings),
        mode: settings.mode,
        wouldAssign: result.decision === 'AUTO' && settings.mode === 'AUTO',
        ...result,
      });
    }),
  );

  router.get(
    '/routing/metrics',
    wrap(async (req, res) => res.json(await routingMetrics({ days: period(req.query.days) }))),
  );

  router.get(
    '/routing/review',
    wrap(async (req, res) => {
      const kind = REVIEW_KINDS.includes(req.query.kind) ? req.query.kind : 'AUTO';
      const size = Math.min(50, Math.max(1, Number(req.query.size) || 20));
      res.json(await reviewSample({ kind, days: period(req.query.days), size }));
    }),
  );

  // The reviewer names the right department; the verdict compares it with what the rules chose.
  router.post(
    '/routing/review/:ticketId',
    wrap(async (req, res) => {
      const ticket = mongoose.isValidObjectId(req.params.ticketId)
        ? await Ticket.findById(req.params.ticketId)
        : null;
      if (!ticket || ticket.restricted) throw new HttpError(404, 'Ticket not found');
      const department = await receivingDepartment(req.body?.departmentId);
      const note = optionalNote(req.body?.note);
      const proposed = ticket.routingDetail?.suggestion?.department;
      const verdict = proposed
        ? String(proposed) === String(department._id)
          ? 'CORRECT'
          : 'WRONG'
        : undefined;
      ticket.set('routingDetail.review', {
        verdict,
        department: department._id,
        by: req.employee._id,
        at: new Date(),
        note,
      });
      await ticket.save();
      await RoutingExample.updateOne(
        { ticket: ticket._id },
        {
          $set: {
            text: ticket.description,
            department: department._id,
            category:
              ticket.category && String(ticket.department) === String(department._id)
                ? ticket.category
                : null,
            source: 'REVIEW',
            note: note ?? null,
            addedBy: req.employee._id,
            active: true,
          },
        },
        { upsert: true },
      );
      res.json({ verdict: verdict ?? null });
    }),
  );

  // ---- Test corpus ----
  router.get(
    '/routing/examples',
    wrap(async (req, res) => {
      const filter = {};
      if (ROUTING_EXAMPLE_SOURCES.includes(req.query.source)) filter.source = req.query.source;
      if (req.query.active === 'true') filter.active = true;
      if (req.query.active === 'false') filter.active = false;
      const [examples, total] = await Promise.all([
        RoutingExample.find(filter)
          .sort({ createdAt: -1 })
          .limit(500)
          .populate('department', 'code name')
          .populate('category', 'code name')
          .populate('ticket', 'number')
          .lean(),
        RoutingExample.countDocuments(filter),
      ]);
      res.json({ total, examples });
    }),
  );

  router.post(
    '/routing/examples',
    wrap(async (req, res) => {
      const department = await receivingDepartment(req.body?.departmentId);
      const category = await categoryOf(req.body?.categoryId, department);
      const example = await RoutingExample.create({
        text: exampleText(req.body?.text),
        department: department._id,
        category: category?._id,
        source: 'MANUAL',
        note: optionalNote(req.body?.note),
        addedBy: req.employee._id,
      });
      res.status(201).json(example);
    }),
  );

  router.patch(
    '/routing/examples/:id',
    wrap(async (req, res) => {
      if (typeof req.body?.active !== 'boolean')
        throw new HttpError(400, 'active must be true or false');
      const example = mongoose.isValidObjectId(req.params.id)
        ? await RoutingExample.findByIdAndUpdate(
            req.params.id,
            { $set: { active: req.body.active } },
            { new: true },
          )
        : null;
      if (!example) throw new HttpError(404, 'Example not found');
      res.json(example);
    }),
  );

  // CSV text with columns text, department (code) and optionally category (code) and note.
  router.post(
    '/routing/examples/import',
    wrap(async (req, res) => {
      if (typeof req.body?.csv !== 'string' || !req.body.csv.trim())
        throw new HttpError(400, 'Choose a CSV file');
      let records;
      try {
        records = parse(req.body.csv, {
          columns: (header) => header.map((h) => h.trim().toLowerCase()),
          bom: true,
          skip_empty_lines: true,
          trim: true,
          relax_column_count: true,
        });
      } catch {
        throw new HttpError(400, 'The file is not valid CSV');
      }
      if (!records.length) throw new HttpError(400, 'The file has no rows');
      if (records.length > MAX_IMPORT_ROWS)
        throw new HttpError(400, `At most ${MAX_IMPORT_ROWS} rows per file`);
      if (!('text' in records[0]) || !('department' in records[0]))
        throw new HttpError(400, 'The file needs "text" and "department" columns');

      const departments = new Map(
        (await Department.find({ receivesTickets: true }).lean()).map((d) => [d.code, d]),
      );
      const categories = new Map((await Category.find().lean()).map((c) => [c.code, c]));
      const existing = new Set(
        (await RoutingExample.find().select('text department').lean()).map(
          (e) => `${e.department}|${e.text.trim().toLowerCase()}`,
        ),
      );
      const problems = [];
      const toAdd = [];
      records.forEach((record, index) => {
        const line = index + 2;
        const text = record.text ?? '';
        const department = departments.get(String(record.department ?? '').toUpperCase());
        const categoryCode = String(record.category ?? '').toUpperCase();
        const category = categoryCode ? categories.get(categoryCode) : null;
        if (text.length < 3 || text.length > 5000)
          return problems.push({ line, problem: 'Text must be 3–5000 characters' });
        if (!department)
          return problems.push({ line, problem: `Unknown department "${record.department}"` });
        if (categoryCode && (!category || String(category.department) !== String(department._id)))
          return problems.push({
            line,
            problem: `Category "${record.category}" is not in that department`,
          });
        const key = `${department._id}|${text.toLowerCase()}`;
        if (existing.has(key)) return problems.push({ line, problem: 'Already in the corpus' });
        existing.add(key);
        toAdd.push({
          text,
          department: department._id,
          category: category?._id,
          source: 'IMPORT',
          note: record.note?.slice(0, 500) || undefined,
          addedBy: req.employee._id,
        });
      });
      if (toAdd.length) await RoutingExample.insertMany(toAdd);
      res.json({ added: toAdd.length, problems });
    }),
  );

  router.get(
    '/routing/examples.csv',
    wrap(async (_req, res) => {
      const examples = await RoutingExample.find({ active: true })
        .sort({ createdAt: 1 })
        .limit(MAX_EXAMPLES)
        .populate('department', 'code')
        .populate('category', 'code')
        .lean();
      res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="routing-examples.csv"',
        'Cache-Control': 'private, no-store',
      });
      res.send(
        toCsv([
          ['text', 'department', 'category', 'source', 'note'],
          ...examples.map((e) => [
            e.text,
            e.department?.code ?? '',
            e.category?.code ?? '',
            e.source,
            e.note ?? '',
          ]),
        ]),
      );
    }),
  );

  // Scores the active corpus with the current rules and, if given, with draft settings, so a
  // change can be judged before it is saved.
  router.post(
    '/routing/evaluate',
    wrap(async (req, res) => {
      const rules = await currentRules();
      const examples = await RoutingExample.find({ active: true })
        .limit(MAX_EXAMPLES)
        .select('text department')
        .lean();
      const names = new Map(
        (await Department.find().select('name').lean()).map((d) => [String(d._id), d.name]),
      );
      const current = evaluateCorpus(rules.compiled, examples);
      let draft = null;
      if (req.body?.settings) {
        const settings = cleanRoutingSettings(req.body.settings, rules.settings);
        draft = evaluateCorpus(compileRules({ settings, categories: rules.categories }), examples);
      }
      const shown = draft ?? current;
      const before = new Map(current.rows.map((row) => [row.id, row.outcome]));
      res.json({
        version: rules.ruleset.version,
        current: current.summary,
        draft: draft?.summary ?? null,
        // Examples the rules get wrong or leave to triage, and any the draft would change.
        rows: shown.rows
          .filter((row) => row.outcome !== 'CORRECT' || before.get(row.id) !== row.outcome)
          .slice(0, 300)
          .map((row) => ({
            ...row,
            expectedName: names.get(row.expected) ?? null,
            before: draft ? before.get(row.id) : undefined,
          })),
      });
    }),
  );

  return router;
}
