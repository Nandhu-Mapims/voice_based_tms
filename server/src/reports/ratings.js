// Star ratings employees give when they confirm a fix (CONFIRM, ticket.feedback), credited to the
// staff member who resolved the ticket (ticket.resolution.by).
//
// - ratingReport: the Reports page. Ratings given in the period (feedback.at), with the same
//   scope and dimension filters as every other figure; the per-person table only for admins.
// - employeeRatings: one person's ratings for their own Account page and the admin Employees
//   page. The caller passes the viewer's scope filter, so an admin does not see restricted
//   tickets of departments they do not work in.
//
// Comments are shown only when privacyFlags finds nothing that looks like patient details.
import mongoose from 'mongoose';
import { Employee, Ticket } from '../models.js';
import { privacyFlags } from '../privacy.js';
import { dimensionFilter } from './query.js';

/** Fewer ratings than this and a person is listed, but not ranked: one 5 is not "top rated". */
export const MIN_RATINGS_TO_RANK = 3;
const RECENT = 5;

const rated = { 'feedback.rating': { $gte: 1, $lte: 5 } };
const round1 = (value) => (value == null ? null : Math.round(value * 10) / 10);

// Ratings per star, 1 to 5, inside a $group.
const starCounts = Object.fromEntries(
  [1, 2, 3, 4, 5].map((n) => [
    `s${n}`,
    { $sum: { $cond: [{ $eq: ['$feedback.rating', n] }, 1, 0] } },
  ]),
);
const stars = (row) => [1, 2, 3, 4, 5].map((n) => row?.[`s${n}`] ?? 0);
const summary = (row) => ({
  count: row?.count ?? 0,
  average: round1(row?.average ?? null),
  stars: stars(row),
});

/** Ratings given in the report's period, within the viewer's scope and filters. */
export async function ratingReport(scope, parsed, now = new Date()) {
  const [facets] = await Ticket.aggregate([
    {
      $match: {
        $and: [
          dimensionFilter(scope, parsed.dimensions, now),
          rated,
          { 'feedback.at': { $gte: parsed.from, $lt: parsed.to } },
        ],
      },
    },
    {
      $facet: {
        overall: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              average: { $avg: '$feedback.rating' },
              ...starCounts,
            },
          },
        ],
        // Who resolved it; tickets without a resolver on record are left out of the table.
        byStaff: scope.admin
          ? [
              { $match: { 'resolution.by': { $type: 'objectId' } } },
              {
                $group: {
                  _id: '$resolution.by',
                  count: { $sum: 1 },
                  average: { $avg: '$feedback.rating' },
                  ...starCounts,
                },
              },
            ]
          : [{ $match: { _id: null } }],
      },
    },
  ]);

  const result = { ...summary(facets.overall[0]), minToRank: MIN_RATINGS_TO_RANK };
  if (!scope.admin) return result;

  const people = await Employee.find({ _id: { $in: facets.byStaff.map((row) => row._id) } })
    .select('employeeId name active department')
    .populate('department', 'name')
    .lean();
  const byId = new Map(people.map((p) => [String(p._id), p]));
  result.staff = facets.byStaff
    .map((row) => {
      const person = byId.get(String(row._id));
      return {
        employee: person
          ? {
              _id: person._id,
              employeeId: person.employeeId,
              name: person.name,
              active: person.active,
              department: person.department?.name ?? null,
            }
          : { _id: row._id, employeeId: null, name: 'Unknown', active: false, department: null },
        ...summary(row),
        ranked: row.count >= MIN_RATINGS_TO_RANK,
      };
    })
    // Ranked people first, best average first; more ratings break a tie.
    .sort(
      (a, b) => Number(b.ranked) - Number(a.ranked) || b.average - a.average || b.count - a.count,
    );
  return result;
}

/**
 * One person's ratings, all time, with the latest few. `filter` is the viewer's scope (none when
 * the person looks at their own ratings).
 */
export async function employeeRatings(employeeId, { filter } = {}) {
  const id = new mongoose.Types.ObjectId(String(employeeId));
  const match = { $and: [{ 'resolution.by': id }, rated, ...(filter ? [filter] : [])] };
  const [facets] = await Ticket.aggregate([
    { $match: match },
    {
      $facet: {
        overall: [
          {
            $group: {
              _id: null,
              count: { $sum: 1 },
              average: { $avg: '$feedback.rating' },
              ...starCounts,
            },
          },
        ],
        recent: [
          { $sort: { 'feedback.at': -1 } },
          { $limit: RECENT },
          { $project: { number: 1, feedback: 1 } },
        ],
      },
    },
  ]);
  return {
    ...summary(facets.overall[0]),
    recent: facets.recent.map((ticket) => {
      const comment = ticket.feedback.comment?.trim();
      return {
        ticket: ticket._id,
        number: ticket.number,
        rating: ticket.feedback.rating,
        at: ticket.feedback.at,
        comment: comment && !privacyFlags(comment).length ? comment : undefined,
      };
    }),
  };
}
