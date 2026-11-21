/**
 * AuthService — aturan bisnis autentikasi.
 * ---------------------------------------------------------------------------
 * INVARIAN:
 *  1. Pesan gagal login SELALU sama (anti user-enumeration) + verifikasi dummy
 *     agar waktu respons tidak membocorkan keberadaan user.
 *  2. Refresh token dipakai SEKALI (rotasi). Reuse => cabut SEMUA sesi user.
 *  3. Token mentah tidak pernah disimpan; DB hanya SHA-256.
 *  4. Audit login ditulis di transaksi yang sama dengan mutasi user.
 */
import { randomBytes, randomUUID } from 'node:crypto';

import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { Logger } from '../../../core/logger.js';
import type { AuthConfig } from '../config/authConfig.js';
import {
  AuthDao,
  hashRefreshToken,
  type UserAuthRow,
  type UserSessionRow,
} from '../dao/AuthDao.js';
import { signJwt } from './jwtService.js';
import { verifyPassword } from './passwordService.js';

export interface LoginInput {
  readonly username: string;
  readonly password: string;
  readonly clientIp: string | null;
  readonly userAgent: string | null;
  readonly requestId: string | null;
}

export interface RefreshInput {
  readonly refreshToken: string;
  readonly clientIp: string | null;
  readonly userAgent: string | null;
  readonly requestId: string | null;
}

export interface AuthUserDto {
  readonly publicId: string;
  readonly username: string;
  readonly fullName: string;
  readonly role: string;
  readonly roleCode: string | null;
  readonly permissions: readonly string[];
}

export interface LoginResult {
  readonly accessToken: string;
  readonly accessTokenExpiresIn: number;
  readonly refreshToken: string;
  readonly refreshTokenExpiresAt: Date;
  readonly user: AuthUserDto;
}

export interface AuthServiceDeps {
  readonly pool: Connectable<ReleasableClient>;
  readonly config: AuthConfig;
  readonly logger: Logger;
  /** Waktu sekarang (di-fake saat test). */
  readonly now?: () => Date;
}

export class AuthService {
  constructor(private readonly deps: AuthServiceDeps) {}

