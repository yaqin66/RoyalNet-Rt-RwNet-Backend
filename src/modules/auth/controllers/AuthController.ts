/**
 * AuthController — request/response layer. TIDAK ada SQL & aturan bisnis.
 * ---------------------------------------------------------------------------
 * Refresh token SELALU dikirim/dibaca lewat httpOnly cookie (bukan body),
 * sehingga tidak bisa diakses JavaScript (mitigasi XSS).
 */
import type { FastifyReply, FastifyRequest } from 'fastify';

import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import { getAuthUser } from '../../../core/http/authGuard.js';
import type { AuthConfig } from '../config/authConfig.js';
import type { AuthService, LoginResult } from '../services/AuthService.js';

export interface AuthControllerDeps {
  readonly service: AuthService;
  readonly config: AuthConfig;
}

interface LoginBody {
  readonly username?: unknown;
  readonly password?: unknown;
}

export class AuthController {
  constructor(private readonly deps: AuthControllerDeps) {}

  login = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as LoginBody;
    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (username.trim() === '' || password === '') {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'username dan password wajib diisi',
      );
    }

    const result = await this.deps.service.login({
      username,
      password,
      clientIp: request.ip,
      userAgent: headerString(request.headers['user-agent']),
      requestId: request.id,
    });

    this.setRefreshCookie(reply, result);
    reply.code(200).send(toBody(result));
  };

  refresh = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const token = readRefreshCookie(request, this.deps.config.cookieName);
    if (token === null) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
    }

    const result = await this.deps.service.refresh({
      refreshToken: token,
      clientIp: request.ip,
      userAgent: headerString(request.headers['user-agent']),
      requestId: request.id,
    });

    this.setRefreshCookie(reply, result);
    reply.code(200).send(toBody(result));
  };

  logout = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const token = readRefreshCookie(request, this.deps.config.cookieName);
    await this.deps.service.logout(token, request.id);

    reply.clearCookie(this.deps.config.cookieName, {
      path: this.deps.config.cookiePath,
    });
    reply.code(204).send();
  };

  me = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getAuthUser(request);
    const user = await this.deps.service.me(auth.publicId);
    reply.code(200).send({ user });
  };

  // --- cookie helpers -------------------------------------------------------

  private setRefreshCookie(reply: FastifyReply, result: LoginResult): void {
    const { config } = this.deps;
    reply.setCookie(config.cookieName, result.refreshToken, {
      httpOnly: true, // tidak dapat dibaca JavaScript
      secure: config.cookieSecure, // wajib true di produksi (HTTPS)
      sameSite: config.cookieSameSite, // 'Strict' -> mitigasi CSRF
      path: config.cookiePath, // hanya dikirim ke /auth/*
      expires: result.refreshTokenExpiresAt,
    });
  }
}

// --- helpers ---------------------------------------------------------------

function toBody(result: LoginResult): Record<string, unknown> {
  // refreshToken SENGAJA tidak ada di body (hanya di cookie httpOnly).
  return {
    accessToken: result.accessToken,
    accessTokenExpiresIn: result.accessTokenExpiresIn,
    user: result.user,
  };
}

function readRefreshCookie(request: FastifyRequest, name: string): string | null {
  const cookies = request.cookies as Record<string, string | undefined> | undefined;
  const value = cookies?.[name];
  return typeof value === 'string' && value !== '' ? value : null;
}

function headerString(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0] ?? null;
  return null;
}
