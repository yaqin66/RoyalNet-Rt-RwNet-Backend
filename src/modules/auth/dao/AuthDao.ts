/**
 * AuthDao — SATU-SATUNYA tempat SQL auth ditulis.
 * ---------------------------------------------------------------------------
 * Raw SQL parameterized, kolom eksplisit, hasil snake_case.
 */
import { createHash } from 'node:crypto';

import type { TxClient } from '../../../core/database/transaction.js';

export interface UserAuthRow {
  readonly id: bigint;
  readonly public_id: string;
  readonly username: string;
  readonly password_hash: string;
  readonly full_name: string;
  readonly user_role: string;
  readonly staff_role_code: string | null;
  readonly is_active: boolean;
  readonly failed_login_count: number;
  readonly locked_until: Date | null;
  readonly permissions_json: unknown;
}

export interface RefreshTokenRow {
  readonly id: bigint;
  readonly user_id: bigint;
  readonly expires_at: Date;
  readonly revoked_at: Date | null;
  readonly replaced_by_hash: string | null;
}

export interface UserSessionRow {
  readonly id: bigint;
  readonly public_id: string;
  readonly username: string;
  readonly full_name: string;
  readonly user_role: string;
  readonly staff_role_code: string | null;
  readonly permissions_json: unknown;
}

/** SHA-256 hex; refresh token mentah tidak pernah masuk DB. */
export function hashRefreshToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

const USER_AUTH_SELECT = `
  SELECT u.id,
         u.public_id::text AS public_id,
         u.username,
         u.password_hash,
         u.full_name,
         u.user_role,
         u.staff_role_code,
         u.is_active,
         u.failed_login_count,
         u.locked_until,
         r.permissions_json
    FROM users u
    LEFT JOIN roles r ON r.kode = u.staff_role_code
`;

/** Kolom sesi (tanpa password_hash) — dipakai /auth/me & rotasi token. */
const SESSION_SELECT = `
  SELECT u.id,
         u.public_id::text AS public_id,
         u.username,
         u.full_name,
         u.user_role,
         u.staff_role_code,
         r.permissions_json
    FROM users u
    LEFT JOIN roles r ON r.kode = u.staff_role_code
`;

export class AuthDao {
  constructor(private readonly db: TxClient) {}

  async findUserByUsername(username: string): Promise<UserAuthRow | null> {
    const { rows } = await this.db.query<UserAuthRow>(
      `${USER_AUTH_SELECT}
        WHERE lower(u.username) = lower($1)
          AND u.deleted_at IS NULL
        LIMIT 1`,
      [username],
    );
    return rows[0] ?? null;
  }

  async findUserByPublicId(publicId: string): Promise<UserSessionRow | null> {
    const { rows } = await this.db.query<UserSessionRow>(
      `${SESSION_SELECT}
        WHERE u.public_id = $1
          AND u.deleted_at IS NULL
          AND u.is_active
        LIMIT 1`,
      [publicId],
    );
    return rows[0] ?? null;
  }

  /** Dipakai saat rotasi refresh token (kita hanya punya user_id, bukan UUID). */
  async findUserById(userId: bigint): Promise<UserSessionRow | null> {
    const { rows } = await this.db.query<UserSessionRow>(
      `${SESSION_SELECT}
        WHERE u.id = $1
          AND u.deleted_at IS NULL
          AND u.is_active
        LIMIT 1`,
      [userId],
    );
    return rows[0] ?? null;
  }

  /** Login sukses: reset counter, perbarui last_login_at. */
  async recordLoginSuccess(userId: bigint): Promise<void> {
    await this.db.query(
      `UPDATE users
          SET failed_login_count = 0,
              locked_until       = NULL,
              last_login_at      = now(),
              record_version     = record_version + 1
        WHERE id = $1`,
      [userId],
    );
  }

  /** Login gagal: tambah counter dan kunci bila melewati batas. */
  async recordLoginFailure(
    userId: bigint,
    maxFailed: number,
    lockMinutes: number,
  ): Promise<number> {
    const { rows } = await this.db.query<{ failed_login_count: number }>(
      `UPDATE users
          SET failed_login_count = failed_login_count + 1,
              locked_until       = CASE
                                     WHEN failed_login_count + 1 >= $2
                                     THEN now() + make_interval(mins => $3::int)
                                     ELSE locked_until
                                   END,
              record_version     = record_version + 1
        WHERE id = $1
        RETURNING failed_login_count`,
      [userId, maxFailed, lockMinutes],
    );
    return rows[0]?.failed_login_count ?? 0;
  }

  async insertRefreshToken(input: {
    userId: bigint;
    tokenHash: string;
    expiresAt: Date;
    deviceLabel: string | null;
    clientIp: string | null;
    userAgent: string | null;
  }): Promise<bigint> {
    const { rows } = await this.db.query<{ id: bigint }>(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, device_label, client_ip, user_agent)
       VALUES ($1, $2, $3, $4, $5::inet, $6)
       RETURNING id`,
      [
        input.userId,
        input.tokenHash,
        input.expiresAt,
        input.deviceLabel,
        input.clientIp,
        input.userAgent,
      ],
    );
    return rows[0]!.id;
  }

  async findRefreshToken(tokenHash: string): Promise<RefreshTokenRow | null> {
    const { rows } = await this.db.query<RefreshTokenRow>(
      `SELECT id, user_id, expires_at, revoked_at, replaced_by_hash
         FROM refresh_tokens
        WHERE token_hash = $1
        LIMIT 1`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  /** Rotasi: cabut token lama + tautkan ke hash pengganti. */
  async rotateRefreshToken(oldHash: string, newHash: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE refresh_tokens
          SET revoked_at       = now(),
              replaced_by_hash = $2
        WHERE token_hash = $1
          AND revoked_at IS NULL`,
      [oldHash, newHash],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Cabut satu token (logout). */
  async revokeRefreshToken(tokenHash: string): Promise<void> {
    await this.db.query(
      `UPDATE refresh_tokens
          SET revoked_at = now()
        WHERE token_hash = $1
          AND revoked_at IS NULL`,
      [tokenHash],
    );
  }

  /** Cabut semua token user — dipakai saat deteksi token reuse. */
  async revokeAllForUser(userId: bigint): Promise<number> {
    const { rowCount } = await this.db.query(
      `UPDATE refresh_tokens
          SET revoked_at = now()
        WHERE user_id = $1
          AND revoked_at IS NULL`,
      [userId],
    );
    return rowCount ?? 0;
  }

  /** Audit append-only. */
  async insertAudit(input: {
    actorUserId: bigint | null;
    actorKind: string;
    action: string;
    entity: string;
    entityId: bigint | null;
    requestId: string | null;
    clientIp: string | null;
    afterJson: Record<string, unknown> | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO audit_logs
         (actor_user_id, actor_kind, action, entity, entity_id, request_id, client_ip, after_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::inet, $8::jsonb)`,
      [
        input.actorUserId,
        input.actorKind,
        input.action,
        input.entity,
        input.entityId,
        input.requestId,
        input.clientIp,
        input.afterJson === null ? null : JSON.stringify(input.afterJson),
      ],
    );
  }
}
