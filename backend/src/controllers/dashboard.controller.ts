import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { currentPeriod } from '../utils/invoiceNumber';

/** GET /api/dashboard/stats — overview cards for the admin dashboard */
export const getStats = asyncHandler(async (_req: Request, res: Response) => {
  const { month, year } = currentPeriod();

  const [
    totalCustomers,
    activeCustomers,
    isolatedCustomers,
    inactiveCustomers,
    totalPackages,
    totalRouters,
    revenueAgg,
    unbilledCount,
    pendingCount,
    recentPayments,
    monthlyRevenue,
  ] = await Promise.all([
    prisma.customer.count(),
    prisma.customer.count({ where: { status: 'ACTIVE' } }),
    prisma.customer.count({ where: { status: 'ISOLATED' } }),
    prisma.customer.count({ where: { status: 'INACTIVE' } }),
    prisma.package.count({ where: { isActive: true } }),
    prisma.mikrotikRouter.count({ where: { isActive: true } }),
    prisma.transaction.aggregate({
      where: { paymentStatus: 'SUCCESS', periodMonth: month, periodYear: year },
      _sum: { amount: true },
      _count: true,
    }),
    prisma.transaction.count({
      where: { periodMonth: month, periodYear: year, paymentStatus: { in: ['PENDING', 'FAILED', 'EXPIRED'] } },
    }),
    prisma.transaction.count({
      where: { periodMonth: month, periodYear: year, paymentStatus: 'PENDING' },
    }),
    prisma.transaction.findMany({
      where: { paymentStatus: 'SUCCESS' },
      orderBy: { paidAt: 'desc' },
      take: 5,
      include: {
        customer: { select: { name: true, pppoeUsername: true } },
      },
    }),
    // last 6 months revenue trend
    // NOTE: the `transactions` table uses camelCase identifiers (Prisma default
    // naming), so the columns must be double-quoted exactly as in the schema.
    prisma.$queryRaw<Array<{ periodYear: number; periodMonth: number; total: unknown }>>`
      SELECT "periodYear", "periodMonth", SUM(amount) AS total
      FROM transactions
      WHERE "paymentStatus" = 'SUCCESS'
      GROUP BY "periodYear", "periodMonth"
      ORDER BY "periodYear" DESC, "periodMonth" DESC
      LIMIT 6
    `,
  ]);

  res.json({
    success: true,
    data: {
      period: { month, year },
      customers: {
        total: totalCustomers,
        active: activeCustomers,
        isolated: isolatedCustomers,
        inactive: inactiveCustomers,
      },
      packages: totalPackages,
      routers: totalRouters,
      revenue: {
        thisMonth: Number(revenueAgg._sum.amount ?? 0),
        paidInvoices: revenueAgg._count,
        unbilled: unbilledCount,
        pending: pendingCount,
      },
      recentPayments: recentPayments.map((p) => ({
        id: p.id,
        invoiceNumber: p.invoiceNumber,
        amount: Number(p.amount),
        customerName: p.customer.name,
        pppoeUsername: p.customer.pppoeUsername,
        paidAt: p.paidAt,
        paymentMethod: p.paymentMethod,
      })),
      trend: monthlyRevenue
        .map((row) => ({
          year: Number(row.periodYear),
          month: Number(row.periodMonth),
          total: Number(row.total),
        }))
        .reverse(),
    },
  });
});

/**
 * GET /api/dashboard/network-map
 *
 * Topology of the FTTH network for the dashboard map view.
 * Nodes: SERVER (ISP core) → ROUTER/OLT (MikroTik) → ODP (grouped by customers'
 * `odpName`) → CLIENT (customer). Edges are the fiber-optic (FO) routes that
 * connect each layer.
 */
export const getNetworkMap = asyncHandler(async (_req: Request, res: Response) => {
  const [routers, customers] = await Promise.all([
    prisma.mikrotikRouter.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, ipAddress: true, isActive: true },
    }),
    prisma.customer.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        odpName: true,
        odpPort: true,
        status: true,
        routerId: true,
        opticalPower: true,
        address: true,
      },
    }),
  ]);

  type NodeKind = 'SERVER' | 'OLT' | 'ODP' | 'CLIENT';
  interface MapNode {
    id: string;
    kind: NodeKind;
    label: string;
    detail?: string;
    status?: string;
  }
  interface MapEdge {
    id: string;
    source: string;
    target: string;
    kind: 'FO';
  }

  const nodes: MapNode[] = [];
  const edges: MapEdge[] = [];

  // Tier 1 — ISP core server
  nodes.push({
    id: 'server',
    kind: 'SERVER',
    label: 'Server ISP',
    detail: 'Core / Midtrans Gateway',
    status: 'ACTIVE',
  });

  // Tier 2 — routers act as the OLT/core uplink
  const activeRouterIds = new Set<string>();
  for (const router of routers) {
    const nodeId = `olt-${router.id}`;
    activeRouterIds.add(router.id);
    nodes.push({
      id: nodeId,
      kind: 'OLT',
      label: router.name,
      detail: `OLT • ${router.ipAddress}`,
      status: router.isActive ? 'ACTIVE' : 'INACTIVE',
    });
    edges.push({ id: `edge-server-${nodeId}`, source: 'server', target: nodeId, kind: 'FO' });
  }

  // Tier 3 & 4 — ODP grouped by name, each customer is a client under its ODP
  const odpNodes = new Map<string, MapNode>();
  for (const customer of customers) {
    const odpKey = customer.odpName?.trim() || 'ODP-TANPA-NAMA';
    let odpNode = odpNodes.get(odpKey);
    if (!odpNode) {
      odpNode = {
        id: `odp-${odpKey}`,
        kind: 'ODP',
        label: odpKey,
        detail: 'Optical Distribution Point',
        status: 'ACTIVE',
      };
      odpNodes.set(odpKey, odpNode);
      nodes.push(odpNode);

      // Connect the ODP to its serving OLT (first customer's router, else tier-2 first)
      const uplinkRouterId =
        customer.routerId && activeRouterIds.has(customer.routerId)
          ? customer.routerId
          : routers[0]?.id;
      const uplinkId = uplinkRouterId ? `olt-${uplinkRouterId}` : 'server';
      edges.push({ id: `edge-${uplinkId}-${odpNode.id}`, source: uplinkId, target: odpNode.id, kind: 'FO' });
    }

    const clientId = `client-${customer.id}`;
    nodes.push({
      id: clientId,
      kind: 'CLIENT',
      label: customer.name,
      detail: `${odpKey} • Port ${customer.odpPort}`,
      status: customer.status,
    });
    edges.push({ id: `edge-${odpNode.id}-${clientId}`, source: odpNode.id, target: clientId, kind: 'FO' });
  }

  res.json({
    success: true,
    data: {
      nodes,
      edges,
      summary: {
        server: 1,
        olt: routers.length,
        odp: odpNodes.size,
        client: customers.length,
      },
    },
  });
});

