import crypto from 'node:crypto';

const ENCRYPTED_PREFIX = 'enc:v1:';

function deriveAes256Key(rawSecret: string): Buffer {
  const trimmed = rawSecret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  // Try standard 32-byte base64 key
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed) || /^[A-Za-z0-9+/]{44}$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.byteLength === 32) {
      return decoded;
    }
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function isTokenEncryptionConfigured(): boolean {
  const key = process.env.TOKEN_ENCRYPTION_KEY?.trim() ?? '';
  return key.length >= 16 && key !== 'MY_TOKEN_ENCRYPTION_KEY';
}

export function isTokenEncrypted(value: string): boolean {
  return value.startsWith(ENCRYPTED_PREFIX);
}

export function encryptToken(plaintext: string): string {
  if (!plaintext) return '';
  if (!isTokenEncryptionConfigured()) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY is not configured (minimum 16 characters or 64-char hex). Add TOKEN_ENCRYPTION_KEY to Settings > Secrets before storing OAuth credentials.'
    );
  }
  const key = deriveAes256Key(process.env.TOKEN_ENCRYPTION_KEY!);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptToken(storedValue: string): {
  plaintext: string;
  wasLegacyPlaintext: boolean;
  usedPreviousKey: boolean;
} {
  if (!storedValue) {
    return { plaintext: '', wasLegacyPlaintext: false, usedPreviousKey: false };
  }
  if (!isTokenEncrypted(storedValue)) {
    return { plaintext: storedValue, wasLegacyPlaintext: true, usedPreviousKey: false };
  }

  const parts = storedValue.slice(ENCRYPTED_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Stored OAuth token payload is malformed. Please reconnect your YouTube channel.');
  }

  const [ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  const tryDecryptWith = (secret: string): string => {
    const key = deriveAes256Key(secret);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  };

  if (isTokenEncryptionConfigured()) {
    try {
      return {
        plaintext: tryDecryptWith(process.env.TOKEN_ENCRYPTION_KEY!),
        wasLegacyPlaintext: false,
        usedPreviousKey: false,
      };
    } catch {
      // Fall through to previous key rotation check
    }
  }

  const prevKey = process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS?.trim();
  if (prevKey && prevKey.length >= 16) {
    try {
      return {
        plaintext: tryDecryptWith(prevKey),
        wasLegacyPlaintext: false,
        usedPreviousKey: true,
      };
    } catch {
      // Both keys failed
    }
  }

  throw new Error(
    'Unable to decrypt stored YouTube OAuth tokens with the configured TOKEN_ENCRYPTION_KEY. Reconnect your YouTube channel or restore the previous encryption key.'
  );
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const expected = Buffer.from(hexHash, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.byteLength);
  if (actual.byteLength !== expected.byteLength) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const aBuf = crypto.createHash('sha256').update(a, 'utf8').digest();
  const bBuf = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
