import express from 'express';
import multer from 'multer';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import {
  commitEmployeeImport,
  discardImport,
  importIssueRows,
  previewEmployeeImport,
  uploadEmployeeFile,
} from '../imports/employees.js';
import { IMPORT_FIELDS } from '../imports/mapping.js';
import { MAX_IMPORT_BYTES } from '../imports/parse.js';
import { ImportRun } from '../models.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, /\.(xlsx|csv)$/i.test(file.originalname)),
});

// Spreadsheet programs run cells that start with these characters as formulas.
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const RUN_SUMMARY_FIELDS =
  'kind status fileName fileSize checksum headers mapping options preview result failure uploadedBy previewedBy committedBy committedAt createdAt';

export function importRoutes({ requireAuth }) {
  const router = express.Router();
  router.use('/imports', requireAuth, requireRole('ADMIN'));

  router.get('/imports/fields', (_req, res) =>
    res.json(
      IMPORT_FIELDS.map(({ key, label, required }) => ({
        key,
        label,
        required: Boolean(required),
      })),
    ),
  );

  router.get(
    '/imports',
    wrap(async (_req, res) =>
      res.json(
        await ImportRun.find()
          .select(
            'kind status fileName rowCount preview.summary result failure createdAt committedAt',
          )
          .sort({ createdAt: -1 })
          .limit(50)
          .populate('uploadedBy committedBy', 'employeeId name'),
      ),
    ),
  );

  router.post(
    '/imports/employees',
    upload.single('file'),
    wrap(async (req, res) => {
      if (!req.file) throw new HttpError(400, 'Upload an .xlsx or .csv file (5 MB maximum)');
      res.status(201).json(
        await uploadEmployeeFile({
          buffer: req.file.buffer,
          fileName: req.file.originalname,
          actor: req.employee._id,
        }),
      );
    }),
  );

  router.get(
    '/imports/:id',
    wrap(async (req, res) => {
      const run = await ImportRun.findById(req.params.id)
        .select(RUN_SUMMARY_FIELDS)
        .populate('uploadedBy previewedBy committedBy', 'employeeId name');
      if (!run) throw new HttpError(404, 'Import not found');
      res.json(run);
    }),
  );

  router.post(
    '/imports/:id/preview',
    wrap(async (req, res) =>
      res.json(
        await previewEmployeeImport({
          runId: req.params.id,
          mapping: req.body?.mapping,
          options: req.body?.options,
          actor: req.employee._id,
        }),
      ),
    ),
  );

  router.post(
    '/imports/:id/commit',
    wrap(async (req, res) =>
      res.json(await commitEmployeeImport({ runId: req.params.id, actor: req.employee._id })),
    ),
  );

  router.post(
    '/imports/:id/discard',
    wrap(async (req, res) => {
      await discardImport(req.params.id);
      res.json({ ok: true });
    }),
  );

  router.get(
    '/imports/:id/issues.csv',
    wrap(async (req, res) => {
      const rows = await importIssueRows(req.params.id);
      const lines = [
        ['Row', 'Employee ID', 'Name', 'Problems', 'Warnings'],
        ...rows.map((r) => [r.row, r.employeeId, r.name, r.problems, r.warnings]),
      ].map((cells) => cells.map(csvCell).join(','));
      res
        .type('text/csv')
        .attachment(`import-${req.params.id}-issues.csv`)
        // Byte-order mark so Excel opens the UTF-8 file with Tamil names intact.
        .send(`\uFEFF${lines.join('\r\n')}\r\n`);
    }),
  );

  return router;
}
