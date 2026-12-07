import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { comparePassword } from '../utils/password';
import { signAdminToken, signClientToken } from '../utils/jwt';
import { Unauthorized } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import type { LoginInput, ClientLoginInput } from '../validators';

/** POST /api/auth/login  — admin dashboard login */
export const adminLogin = asyncHandler(async (req: Request, res: Response) => {
  const { email, password } = req.body as LoginInput;

  const user = await prisma.adminUser.findUnique({ where: { email } });
  if (!user || !user.isActive) {
    throw Unauthorized('Email atau password salah');
  }

  const ok = await comparePassword(password, user.password);
  if (!ok) throw Unauthorized('Email atau password salah');

  const token = signAdminToken({
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  });

  await logActivity({ actor: user.email, action: 'LOGIN', entity: 'AdminUser', entityId: user.id });

  res.json({
    success: true,
    data: {
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    },
  });
});

/** GET /api/auth/me — current admin profile */
export const me = asyncHandler(async (req: Request, res: Response) => {
  const user = await prisma.adminUser.findUnique({
    where: { id: req.admin!.sub },
    select: { id: true, name: true, email: true, role: true, isActive: true, createdAt: true },
  });
  res.json({ success: true, data: user });
});

// NOTE: admin user management (list/create) lives in admin.controller.ts and is
// served from /api/admins so the "Manajemen Admin" menu has its own endpoint.

/**
 * POST /api/portal/login — client portal login.
 * Username = pppoeUsername, Password = phoneNumber.
 */
export const clientLogin = asyncHandler(async (req: Request, res: Response) => {
  const { pppoeUsername, phoneNumber } = req.body as ClientLoginInput;

  const customer = await prisma.customer.findUnique({
    where: { pppoeUsername },
    include: { package: { select: { name: true, price: true } } },
  });

  if (!customer) throw Unauthorized('Username atau nomor telepon salah');

  const normalize = (v: string) => v.replace(/\D/g, '');
  if (normalize(customer.phoneNumber) !== normalize(phoneNumber)) {
    throw Unauthorized('Username atau nomor telepon salah');
  }

  const token = signClientToken({ sub: customer.id, pppoeUsername: customer.pppoeUsername });

  res.json({
    success: true,
    data: {
      token,
      customer: {
        id: customer.id,
        name: customer.name,
        pppoeUsername: customer.pppoeUsername,
        status: customer.status,
        packageName: customer.package.name,
      },
    },
  });
});

/** GET /api/portal/me — current client profile */
export const clientMe = asyncHandler(async (req: Request, res: Response) => {
  const customer = await prisma.customer.findUnique({
    where: { id: req.customer!.id },
    include: { package: { select: { id: true, name: true, price: true, speedLimit: true } } },
  });

  res.json({
    success: true,
    data: customer
      ? {
          id: customer.id,
          name: customer.name,
          phoneNumber: customer.phoneNumber,
          address: customer.address,
          odpName: customer.odpName,
          odpPort: customer.odpPort,
          opticalPower: customer.opticalPower,
          pppoeUsername: customer.pppoeUsername,
          status: customer.status,
          dueDate: customer.dueDate,
          package: customer.package,
        }
      : null,
  });
});
