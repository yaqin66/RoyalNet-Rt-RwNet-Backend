import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';

export interface AgentTokenPayload {
  readonly sub: string;
  readonly role: 'agent';
  readonly username: string;
  readonly exp: number;
}

function getAgentJwtSecret(): string {
  return (
    process.env['JWT_ACCESS_SECRET'] ||
    process.env['JWT_SECRET'] ||
    'royalnet-agent-portal-secret-key-2026'
  );
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

export function signAgentAccessToken(
  claims: { sub: string; role: 'agent'; username: string },
  expiresInSeconds = 60 * 60 * 24,
): { token: string; expiresInSeconds: number } {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadObj: AgentTokenPayload = {
    ...claims,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
  };
  const payload = base64UrlEncode(JSON.stringify(payloadObj));
  const data = `${header}.${payload}`;
  const sig = base64UrlEncode(
    createHmac('sha256', getAgentJwtSecret()).update(data).digest(),
  );
  return { token: `${data}.${sig}`, expiresInSeconds };
}

export function verifyAgentAccessToken(token: string): AgentTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Format token agen tidak valid');
  }

  const [header, payload, signature] = parts as [string, string, string];
  const expectedSig = base64UrlEncode(
    createHmac('sha256', getAgentJwtSecret()).update(`${header}.${payload}`).digest(),
  );

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Signature token agen tidak valid');
  }

  let parsed: AgentTokenPayload;
  try {
    parsed = JSON.parse(base64UrlDecode(payload)) as AgentTokenPayload;
  } catch {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Payload token agen rusak');
  }

  if (parsed.role !== 'agent' || !parsed.sub) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 403, 'Akses ditolak: bukan akun mitra agen');
  }

  if (typeof parsed.exp === 'number' && parsed.exp < Math.floor(Date.now() / 1000)) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi login agen telah berakhir');
  }

  return parsed;
}