import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const saltSize = 24;
const keySize = 64;

export async function hashOwnerPassword(password) {
  const salt = randomBytes(saltSize);
  const key = await scrypt(password, salt, keySize);
  return [salt.toString('hex'), key.toString('hex')].join(':');
}

export async function checkOwnerPassword(password, stored) {
  if (typeof password !== 'string' || password.length > 512) return false;
  const [salt, expected] = stored?.split(':') ?? [];
  const key = await scrypt(password, salt ? Buffer.from(salt, 'hex') : Buffer.alloc(saltSize), keySize);
  const digest = Buffer.from(expected ?? '', 'hex');
  return digest.length === keySize && timingSafeEqual(key, digest);
}
