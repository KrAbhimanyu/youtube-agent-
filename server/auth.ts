import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { hashPassword, hashSessionToken, timingSafeStringEqual, verifyPassword } from './crypto.ts';
import { db, withTransaction } from './db.ts';

export const SESSION_COOKIE_NAME = 'yt_agent_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthedRequest extends Request {
  authVia?: 'bearer' | 'cookie';
}

export class AuthConflictError extends Error {
  public readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'AuthConflictError';
  }
}

export function hasEnvAdminPassword(): boolean {
  const pw = process.env.APP_ADMIN_PASSWORD?.trim() ?? '';
  return pw.length >= 8 && pw !== 'MY_ADMIN_PASSWORD';
}

export function isAuthConfigured(): boolean {
  if (hasEnvAdminPassword()) return true;
  const row = db.prepare(`SELECT id FROM auth_credentials WHERE id = 'admin'`).get() as
    | { id: string }
    | undefined;
  return Boolean(row);
}

export function getAuthMode(): 'env' | 'database' | 'unconfigured' {
  if (hasEnvAdminPassword()) return 'env';
  const row = db.prepare(`SELECT id FROM auth_credentials WHERE id = 'admin'`).get() as
    | { id: string }
    | undefined;
  return row ? 'database' : 'unconfigured';
}

export function setupInitialAdminPassword(password: string): void {
  const trimmed = String(password ?? '').trim();
  if (trimmed.length < 8) {
    throw new Error('Password must be at least 8 characters long.');
  }
  if (trimmed.length > 128) {
    throw new Error('Password must be 128 characters or fewer.');
  }
  if (hasEnvAdminPassword()) {
    throw new AuthConflictError(
      'Admin authentication is already configured via APP_ADMIN_PASSWORD.'
    );
  }

  withTransaction((trx) => {
    const existing = trx
      .prepare(`SELECT id FROM auth_credentials WHERE id = 'admin'`)
      .get() as { id: string } | undefined;
    if (existing) {
      throw new AuthConflictError('Admin password is already configured.');
    }
    const now = new Date().toISOString();
    const passwordHash = hashPassword(trimmed);
    trx
      .prepare(
        `INSERT INTO auth_credentials (id, password_hash, created_at, updated_at) VALUES ('admin', ?, ?, ?)`
      )
      .run(passwordHash, now, now);
  });
}

export function verifyAdminPassword(password: string): boolean {
  const candidate = String(password ?? '').trim();
  if (!candidate) return false;
  if (hasEnvAdminPassword()) {
    return timingSafeStringEqual(candidate, process.env.APP_ADMIN_PASSWORD!.trim());
  }
  const row = db
    .prepare(`SELECT password_hash FROM auth_credentials WHERE id = 'admin'`)
    .get() as { password_hash: string } | undefined;
  if (!row) return false;
  return verifyPassword(candidate, row.password_hash);
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return xfProto === 'https';
}

function buildCookieHeader(value: string, req: Request, maxAgeSeconds: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function extractSessionToken(req: Request): { token: string; source: 'bearer' | 'cookie' } | null {
  const authHeader = String(req.headers.authorization ?? '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) {
      return { token: bearerToken, source: 'bearer' };
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }
  return null;
}

export function createSession(req: Request, res: Response): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;

  withTransaction((trx) => {
    trx.prepare(`DELETE FROM auth_sessions WHERE expires_at <= ?`).run(now);
    trx
      .prepare(`INSERT INTO auth_sessions (token_hash, expires_at, created_at) VALUES (?, ?, ?)`)
      .run(tokenHash, expiresAt, new Date(now).toISOString());
  });

  res.append('Set-Cookie', buildCookieHeader(token, req, Math.floor(SESSION_TTL_MS / 1000)));
  return { token, expiresAt };
}

export function invalidateSession(req: Request, res: Response): void {
  const extracted = extractSessionToken(req);
  if (extracted) {
    const tokenHash = hashSessionToken(extracted.token);
    db.prepare(`DELETE FROM auth_sessions WHERE token_hash = ?`).run(tokenHash);
  }
  res.append('Set-Cookie', buildCookieHeader('', req, 0));
}

export function authenticateRequest(req: Request): {
  authenticated: boolean;
  via: 'bearer' | 'cookie' | null;
} {
  // Check Bearer first, then fall back to cookie if Bearer is missing
  const authHeader = String(req.headers.authorization ?? '').trim();
  const now = Date.now();

  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      const row = db
        .prepare(`SELECT token_hash, expires_at FROM auth_sessions WHERE token_hash = ?`)
        .get(hashSessionToken(token)) as { token_hash: string; expires_at: number } | undefined;
      if (row && row.expires_at > now) {
        return { authenticated: true, via: 'bearer' };
      }
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    const row = db
      .prepare(`SELECT token_hash, expires_at FROM auth_sessions WHERE token_hash = ?`)
      .get(hashSessionToken(cookieToken)) as { token_hash: string; expires_at: number } | undefined;
    if (row && row.expires_at > now) {
      return { authenticated: true, via: 'cookie' };
    }
  }

  return { authenticated: false, via: null };
}

export function getExpectedRequestOrigin(req: Request, defaultPort = 3000): string {
  const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'http')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? `localhost:${defaultPort}`)
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const auth = authenticateRequest(req);
  if (!auth.authenticated || !auth.via) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  (req as AuthedRequest).authVia = auth.via;
  next();
}

export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  // Requests authenticated with explicit Authorization: Bearer token in JS memory are immune to ambient CSRF
  const authedVia = (req as AuthedRequest).authVia;
  if (authedVia === 'bearer') {
    next();
    return;
  }

  // Cookie-authenticated state changes must match same-origin Host/Origin
  const originHeader = String(req.headers.origin ?? '').trim();
  const refererHeader = String(req.headers.referer ?? '').trim();
  let callerOrigin = '';

  if (originHeader && originHeader !== 'null') {
    callerOrigin = originHeader;
  } else if (refererHeader) {
    try {
      callerOrigin = new URL(refererHeader).origin;
    } catch {
      callerOrigin = '';
    }
  }

  if (!callerOrigin) {
    res.status(403).json({ error: 'Cross-site request blocked: missing Origin header.' });
    return;
  }

  try {
    const callerHost = new URL(callerOrigin).host.toLowerCase();
    const expectedHost = new URL(getExpectedRequestOrigin(req)).host.toLowerCase();
    if (callerHost !== expectedHost) {
      res.status(403).json({ error: 'Cross-site request blocked: Origin mismatch.' });
      return;
    }
    next();
  } catch {
    res.status(403).json({ error: 'Cross-site request blocked: malformed Origin.' });
  }
}

interface RateBucket {
  timestamps: number[];
}

const rateBuckets = new Map<string, RateBucket>();

export function resetRateLimiters(): void {
  rateBuckets.clear();
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  keyPrefix: string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${clientIp}`;

    let bucket = rateBuckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      rateBuckets.set(key, bucket);
    }

    const cutoff = now - options.windowMs;
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

    if (bucket.timestamps.length >= options.max) {
      const oldest = bucket.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      res.set('X-RateLimit-Limit', String(options.max));
      res.set('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: `Too many requests. Please retry in ${retryAfterSec} seconds.`,
      });
      return;
    }

    bucket.timestamps.push(now);
    res.set('X-RateLimit-Limit', String(options.max));
    res.set('X-RateLimit-Remaining', String(Math.max(0, options.max - bucket.timestamps.length)));
    next();
  };
}
