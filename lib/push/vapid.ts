/**
 * VAPID configuration parsing (server and build-time safe).
 *
 * The private key is read only from a non-public environment variable and is
 * never returned to browser code. Error messages name the missing/invalid field
 * but never echo key material.
 */

export const VAPID_PUBLIC_KEY_ENV = 'NEXT_PUBLIC_VAPID_PUBLIC_KEY' as const;
export const VAPID_PRIVATE_KEY_ENV = 'VAPID_PRIVATE_KEY' as const;
export const VAPID_SUBJECT_ENV = 'VAPID_SUBJECT' as const;

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export type VapidEnvironment = Readonly<Record<string, string | undefined>>;

export class VapidConfigurationError extends Error {
  public readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'VapidConfigurationError';
    this.field = field;
  }
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

function decodeKey(value: string): Buffer | null {
  if (value.length === 0 || !BASE64URL_PATTERN.test(value)) return null;
  try {
    return Buffer.from(value, 'base64url');
  } catch {
    return null;
  }
}

export function isValidVapidPublicKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const decoded = decodeKey(value.trim());
  // Uncompressed P-256 public key: 0x04 followed by 64 coordinate bytes.
  return decoded !== null && decoded.length === 65 && decoded[0] === 0x04;
}

export function isValidVapidPrivateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const decoded = decodeKey(value.trim());
  return decoded !== null && decoded.length === 32;
}

export function isValidVapidSubject(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const subject = value.trim();
  if (/^https:\/\/[^\s]+$/i.test(subject)) return true;
  return /^mailto:[^\s@]+@[^\s@]+$/i.test(subject);
}

export interface VapidInput {
  publicKey: unknown;
  privateKey: unknown;
  subject: unknown;
}

export function parseVapidConfig(input: VapidInput): VapidConfig {
  const publicKey = typeof input.publicKey === 'string' ? input.publicKey.trim() : '';
  if (!isValidVapidPublicKey(publicKey)) {
    throw new VapidConfigurationError(
      VAPID_PUBLIC_KEY_ENV,
      `${VAPID_PUBLIC_KEY_ENV} must be an uncompressed P-256 public key`
    );
  }

  const privateKey = typeof input.privateKey === 'string' ? input.privateKey.trim() : '';
  if (!isValidVapidPrivateKey(privateKey)) {
    throw new VapidConfigurationError(
      VAPID_PRIVATE_KEY_ENV,
      `${VAPID_PRIVATE_KEY_ENV} must be a 32-byte P-256 private key`
    );
  }

  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  if (!isValidVapidSubject(subject)) {
    throw new VapidConfigurationError(
      VAPID_SUBJECT_ENV,
      `${VAPID_SUBJECT_ENV} must be a mailto: address or an https: URL`
    );
  }

  return { publicKey, privateKey, subject };
}

/** Reads VAPID configuration from the process environment. */
export function getVapidConfig(env: VapidEnvironment = process.env): VapidConfig {
  const publicKey =
    env[VAPID_PUBLIC_KEY_ENV] ?? env.VAPID_PUBLIC_KEY ?? undefined;
  return parseVapidConfig({
    publicKey,
    privateKey: env[VAPID_PRIVATE_KEY_ENV],
    subject: env[VAPID_SUBJECT_ENV],
  });
}

/** Returns the public key or null without exposing a partial configuration. */
export function getVapidPublicKey(
  env: VapidEnvironment = process.env
): string | null {
  const value = env[VAPID_PUBLIC_KEY_ENV] ?? env.VAPID_PUBLIC_KEY;
  return isValidVapidPublicKey(value) ? value.trim() : null;
}

export function hasVapidConfig(env: VapidEnvironment = process.env): boolean {
  try {
    getVapidConfig(env);
    return true;
  } catch {
    return false;
  }
}
