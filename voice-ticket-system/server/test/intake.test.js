// Access codes, password rules and attachment checks. No database needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkNewPassword, formatCode, generateCode, normalizeCode } from '../src/accounts.js';
import { detectAttachmentType, safeFileName } from '../src/routes/tickets.js';

test('codes are 8 unambiguous characters and survive the way people type them', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const code = generateCode();
    assert.match(code, /^[A-HJKMNP-Z2-9]{8}$/);
    seen.add(code);
  }
  assert.equal(seen.size, 200);
  assert.equal(formatCode('ABCD2345'), 'ABCD-2345');
  assert.equal(normalizeCode(' abcd-2345 '), 'ABCD2345');
  assert.equal(normalizeCode('ab cd 23 45'), 'ABCD2345');
});

test('a new password must be long enough and must not contain the employee ID', () => {
  const employee = { employeeId: 'MAP1001' };
  assert.throws(() => checkNewPassword('short', employee), /12 to 200/);
  assert.throws(() => checkNewPassword('x'.repeat(201), employee), /12 to 200/);
  assert.throws(() => checkNewPassword('my-map1001-password', employee), /employee ID/);
  assert.doesNotThrow(() => checkNewPassword('correct horse battery', employee));
  // Very short IDs are not checked, or most passwords would be refused.
  assert.doesNotThrow(() => checkNewPassword('a7 is in this password', { employeeId: 'A7' }));
});

test('attachment types come from the file bytes, not the name', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
  const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');
  const pdf = Buffer.from('%PDF-1.7\n');
  assert.equal(detectAttachmentType(jpeg), 'image/jpeg');
  assert.equal(detectAttachmentType(png), 'image/png');
  assert.equal(detectAttachmentType(webp), 'image/webp');
  assert.equal(detectAttachmentType(pdf), 'application/pdf');
  assert.equal(detectAttachmentType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">')), null);
  assert.equal(detectAttachmentType(Buffer.from('MZ\x90\0')), null);
});

test('attachment names lose paths, quotes and control characters', () => {
  assert.equal(safeFileName('C:\\Users\\me\\photo 1.jpg', 'image/jpeg'), 'photo 1.jpg');
  assert.equal(safeFileName('../../etc/"x"\n.png', 'image/png'), 'x.png');
  assert.equal(safeFileName('', 'image/png'), 'attachment.png');
  assert.equal(safeFileName('பழுது.pdf', 'application/pdf'), 'பழுது.pdf');
});
