import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

const SALT_BYTES = 16;
const KEY_LENGTH = 64;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export class PasswordValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasswordValidationError';
  }
}

export function validatePasswordStrength(rawPassword: string): void {
  if (typeof rawPassword !== 'string' || rawPassword.length < MIN_PASSWORD_LENGTH) {
    throw new PasswordValidationError(`密码长度至少需要 ${MIN_PASSWORD_LENGTH} 位`);
  }
  if (rawPassword.length > MAX_PASSWORD_LENGTH) {
    throw new PasswordValidationError(`密码长度不能超过 ${MAX_PASSWORD_LENGTH} 位`);
  }
}

export async function hashPassword(rawPassword: string): Promise<string> {
  validatePasswordStrength(rawPassword);
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const derivedKey = (await scrypt(rawPassword, salt, KEY_LENGTH)) as Buffer;
  return `scrypt$${salt}$${derivedKey.toString('hex')}`;
}

export async function verifyPassword(rawPassword: string, storedHash: string): Promise<boolean> {
  if (
    typeof rawPassword !== 'string' ||
    rawPassword.length === 0 ||
    rawPassword.length > MAX_PASSWORD_LENGTH ||
    typeof storedHash !== 'string'
  ) {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }

  const [, salt, keyHex] = parts;
  if (!salt || !keyHex || keyHex.length !== KEY_LENGTH * 2) {
    return false;
  }

  const expectedBuffer = Buffer.from(keyHex, 'hex');
  if (expectedBuffer.length !== KEY_LENGTH) {
    return false;
  }

  const derivedBuffer = (await scrypt(rawPassword, salt, KEY_LENGTH)) as Buffer;
  return timingSafeEqual(derivedBuffer, expectedBuffer);
}
