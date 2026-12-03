import bcrypt from 'bcryptjs';

export const MIN_PASSWORD_LENGTH = 12;

export function isAcceptablePassword(password) {
  return typeof password === 'string' && password.length >= MIN_PASSWORD_LENGTH;
}

export function hashPassword(password) {
  return bcrypt.hash(password, 12);
}

export function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}
