// Star ratings from closing tickets, credited to whoever resolved the ticket: on the person's own
// Account page, on the admin Employees page, and as top-rated staff on the admin Reports page.
// Restricted tickets stay out of an admin's view unless the admin works in that department.
// Skipped unless TEST_MONGO_URI is set. Tests run in order.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Category, Department } from '../src/models.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
let api;
const tokens = {};
const ids = {};

before(async () => {
  if (skip) return;
  api = await startTestApi({ routingMode: 'AUTO' });
  const [it, hr] = await Promise.all([
    Department.create({ code: 'IT', name: 'IT', receivesTickets: true }),
    Department.create({ code: 'HR', name: 'HR', receivesTickets: true }),
  ]);
  const [ita, itb, hra] = await Promise.all([
    api.createAccount({ employeeId: 'ITA', name: 'IT Staff A', department: it._id }),
    api.createAccount({ employeeId: 'ITB', name: 'IT Staff B', department: it._id }),
    api.createAccount({ employeeId: 'HRA', name: 'HR Staff', department: hr._id }),
  ]);
  await Category.create([
    { code: 'IT-EQ', name: 'IT equipment', department: it, keywords: ['printer'] },
    { code: 'PAYROLL', name: 'Payroll', department: hr, keywords: ['salary'], restricted: true },
  ]);
  await api.createAccount({ employeeId: 'EMP1', name: 'Nurse One' });
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  Object.assign(ids, { it: it.id, ita: ita.id, itb: itb.id, hra: hra.id });
  for (const id of ['ITA', 'ITB', 'HRA', 'EMP1', 'ADMIN1']) tokens[id] = await api.login(id);
});
after(async () => {
  if (!skip) await api.close();
});

const ok = async (promise, status = 200) => {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
};
const get = (who, path) => ok(api.call('GET', path, { token: tokens[who] }));
const act = (id, who, action, fields = {}) =>
  ok(
    api.call('POST', `/tickets/${id}/actions`, { token: tokens[who], body: { action, ...fields } }),
  );
/** A ticket raised by EMP1, picked up and resolved by `who`, closed with `rating`. */
async function closedTicket(description, who, rating, text) {
  const ticket = await ok(
    api.call('POST', '/tickets', { token: tokens.EMP1, body: { description } }),
    201,
  );
  await act(ticket._id, who, 'TAKE');
  await act(ticket._id, who, 'RESOLVE', { text: 'Done' });
  await act(ticket._id, 'EMP1', 'CONFIRM', {
    ...(rating && { rating }),
    ...(text && { text }),
  });
  return ticket;
}

test('setting up: rated tickets for three staff members, one restricted', { skip }, async () => {
  await closedTicket('The printer in ward 3 is not printing', 'ITA', 5, 'Quick fix, thanks');
  await closedTicket('Printer jams on every page', 'ITA', 4);
  ids.privateComment = (
    await closedTicket(
      'Printer offline in OPD',
      'ITA',
      5,
      'Fixed while patient name Mrs. Rani waited',
    )
  )._id;
  await closedTicket('Printer toner is empty', 'ITB', 2, 'Took two days');
  await closedTicket('My salary for November was paid short', 'HRA', 5);
  // Closed without stars: not a rating.
  await closedTicket('Printer cable missing', 'ITB');
});

test('the person who resolved the tickets sees their own ratings', { skip }, async () => {
  const mine = await get('ITA', '/me/ratings');
  assert.equal(mine.count, 3);
  assert.equal(mine.average, 4.7);
  assert.deepEqual(mine.stars, [0, 0, 0, 1, 2], 'how many of each star, 1 to 5');
  assert.equal(mine.recent.length, 3);
  assert.equal(mine.recent[0].ticket, ids.privateComment, 'newest first');
  assert.equal(mine.recent[0].comment, undefined, 'a comment with patient details is not shown');
  assert.equal(mine.recent[2].comment, 'Quick fix, thanks');
  assert.match(mine.recent[0].number, /^TKT-\d{4,}$/);

  // Restricted tickets count for the person who handled them.
  assert.equal((await get('HRA', '/me/ratings')).count, 1);
  // Someone who never resolved a ticket.
  const none = await get('EMP1', '/me/ratings');
  assert.deepEqual(
    { count: none.count, average: none.average, recent: none.recent },
    { count: 0, average: null, recent: [] },
  );
  assert.equal((await api.call('GET', '/me/ratings')).status, 401);
});

test('an admin sees each employee’s ratings, without restricted tickets', { skip }, async () => {
  const ita = await get('ADMIN1', `/employees/${ids.ita}`);
  assert.equal(ita.ratings.count, 3);
  assert.equal(ita.ratings.average, 4.7);
  const hra = await get('ADMIN1', `/employees/${ids.hra}`);
  assert.equal(hra.ratings.count, 0, 'the payroll rating is not shown to a general admin');
});

test(
  'admin reports rank the staff by rating; department staff get only the total',
  { skip },
  async () => {
    const report = await get('ADMIN1', '/reports/summary');
    assert.equal(report.ratings.count, 4, 'the restricted payroll rating is left out');
    assert.equal(report.ratings.average, 4);
    assert.deepEqual(report.ratings.stars, [0, 1, 0, 1, 2]);
    assert.equal(report.ratings.minToRank, 3);
    const staff = report.ratings.staff.map((row) => [
      row.employee.employeeId,
      row.count,
      row.average,
      row.ranked,
    ]);
    assert.deepEqual(staff, [
      ['ITA', 3, 4.7, true],
      ['ITB', 1, 2, false],
    ]);
    assert.equal(report.ratings.staff[0].employee.department, 'IT');

    // The department filter applies to ratings like every other figure.
    const filtered = await get('ADMIN1', `/reports/summary?department=${ids.it}`);
    assert.equal(filtered.ratings.count, 4);
    // A period without ratings.
    const empty = await get('ADMIN1', '/reports/summary?from=2026-01-01&to=2026-01-31');
    assert.deepEqual([empty.ratings.count, empty.ratings.staff], [0, []]);

    // Department staff see their departments' total, not the per-person table.
    const it = await get('ITB', '/reports/summary');
    assert.equal(it.ratings.count, 4);
    assert.equal(it.ratings.staff, undefined);
    const hr = await get('HRA', '/reports/summary');
    assert.equal(hr.ratings.count, 1, 'the payroll rating counts in HR’s own report');
  },
);
