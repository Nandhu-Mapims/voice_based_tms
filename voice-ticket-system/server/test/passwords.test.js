import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { hashPassword, needsRehash, verifyPassword } from '../src/passwords.js';

test('passwords are hashed with salted scrypt and verified', async () => {
  const hash = await hashPassword('a long pass phrase 1');
  assert.match(hash, /^scrypt\$15\$8\$3\$/);
  assert.notEqual(hash, await hashPassword('a long pass phrase 1'), 'a new salt each time');
  assert.equal(await verifyPassword('a long pass phrase 1', hash), true);
  assert.equal(await verifyPassword('a long pass phrase 2', hash), false);
  assert.equal(needsRehash(hash), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
  assert.equal(await verifyPassword(undefined, hash), false);
});

test('bcrypt hashes from before still verify and are marked for replacement', async () => {
  const old = await bcrypt.hash('an older pass phrase', 4);
  assert.equal(await verifyPassword('an older pass phrase', old), true);
  assert.equal(await verifyPassword('wrong pass phrase!!', old), false);
  assert.equal(needsRehash(old), true);
});

test('hashing does not block the event loop', async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  await Promise.all([hashPassword('pass phrase number 1'), hashPassword('pass phrase number 2')]);
  clearInterval(timer);
  assert.ok(ticks >= 5, `the timer ran ${ticks} times while hashing`);
});
