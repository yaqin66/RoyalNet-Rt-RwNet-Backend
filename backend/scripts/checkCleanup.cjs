/**
 * One-off check: confirm the verification suites left no artifacts behind.
 * Run with: node scripts/checkCleanup.cjs
 */
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

(async () => {
  const odps = await prisma.fiberOdp.findMany({ select: { id: true, name: true } });
  const testOdps = odps.filter((o) => o.name.includes('TEST') || o.name.includes('LINK'));
  const testCustomers = await prisma.customer.count({ where: { name: { contains: 'Pelanggan Link' } } });
  const testRoutes = await prisma.fiberRoute.count({ where: { name: { contains: 'Kabel ODP' } } });

  console.log('total ODPs in DB      :', odps.length);
  console.log('leftover test ODPs    :', testOdps.length, JSON.stringify(testOdps));
  console.log('leftover test clients :', testCustomers);
  console.log('leftover test routes  :', testRoutes);

  await prisma.$disconnect();
  process.exit(testOdps.length + testCustomers + testRoutes === 0 ? 0 : 1);
})().catch(async (err) => {
  console.error(err.message);
  await prisma.$disconnect();
  process.exit(1);
});
