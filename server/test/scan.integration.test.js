// Attachment virus check against a stand-in clamd that speaks the INSTREAM protocol: clean files
// are stored, flagged files are refused and audited, and an unreachable clamd refuses the upload
// (fail closed) while the ticket itself is unaffected.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import mongoose from 'mongoose';
import { AuditEvent, Ticket } from '../src/models.js';
import { clamdInstream, readVerdict } from '../src/scan.js';
import { REMOVED_TEXT, redactTicket } from '../src/tickets/redact.js';
import { skipWithoutMongo as skip, startTestApi } from './support.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const FLAG = 'FLAG-THIS-FILE';

/** A clamd stand-in: reads the stream, answers FOUND when the bytes contain FLAG. */
async function fakeClamd() {
  const server = net.createServer((socket) => {
    const parts = [];
    socket.on('data', (data) => {
      parts.push(data);
      const all = Buffer.concat(parts);
      // Command, then [length][bytes]... ending with a zero length.
      if (!all.subarray(0, 10).equals(Buffer.from('zINSTREAM\0'))) return;
      let offset = 10;
      const body = [];
      while (offset + 4 <= all.length) {
        const size = all.readUInt32BE(offset);
        if (size === 0) {
          const found = Buffer.concat(body).includes(FLAG);
          socket.end(found ? 'stream: Test.Signature FOUND\0' : 'stream: OK\0');
          return;
        }
        if (offset + 4 + size > all.length) return;
        body.push(all.subarray(offset + 4, offset + 4 + size));
        offset += 4 + size;
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

test('clamd replies are read as clean, a finding or an error', () => {
  assert.deepEqual(readVerdict('stream: OK'), { clean: true });
  assert.deepEqual(readVerdict('stream: Win.Test.EICAR_HDB-1 FOUND'), {
    clean: false,
    signature: 'Win.Test.EICAR_HDB-1',
  });
  assert.ok(readVerdict('INSTREAM size limit exceeded. ERROR').error);
});

test('the INSTREAM client sends large files in chunks', async () => {
  const clamd = await fakeClamd();
  const settings = { host: '127.0.0.1', port: clamd.address().port, timeoutMs: 5000 };
  const big = Buffer.concat([Buffer.alloc(200_000, 1), Buffer.from(FLAG)]);
  assert.equal(await clamdInstream(big, settings), 'stream: Test.Signature FOUND');
  assert.equal(await clamdInstream(PNG, settings), 'stream: OK');
  clamd.close();
});

let api;
let clamd;
let token;
let ticketId;

before(async () => {
  if (skip) return;
  clamd = await fakeClamd();
  api = await startTestApi({
    env: { CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(clamd.address().port) },
  });
  await api.createAccount({ employeeId: 'SCAN-1', name: 'Uploader' });
  token = await api.login('SCAN-1');
  const created = await api.call('POST', '/tickets', {
    token,
    body: {
      description: 'The wristband printer jammed for UHID 20231234, ward printer shows a paper jam',
      location: 'Ward 3',
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.deepEqual(created.data.privacyFlags, ['RECORD_NUMBER'], 'flagged at intake');
  ticketId = created.data._id;
});
after(async () => {
  clamd?.close();
  await api?.close();
});

const upload = (bytes, name = 'photo.png') => {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'image/png' }), name);
  return api.call('POST', `/tickets/${ticketId}/attachments`, { token, form });
};
const storedFiles = () => mongoose.connection.db.collection('attachments.files').countDocuments();

test(
  'a clean file is stored; a flagged one is refused, audited and not stored',
  { skip },
  async () => {
    assert.equal((await upload(PNG)).status, 201);
    assert.equal(await storedFiles(), 1);

    const flagged = await upload(Buffer.concat([PNG, Buffer.from(FLAG)]), 'bad.png');
    assert.equal(flagged.status, 422);
    assert.equal(flagged.data.code, 'FILE_INFECTED');
    assert.equal(await storedFiles(), 1, 'nothing written for the flagged file');
    const ticket = await Ticket.findById(ticketId);
    assert.equal(ticket.attachments.length, 1);
    const audit = await AuditEvent.findOne({ action: 'ATTACHMENT_REFUSED' });
    assert.match(audit.reason, /Test\.Signature/);
  },
);

test(
  'with clamd unreachable, uploads are refused and the ticket still works',
  { skip },
  async () => {
    clamd.close();
    await once(clamd, 'close');
    const refused = await upload(PNG);
    assert.equal(refused.status, 503);
    assert.equal(refused.data.code, 'SCAN_UNAVAILABLE');
    assert.equal(await storedFiles(), 1);
    const reply = await api.call('POST', `/tickets/${ticketId}/actions`, {
      token,
      body: { action: 'ADD_INFO', note: 'Photo will follow' },
    });
    assert.notEqual(reply.status, 500);
    assert.equal((await api.call('GET', `/tickets/${ticketId}`, { token })).status, 200);
  },
);

test('an administrator can remove patient details and files from a ticket', { skip }, async () => {
  const before = await Ticket.findById(ticketId);
  const removed = await redactTicket({
    number: before.number,
    reason: 'UHID in the description (privacy request 1)',
    description: true,
    attachments: ['all'],
  });
  assert.equal(removed.length, 2);
  const after = await Ticket.findById(ticketId);
  assert.equal(after.description, REMOVED_TEXT);
  assert.equal(after.attachments.length, 0);
  assert.equal(after.privacyFlags, undefined);
  assert.equal(after.events.at(-1).action, 'REDACTED');
  assert.equal(await storedFiles(), 0, 'the file is deleted from GridFS');
  assert.equal(await mongoose.connection.db.collection('attachments.chunks').countDocuments(), 0);
  assert.ok(await AuditEvent.findOne({ action: 'TICKET_REDACTED', entityId: after._id }));
  await assert.rejects(redactTicket({ number: before.number, reason: 'x' }), /reason/);
});
