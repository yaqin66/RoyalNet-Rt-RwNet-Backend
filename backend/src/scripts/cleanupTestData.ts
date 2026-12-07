/**
 * One-off cleanup used while validating the PM2 + Memurai deployment.
 *
 * Removes the throw-away customers/PPPoE secrets created by the sync tests.
 * Run with:  node dist/scripts/cleanup-test-data.js
 *
 * Kept in the repo (instead of inline in a scratch file) so cleanup is
 * repeatable and auditable.
 */
import { prisma } from '../config/prisma';
import { removePppoeSecret } from '../services/mikrotik.service';

const TEST_USERNAMES = [
  'uji-antrean-pm2',
  'uji-redis-mati',
  'uji-final-queue',
  'uji-recover',
  'uji-recover2',
];

async function main(): Promise<void> {
  const customers = await prisma.customer.findMany({
    where: { pppoeUsername: { in: TEST_USERNAMES } },
    select: { id: true, pppoeUsername: true, routerId: true },
  });

  for (const customer of customers) {
    if (customer.routerId) {
      await removePppoeSecret(customer.routerId, customer.pppoeUsername).catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.warn(
          `  router: ${customer.pppoeUsername} dilewati (${err instanceof Error ? err.message : err})`,
        );
      });
    }
    // mikrotik_jobs has no FK to customers, so remove the audit rows first.
    await prisma.mikrotikJob.deleteMany({ where: { customerId: customer.id } });
    await prisma.customer.delete({ where: { id: customer.id } });
    // eslint-disable-next-line no-console
    console.log(`  dihapus: ${customer.pppoeUsername}`);
  }

  const staleJobs = await prisma.mikrotikJob.deleteMany({
    where: { status: 'FAILED', bullJobId: null, createdAt: { lt: new Date('2026-10-21T00:00:00Z') } },
  });

  // eslint-disable-next-line no-console
  console.log(`Selesai. ${customers.length} pelanggan uji, ${staleJobs.count} job audit basi dihapus.`);
  await prisma.$disconnect();
}

void main();
