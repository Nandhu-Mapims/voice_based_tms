import crypto from 'node:crypto';
import express from 'express';
import { Category, Department, Ticket } from '../models.js';
import { requireRole } from '../auth.js';
import { DEPARTMENT_OWNER_POPULATE, ownerOf, suggestRoute } from '../routing.js';
import { wrap } from '../http.js';

const LIST_FIELDS =
  'number description languageCode location status routing category department hod requester createdAt updatedAt';

// Allowed transitions for the receiving HoD or an admin. The requester may only close a resolved ticket.
const STAFF_TRANSITIONS = {
  ASSIGNED: ['IN_PROGRESS'],
  IN_PROGRESS: ['RESOLVED'],
  RESOLVED: ['IN_PROGRESS'],
};

function newTicketNumber() {
  return `TKT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function ticketRoutes({ requireAuth }) {
  const router = express.Router();

  router.post(
    '/tickets',
    requireAuth,
    wrap(async (req, res) => {
      const description = String(req.body.description || '').trim();
      if (description.length < 10 || description.length > 5000)
        return res.status(400).json({ error: 'Describe the issue in 10–5000 characters' });
      const categories = await Category.find({ active: true }).populate({
        path: 'department',
        populate: DEPARTMENT_OWNER_POPULATE,
      });
      const route = suggestRoute(description, categories);
      const ticket = await Ticket.create({
        number: newTicketNumber(),
        requester: req.employee.id,
        description,
        location: req.body.location,
        languageCode: req.body.languageCode,
        category: route?.category._id,
        department: route?.department._id,
        hod: route?.hod,
        routing: route ? 'AUTO' : 'TRIAGE',
        status: route ? 'ASSIGNED' : 'TRIAGE',
        events: [
          {
            by: req.employee.id,
            action: 'CREATED',
            note: route ? 'Automatically assigned' : 'Awaiting department review',
          },
        ],
      });
      res.status(201).json(ticket);
    }),
  );

  // Visibility is enforced here: admin sees all, a HoD sees own + assigned, an employee sees own.
  router.get(
    '/tickets',
    requireAuth,
    wrap(async (req, res) => {
      const { role, id } = req.employee;
      const filter =
        role === 'ADMIN'
          ? {}
          : role === 'HOD'
            ? { $or: [{ requester: id }, { hod: id }] }
            : { requester: id };
      res.json(
        await Ticket.find(filter)
          .select(LIST_FIELDS)
          .sort({ createdAt: -1 })
          .limit(100)
          .populate('department', 'name')
          .populate('requester', 'name employeeId'),
      );
    }),
  );

  router.patch(
    '/tickets/:id/status',
    requireAuth,
    wrap(async (req, res) => {
      const ticket = await Ticket.findById(req.params.id);
      if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
      const isOwner = String(ticket.requester) === req.employee.id;
      const isHod = req.employee.role === 'HOD' && String(ticket.hod) === req.employee.id;
      const isAdmin = req.employee.role === 'ADMIN';
      const nextStatus = String(req.body.status || '');
      const allowed =
        (isOwner && ticket.status === 'RESOLVED' && nextStatus === 'CLOSED') ||
        ((isHod || isAdmin) && (STAFF_TRANSITIONS[ticket.status] || []).includes(nextStatus));
      if (!allowed) return res.status(403).json({ error: 'This status change is not allowed' });
      ticket.status = nextStatus;
      ticket.events.push({
        by: req.employee.id,
        action: nextStatus,
        note: String(req.body.note || '').slice(0, 500),
      });
      await ticket.save();
      res.json(ticket);
    }),
  );

  router.patch(
    '/tickets/:id/route',
    requireAuth,
    requireRole('ADMIN'),
    wrap(async (req, res) => {
      const ticket = await Ticket.findById(req.params.id);
      const department = await Department.findById(req.body.departmentId).populate(
        DEPARTMENT_OWNER_POPULATE,
      );
      const owner = ownerOf(department);
      if (!ticket || !owner)
        return res
          .status(400)
          .json({ error: 'Choose an active department with an active HoD or backup HoD' });
      if (!['TRIAGE', 'ASSIGNED'].includes(ticket.status))
        return res.status(409).json({ error: 'Only new tickets may be routed' });
      ticket.department = department.id;
      ticket.hod = owner;
      ticket.status = 'ASSIGNED';
      ticket.events.push({
        by: req.employee.id,
        action: 'ROUTED',
        note: `Department: ${department.name}`,
      });
      await ticket.save();
      res.json(ticket);
    }),
  );

  return router;
}
