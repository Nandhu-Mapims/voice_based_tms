// Ticket numbers people can read out and type: TKT-1001, TKT-1002, … (user decision, December
// 2026, replacing TKT-<time>-<random>; tickets raised before keep their old numbers). One counter
// document in `counters`, raised atomically, so two submits at the same moment never share a
// number. A ticket that fails to save leaves a gap, which is harmless.
import mongoose from 'mongoose';

export const FIRST_TICKET_NUMBER = 1001;
const PREFIX = 'TKT-';

/** The next ticket number. */
export async function nextTicketNumber() {
  const counters = mongoose.connection.db.collection('counters');
  for (let attempt = 1; ; attempt += 1) {
    try {
      const counter = await counters.findOneAndUpdate(
        { _id: 'ticket' },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after' },
      );
      return `${PREFIX}${FIRST_TICKET_NUMBER - 1 + counter.seq}`;
    } catch (err) {
      // The very first two tickets raced to create the counter: the loser simply tries again.
      if (err.code !== 11000 || attempt >= 3) throw err;
    }
  }
}
