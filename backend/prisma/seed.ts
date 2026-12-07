import { PrismaClient, type Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

const prisma = new PrismaClient();

const ENCRYPTION_KEY = (process.env.MIKROTIK_ENCRYPTION_KEY ??
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef') as string;

/** AES-256-GCM encryption matching src/utils/crypto.ts */
function encryptSecret(plainText: string): string {
  const key = Buffer.from(ENCRYPTION_KEY, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

async function main(): Promise<void> {
  console.log('🌱 Seeding database...');

  // 1. Super admin
  const superAdminPassword = await bcrypt.hash('admin123', 10);
  const admin = await prisma.adminUser.upsert({
    where: { email: 'admin@isp.local' },
    update: {},
    create: {
      name: 'Super Admin',
      email: 'admin@isp.local',
      password: superAdminPassword,
      role: 'SUPER_ADMIN',
    },
  });
  console.log(`✅ Admin: ${admin.email} (password: admin123)`);

  // 2. Packages
  const packages: Prisma.PackageCreateInput[] = [
    { name: 'Paket Home 10 Mbps', mikrotikProfileName: 'Home-10M', price: 150000, speedLimit: '10M/10M' },
    { name: 'Paket Home 20 Mbps', mikrotikProfileName: 'Home-20M', price: 200000, speedLimit: '20M/20M' },
    { name: 'Paket Home 30 Mbps', mikrotikProfileName: 'Home-30M', price: 250000, speedLimit: '30M/30M' },
    { name: 'Paket Bisnis 50 Mbps', mikrotikProfileName: 'Biz-50M', price: 450000, speedLimit: '50M/50M' },
  ];

  const createdPackages = [];
  for (const pkg of packages) {
    const existing = await prisma.package.findFirst({ where: { name: pkg.name } });
    const record = existing
      ? await prisma.package.update({ where: { id: existing.id }, data: pkg })
      : await prisma.package.create({ data: pkg });
    createdPackages.push(record);
  }
  console.log(`✅ ${createdPackages.length} paket internet`);

  // 3. A router (encrypted password)
  const router = await prisma.mikrotikRouter.upsert({
    where: { id: '00000000-0000-0000-0000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'Core Router Area A',
      ipAddress: '192.168.88.1',
      apiUsername: 'admin',
      apiPassword: encryptSecret('password-router'),
      apiPort: 8728,
      isActive: true,
    },
  });
  console.log(`✅ Router: ${router.name} (${router.ipAddress})`);

  // 4. Sample customers
  const sampleCustomers: Prisma.CustomerCreateInput[] = [
    {
      name: 'Budi Santoso',
      phoneNumber: '081234567890',
      address: 'Jl. Anggrek No. 12, Bandung',
      odpName: 'ODP-ANGGREK-04',
      odpPort: 1,
      opticalPower: '-19 dBm',
      latitude: -6.917464,
      longitude: 107.619123,
      pppoeUsername: 'budi.home',
      pppoePassword: encryptSecret('budi12345'),
      status: 'ACTIVE',
      dueDate: 10,
      package: { connect: { id: createdPackages[1]!.id } },
      router: { connect: { id: router.id } },
    },
    {
      name: 'Siti Nurhaliza',
      phoneNumber: '081298765432',
      address: 'Jl. Melati No. 7, Bandung',
      odpName: 'ODP-MELATI-01',
      odpPort: 3,
      opticalPower: '-21 dBm',
      latitude: -6.902481,
      longitude: 107.618805,
      pppoeUsername: 'siti.home',
      pppoePassword: encryptSecret('siti12345'),
      status: 'ACTIVE',
      dueDate: 15,
      package: { connect: { id: createdPackages[0]!.id } },
      router: { connect: { id: router.id } },
    },
    {
      name: 'Andi Wijaya',
      phoneNumber: '081377788899',
      address: 'Jl. Kenanga No. 20, Bandung',
      odpName: 'ODP-KENANGA-03',
      odpPort: 2,
      opticalPower: '-23 dBm',
      latitude: -6.925189,
      longitude: 107.635232,
      pppoeUsername: 'andi.home',
      pppoePassword: encryptSecret('andi12345'),
      status: 'ISOLATED',
      dueDate: 5,
      package: { connect: { id: createdPackages[2]!.id } },
      router: { connect: { id: router.id } },
    },
  ];

  for (const customer of sampleCustomers) {
    const existing = await prisma.customer.findUnique({
      where: { pppoeUsername: customer.pppoeUsername as string },
    });
    if (!existing) {
      await prisma.customer.create({ data: customer });
    } else if (existing.latitude === null || existing.longitude === null) {
      // Backfill geographic coordinates for pre-existing sample customers so
      // the fiber-map view has real markers to display.
      await prisma.customer.update({
        where: { id: existing.id },
        data: { latitude: customer.latitude, longitude: customer.longitude },
      });
    }
  }
  console.log(`✅ ${sampleCustomers.length} pelanggan contoh`);

  // 5. A sample transaction for the current period
  const now = new Date();
  const periodMonth = now.getMonth() + 1;
  const periodYear = now.getFullYear();
  const budi = await prisma.customer.findUnique({ where: { pppoeUsername: 'budi.home' } });

  if (budi) {
    const invoiceNumber = `INV/${periodYear}${String(periodMonth).padStart(2, '0')}/0001`;
    const existingTx = await prisma.transaction.findFirst({
      where: { customerId: budi.id, periodMonth, periodYear },
    });
    if (!existingTx) {
      await prisma.transaction.create({
        data: {
          customerId: budi.id,
          invoiceNumber,
          periodMonth,
          periodYear,
          amount: 200000,
          paymentStatus: 'PENDING',
        },
      });
      console.log(`✅ Contoh tagihan ${invoiceNumber}`);
    }
  }

  console.log('🎉 Seeding selesai.');
}

main()
  .catch((e) => {
    console.error('❌ Seed gagal:', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
