import crypto from 'node:crypto';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppConfig } from '../config.js';
import { shouldUseSecureCookie } from '../middleware/auth.js';

const SHARE_COOKIE_TTL_SECONDS = 24 * 60 * 60;
const SHARE_UNLOCK_CONTEXT = 'airnote:share-unlock:v1';
const SHARE_ACCESS_CONTEXT = 'airnote:share-access:v1';

export function getShareUnlockCookieName(tokenHash: string): string {
  return `airnote_share_${tokenHash.slice(0, 16)}`;
}

export function getShareAccessCookieName(shareId: string): string {
  return `airnote_sctx_${shareId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16)}`;
}

function signSharePayload(context: string, payload: string, masterKey: Buffer): string {
  return crypto
    .createHmac('sha256', masterKey)
    .update(`${context}:${payload}`, 'utf8')
    .digest('base64url');
}

function verifySignedToken(
  rawCookie: string | undefined,
  context: string,
  expectedSubject: string,
  expectedUpdatedAt: number,
  masterKey: Buffer,
  now = Date.now(),
): boolean {
  if (!rawCookie) return false;
  const parts = rawCookie.split('.');
  if (parts.length !== 3) return false;

  const updatedAt = Number(parts[0]);
  const expiresAt = Number(parts[1]);
  const providedSig = parts[2];
  if (!Number.isSafeInteger(updatedAt) || !Number.isSafeInteger(expiresAt) || !providedSig) {
    return false;
  }
  if (updatedAt !== expectedUpdatedAt || expiresAt <= now) {
    return false;
  }

  const payload = `${expectedSubject}:${updatedAt}:${expiresAt}`;
  const expectedSig = signSharePayload(context, payload, masterKey);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function setScopedShareCookie(
  c: Context,
  cookieName: string,
  context: string,
  subject: string,
  updatedAt: number,
  shareExpiresAt: number | null,
  config: AppConfig,
): void {
  const now = Date.now();
  const maxAgeMs =
    shareExpiresAt !== null
      ? Math.min(SHARE_COOKIE_TTL_SECONDS * 1000, Math.max(1000, shareExpiresAt - now))
      : SHARE_COOKIE_TTL_SECONDS * 1000;
  const cookieExpiresAt = now + maxAgeMs;
  const payload = `${subject}:${updatedAt}:${cookieExpiresAt}`;
  const sig = signSharePayload(context, payload, config.masterKey);
  const token = `${updatedAt}.${cookieExpiresAt}.${sig}`;

  setCookie(c, cookieName, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: shouldUseSecureCookie(c, config),
    path: '/api/shares',
    maxAge: Math.max(1, Math.floor(maxAgeMs / 1000)),
  });
}

export function hasValidShareUnlockCookie(
  c: Context,
  input: {
    tokenHash: string;
    updatedAt: number;
    masterKey: Buffer;
    now?: number;
  },
): boolean {
  const raw = getCookie(c, getShareUnlockCookieName(input.tokenHash));
  return verifySignedToken(
    raw,
    SHARE_UNLOCK_CONTEXT,
    input.tokenHash,
    input.updatedAt,
    input.masterKey,
    input.now,
  );
}

export function setShareUnlockCookie(
  c: Context,
  input: {
    tokenHash: string;
    updatedAt: number;
    shareExpiresAt: number | null;
    config: AppConfig;
  },
): void {
  setScopedShareCookie(
    c,
    getShareUnlockCookieName(input.tokenHash),
    SHARE_UNLOCK_CONTEXT,
    input.tokenHash,
    input.updatedAt,
    input.shareExpiresAt,
    input.config,
  );
}

export function hasValidShareAccessCookie(
  c: Context,
  input: {
    shareId: string;
    tokenHash: string;
    updatedAt: number;
    masterKey: Buffer;
    now?: number;
  },
): boolean {
  const raw = getCookie(c, getShareAccessCookieName(input.shareId));
  return verifySignedToken(
    raw,
    SHARE_ACCESS_CONTEXT,
    `${input.shareId}:${input.tokenHash}`,
    input.updatedAt,
    input.masterKey,
    input.now,
  );
}

export function setShareAccessCookie(
  c: Context,
  input: {
    shareId: string;
    tokenHash: string;
    updatedAt: number;
    shareExpiresAt: number | null;
    config: AppConfig;
  },
): void {
  setScopedShareCookie(
    c,
    getShareAccessCookieName(input.shareId),
    SHARE_ACCESS_CONTEXT,
    `${input.shareId}:${input.tokenHash}`,
    input.updatedAt,
    input.shareExpiresAt,
    input.config,
  );
}
