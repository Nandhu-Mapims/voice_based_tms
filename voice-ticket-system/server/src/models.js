import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const opts = { timestamps: true };

// Index definitions here are for development (MONGO_AUTO_INDEX=true).
// Production indexes come from server/migrations; keep both in step.

export const Department = model(
  'Department',
  new Schema(
    {
      name: { type: String, required: true, trim: true, unique: true },
      code: { type: String, required: true, trim: true, uppercase: true, unique: true },
      hod: { type: Schema.Types.ObjectId, ref: 'Employee' },
      active: { type: Boolean, default: true },
    },
    opts,
  ),
);

export const Employee = model(
  'Employee',
  new Schema(
    {
      employeeId: { type: String, required: true, trim: true, unique: true },
      name: { type: String, required: true, trim: true },
      department: { type: Schema.Types.ObjectId, ref: 'Department', index: true },
      designation: String,
      phone: String,
      passwordHash: { type: String, required: true, select: false },
      // Incremented whenever existing sessions must end (password change); checked on every request.
      sessionVersion: { type: Number, default: 0 },
      role: { type: String, enum: ['EMPLOYEE', 'HOD', 'ADMIN'], default: 'EMPLOYEE' },
      active: { type: Boolean, default: true },
    },
    opts,
  ),
);

export const Category = model(
  'Category',
  new Schema(
    {
      code: { type: String, required: true, trim: true, uppercase: true, unique: true },
      name: { type: String, required: true, trim: true, unique: true },
      keywords: [{ type: String, trim: true }],
      department: { type: Schema.Types.ObjectId, ref: 'Department', required: true, index: true },
      active: { type: Boolean, default: true },
    },
    opts,
  ),
);

const eventSchema = new Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'Employee' },
    action: String,
    note: String,
  },
  { _id: false },
);

const ticketSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    requester: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    description: { type: String, required: true, maxlength: 5000 },
    languageCode: String,
    location: { type: String, trim: true, maxlength: 200 },
    category: { type: Schema.Types.ObjectId, ref: 'Category' },
    department: { type: Schema.Types.ObjectId, ref: 'Department' },
    hod: { type: Schema.Types.ObjectId, ref: 'Employee' },
    routing: { type: String, enum: ['AUTO', 'TRIAGE'], required: true },
    status: {
      type: String,
      enum: ['TRIAGE', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'],
      required: true,
    },
    events: [eventSchema],
  },
  opts,
);
// Queue and list queries: requester's own tickets, HoD queue, department queue, triage/status views.
ticketSchema.index({ requester: 1, createdAt: -1 });
ticketSchema.index({ hod: 1, status: 1, createdAt: -1 });
ticketSchema.index({ department: 1, status: 1, createdAt: -1 });
ticketSchema.index({ status: 1, createdAt: -1 });

export const Ticket = model('Ticket', ticketSchema);
