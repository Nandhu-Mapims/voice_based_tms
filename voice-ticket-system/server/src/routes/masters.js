import express from 'express';
import { Category, Department, Employee } from '../models.js';
import { requireRole } from '../auth.js';
import { hashPassword, isAcceptablePassword, MIN_PASSWORD_LENGTH } from '../passwords.js';
import { wrap } from '../http.js';

export function masterRoutes({ requireAuth }) {
  const router = express.Router();
  router.use(
    ['/masters', '/departments', '/categories', '/employees'],
    requireAuth,
    requireRole('ADMIN'),
  );

  router.get(
    '/masters',
    wrap(async (_req, res) =>
      res.json({
        departments: await Department.find().populate('hod', 'name employeeId'),
        categories: await Category.find().populate('department', 'name'),
        employees: await Employee.find()
          .select('employeeId name designation role department active')
          .limit(2000),
      }),
    ),
  );

  router.post(
    '/departments',
    wrap(async (req, res) =>
      res.status(201).json(
        await Department.create({
          name: req.body.name,
          code: req.body.code,
          hod: req.body.hod || undefined,
        }),
      ),
    ),
  );

  router.patch(
    '/departments/:id',
    wrap(async (req, res) => {
      const department = await Department.findByIdAndUpdate(
        req.params.id,
        { hod: req.body.hod, active: req.body.active },
        { new: true, runValidators: true },
      );
      if (!department) return res.status(404).json({ error: 'Department not found' });
      res.json(department);
    }),
  );

  router.post(
    '/categories',
    wrap(async (req, res) =>
      res.status(201).json(
        await Category.create({
          code: req.body.code,
          name: req.body.name,
          keywords: req.body.keywords,
          department: req.body.department,
        }),
      ),
    ),
  );

  router.post(
    '/employees',
    wrap(async (req, res) => {
      const { employeeId, name, designation, department, role, password } = req.body;
      if (!isAcceptablePassword(password))
        return res
          .status(400)
          .json({ error: `Initial password must have at least ${MIN_PASSWORD_LENGTH} characters` });
      const employee = await Employee.create({
        employeeId,
        name,
        designation,
        department,
        role,
        passwordHash: await hashPassword(password),
      });
      res.status(201).json({ id: employee.id, employeeId: employee.employeeId });
    }),
  );

  return router;
}