  async login(input: LoginInput): Promise<LoginResult> {
    const username = input.username.trim();
    const now = this.now();

    return withTransaction(this.deps.pool, async (client) => {
      const dao = new AuthDao(client);
      const user = await dao.findUserByUsername(username);

      // (1) Anti user-enumeration: jalankan verifikasi dummy bila user tidak ada.
      if (user === null) {
        await verifyPassword(input.password, DUMMY_HASH);
        throw invalidCredentials();
      }

      if (user.locked_until !== null && user.locked_until > now) {
        await this.audit(dao, user.id, 'auth.login_blocked', input, { reason: 'locked' });
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          423,
          'Akun terkunci sementara karena percobaan login berulang',
        );
      }

      const passwordOk = await verifyPassword(input.password, user.password_hash);

      if (!passwordOk) {
        const failures = await dao.recordLoginFailure(
          user.id,
          this.deps.config.maxFailedLogins,
          this.deps.config.lockMinutes,
        );
        await this.audit(dao, user.id, 'auth.login_failed', input, { failedCount: failures });
        throw invalidCredentials();
      }

      if (!user.is_active) {
        await this.audit(dao, user.id, 'auth.login_inactive', input, {});
        throw new AppError(ERROR_CODES.FORBIDDEN, 403, 'Akun tidak aktif');
      }

      await dao.recordLoginSuccess(user.id);
      const result = await this.createSession(dao, user, input);
      await this.audit(dao, user.id, 'auth.login_succeeded', input, {
        role: user.user_role,
      });

      this.deps.logger.info({
        msg: 'auth_login_success',
        request_id: input.requestId,
        user_public_id: user.public_id,
        role: user.user_role,
      });

      return result;
    });
  }

  /**
   * Rotasi refresh token. Token yang sudah dicabut/diganti lalu dipakai lagi
   * dianggap dicuri -> semua sesi user dicabut.
   */
  async refresh(input: RefreshInput): Promise<LoginResult> {
    const incomingHash = hashRefreshToken(input.refreshToken);
    const now = this.now();

    return withTransaction(this.deps.pool, async (client) => {
      const dao = new AuthDao(client);
      const row = await dao.findRefreshToken(incomingHash);

      if (row === null) throw unauthorized();

      if (row.revoked_at !== null || row.replaced_by_hash !== null) {
        // PENTING: pencabutan massal harus COMMIT walaupun request ditolak.
        // Karena itu dijalankan di transaksi TERPISAH — melempar error di
        // transaksi yang sama akan me-rollback pencabutan tersebut.
        const revoked = await withTransaction(this.deps.pool, async (c2) => {
          const dao2 = new AuthDao(c2);
          return dao2.revokeAllForUser(row.user_id);
        });

        this.deps.logger.warn({
          msg: 'auth_refresh_reuse_detected',
          request_id: input.requestId,
          user_id: row.user_id.toString(),
          revoked_sessions: revoked,
        });
        throw unauthorized();
      }

      if (row.expires_at <= now) {
        // Sama: cabut token kedaluwarsa di transaksi terpisah lalu tolak.
        await withTransaction(this.deps.pool, async (c2) => {
          const dao2 = new AuthDao(c2);
          await dao2.revokeRefreshToken(incomingHash);
        });
        throw unauthorized();
      }

      const user = await dao.findUserById(row.user_id);
      if (user === null) throw unauthorized();

      const newToken = generateRefreshToken();
      const newHash = hashRefreshToken(newToken);

      // Rotasi atomik: hanya berhasil bila token lama belum dicabut.
      const rotated = await dao.rotateRefreshToken(incomingHash, newHash);
      if (!rotated) throw unauthorized();

      const expiresAt = new Date(now.getTime() + this.deps.config.refreshTokenTtlSeconds * 1000);
      await dao.insertRefreshToken({
        userId: user.id,
        tokenHash: newHash,
        expiresAt,
        deviceLabel: userAgentLabel(input.userAgent),
        clientIp: input.clientIp,
        userAgent: input.userAgent,
      });

      this.deps.logger.info({
        msg: 'auth_refresh_rotated',
        request_id: input.requestId,
        user_public_id: user.public_id,
      });

      return this.buildResult(toUserDto(user), newToken, expiresAt);
    });
  }

  /** Logout idempoten: cabut token bila ada. */
  async logout(refreshToken: string | null, requestId: string | null): Promise<void> {
    if (refreshToken === null || refreshToken === '') return;
    const hash = hashRefreshToken(refreshToken);

    await withTransaction(this.deps.pool, async (client) => {
      const dao = new AuthDao(client);
      await dao.revokeRefreshToken(hash);
    });

    this.deps.logger.info({ msg: 'auth_logout', request_id: requestId });
  }

  /** Profil user aktif berdasarkan public_id (sub pada access token). */
  async me(publicId: string): Promise<AuthUserDto> {
    const user = await withTransaction(this.deps.pool, async (client) => {
      const dao = new AuthDao(client);
      return dao.findUserByPublicId(publicId);
    });

    if (user === null) throw unauthorized();
    return toUserDto(user);
  }

  // --- internal -------------------------------------------------------------

  private async createSession(
    dao: AuthDao,
    user: UserAuthRow,
    input: LoginInput,
  ): Promise<LoginResult> {
    const now = this.now();
    const refreshToken = generateRefreshToken();
    const expiresAt = new Date(now.getTime() + this.deps.config.refreshTokenTtlSeconds * 1000);

    await dao.insertRefreshToken({
      userId: user.id,
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt,
      deviceLabel: userAgentLabel(input.userAgent),
      clientIp: input.clientIp,
      userAgent: input.userAgent,
    });

    const dto: AuthUserDto = {
      publicId: user.public_id,
      username: user.username,
      fullName: user.full_name,
      role: user.user_role,
      roleCode: user.staff_role_code,
      permissions: extractPermissions(user.permissions_json),
    };

    return this.buildResult(dto, refreshToken, expiresAt);
  }

  private buildResult(user: AuthUserDto, refreshToken: string, expiresAt: Date): LoginResult {
    const accessToken = signJwt(
      { sub: user.publicId, role: user.role, perms: user.permissions, jti: randomUUID() },
      this.deps.config.jwtSecret,
      this.deps.config.accessTokenTtlSeconds,
      Math.floor(this.now().getTime() / 1000),
    );

    return {
      accessToken,
      accessTokenExpiresIn: this.deps.config.accessTokenTtlSeconds,
      refreshToken,
      refreshTokenExpiresAt: expiresAt,
      user,
    };
  }

  private async audit(
    dao: AuthDao,
    userId: bigint,
    action: string,
    input: LoginInput,
    after: Record<string, unknown>,
  ): Promise<void> {
    await dao.insertAudit({
      actorUserId: userId,
      actorKind: 'staff',
      action,
      entity: 'user',
      entityId: userId,
      requestId: input.requestId,
      clientIp: input.clientIp,
      afterJson: after,
    });
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}

// --- helpers ---------------------------------------------------------------

/**
 * Hash dummy (salt nol, hash nol) agar waktu respons login seragam ketika
 * username tidak ditemukan. Tidak pernah cocok dengan password apa pun.
 */
const DUMMY_HASH = `$scrypt$16384$8$1$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(
  64,
).toString('base64')}`;

/** 32 byte acak -> base64url (43 karakter). */
function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

function toUserDto(row: UserSessionRow | UserAuthRow): AuthUserDto {
  return {
    publicId: row.public_id,
    username: row.username,
    fullName: row.full_name,
    role: row.user_role,
    roleCode: row.staff_role_code,
    permissions: extractPermissions(row.permissions_json),
  };
}

/** Permission dari roles.permissions_json (array string). */
export function extractPermissions(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string');
}

function userAgentLabel(userAgent: string | null): string | null {
  if (userAgent === null) return null;
  return userAgent.slice(0, 160);
}

/** Pesan SERAGAM untuk semua kegagalan kredensial (anti user-enumeration). */
function invalidCredentials(): AppError {
  return new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Username atau password salah');
}

function unauthorized(): AppError {
  return new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Sesi tidak valid');
}
