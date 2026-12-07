import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../config/env';
import type { AdminRole } from '@prisma/client';

export interface AdminJwtPayload {
  sub: string;
  email: string;
  name: string;
  role: AdminRole;
  type: 'admin';
}

export interface ClientJwtPayload {
  sub: string; // customer id
  pppoeUsername: string;
  type: 'client';
}

export type JwtPayload = AdminJwtPayload | ClientJwtPayload;

export function signAdminToken(payload: Omit<AdminJwtPayload, 'type'>): string {
  return jwt.sign({ ...payload, type: 'admin' }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
  } as SignOptions);
}

export function signClientToken(payload: Omit<ClientJwtPayload, 'type'>): string {
  return jwt.sign({ ...payload, type: 'client' }, env.JWT_SECRET, {
    expiresIn: env.CLIENT_JWT_EXPIRES_IN,
  } as SignOptions);
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, env.JWT_SECRET) as JwtPayload;
}
