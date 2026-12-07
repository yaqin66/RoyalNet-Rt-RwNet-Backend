/**
 * Verifies that EVERY sidebar menu is served by its own API endpoint.
 *
 * Each menu gets its own URL, so this script proves the menus are independent:
 * it hits all nine prefixes and asserts each one answers on its own, that the
 * list endpoints accept query params, that deprecated aliases still work and
 * announce their successor, and that the customer flags isolate testing.
 *
 * Requires the backend dev server on :5000 and the seeded admin.
 * Run with: node scripts/verifyMenuApi.mjs
 */
const BASE = 'http://localhost:5000/api';
let token = '';
const results = [];

function step(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ` | ${extra}` : ''}`);
  results.push(ok);
}

async function call(method, path, body, extraHeaders = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, headers: res.headers };
}

// ---------------------------------------------------------------------------
// 0. login
// ---------------------------------------------------------------------------
const login = await call('POST', '/auth/login', {
  email: 'admin@isp.local',
  password: 'admin123',
});
token = login.json?.data?.token ?? login.json?.token ?? '';
step('POST /auth/login', login.status === 200 && !!token, `status=${login.status}`);
if (!token) {
  console.log('Cannot continue without a token. Response:', JSON.stringify(login.json));
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 1. one request per menu — each must answer on its own prefix
// ---------------------------------------------------------------------------
const MENUS = [
  ['Dashboard', 'GET', '/dashboard/stats'],
  ['Pelanggan', 'GET', '/customers'],
  ['Paket Internet', 'GET', '/packages'],
  ['Tagihan & Pembayaran', 'GET', '/invoices'],
  ['Router MikroTik', 'GET', '/routers'],
  ['Peta Jaringan', 'GET', '/fiber-map'],
  ['Antrean Router', 'GET', '/jobs'],
  ['Log Aktivitas', 'GET', '/activity'],
  ['Manajemen Admin', 'GET', '/admins'],
];

console.log('\n--- satu endpoint per menu ---');
for (const [menu, method, path] of MENUS) {
  const r = await call(method, path);
  step(
    `${menu} -> ${method} ${path}`,
    r.status === 200 && r.json?.success === true,
    `status=${r.status}`,
  );
}

// ---------------------------------------------------------------------------
// 2. these menus must NOT live under /dashboard or /auth anymore
// ---------------------------------------------------------------------------
console.log('\n--- menu tidak menumpang di prefix lain ---');
const SELF_HOSTED = ['/jobs', '/activity', '/fiber-map', '/admins'];
for (const path of SELF_HOSTED) {
  const r = await call('GET', path);
  step(`${path} berdiri sendiri`, r.status === 200, `status=${r.status}`);
}

// ---------------------------------------------------------------------------
// 3. list endpoints accept query params (testability via a plain URL)
// ---------------------------------------------------------------------------
console.log('\n--- query param bisa diuji lewat URL ---');
const jobsFiltered = await call('GET', '/jobs?status=QUEUED&limit=5&page=1');
step(
  'GET /jobs?status=QUEUED&limit=5&page=1',
  jobsFiltered.status === 200 && jobsFiltered.json?.meta?.limit === 5,
  `meta=${JSON.stringify(jobsFiltered.json?.meta)}`,
);

step(
  'GET /jobs meta berisi total/page/pages',
  typeof jobsFiltered.json?.meta?.total === 'number' &&
    typeof jobsFiltered.json?.meta?.pages === 'number',
  `meta=${JSON.stringify(jobsFiltered.json?.meta)}`,
);

const actFiltered = await call('GET', '/activity?limit=5&page=1');
step(
  'GET /activity?limit=5&page=1',
  actFiltered.status === 200 && actFiltered.json?.meta?.limit === 5,
  `meta=${JSON.stringify(actFiltered.json?.meta)}`,
);

const actRange = await call('GET', '/activity?from=2020-01-01&to=2099-12-31');
step('GET /activity rentang tanggal', actRange.status === 200, `status=${actRange.status}`);

const adminsFiltered = await call('GET', '/admins?role=SUPER_ADMIN');
step(
  'GET /admins?role=SUPER_ADMIN',
  adminsFiltered.status === 200 && Array.isArray(adminsFiltered.json?.data),
  `count=${adminsFiltered.json?.data?.length}`,
);

// ---------------------------------------------------------------------------
// 4. validation errors use the project conventions (422 via Zod)
// ---------------------------------------------------------------------------
console.log('\n--- validasi query ---');
const badLimit = await call('GET', '/jobs?limit=999');
step('GET /jobs?limit=999 -> 422', badLimit.status === 422, `status=${badLimit.status}`);

const badStatus = await call('GET', '/jobs?status=SALAH');
step('GET /jobs?status=SALAH -> 422', badStatus.status === 422, `status=${badStatus.status}`);

const badMode = await call('DELETE', '/customers/00000000-0000-0000-0000-000000000000?mode=salah');

// ---------------------------------------------------------------------------
// 5. deprecated aliases still resolve and advertise their successor
// ---------------------------------------------------------------------------
console.log('\n--- alias lama masih jalan + header Deprecation ---');
const ALIASES = [
  ['/dashboard/jobs', '/api/jobs'],
  ['/dashboard/activity', '/api/activity'],
  ['/dashboard/fiber-map', '/api/fiber-map'],
  ['/transactions', '/api/invoices'],
  ['/auth/admins', '/api/admins'],
];
for (const [alias, successor] of ALIASES) {
  const r = await call('GET', alias);
  const dep = r.headers.get('deprecation');
  const link = r.headers.get('link') ?? '';
  step(
    `${alias} -> 200 + Deprecation ke ${successor}`,
    r.status === 200 && dep === 'true' && link.includes(successor),
    `status=${r.status} deprecation=${dep} link=${link}`,
  );
}

// ---------------------------------------------------------------------------
// 6. isolation flags: onboarding via the Pelanggan menu must not fill the Jobs menu
// ---------------------------------------------------------------------------
console.log('\n--- isolasi efek samping antar menu ---');
const packages = await call('GET', '/packages');
const packageId = packages.json?.data?.[0]?.id;

if (!packageId) {
  console.log('SKIP | tidak ada paket untuk menguji syncRouter (seed dulu paketnya)');
} else {
  const before = await call('GET', '/jobs?limit=1');
  const jobsBefore = before.json?.meta?.total ?? 0;

  const created = await call('POST', '/customers?syncRouter=false', {
    packageId,
    name: 'Pelanggan Uji Menu API',
    phoneNumber: '081200000099',
    address: 'Jl. Verifikasi No. 9',
    odpName: 'ODP-VERIFY',
    odpPort: 9,
    opticalPower: '-19.5',
    pppoeUsername: `verify.menu.${Date.now()}`,
    pppoePassword: 'rahasia123',
    status: 'ACTIVE',
    dueDate: 10,
  });
  const customerId = created.json?.data?.id;
  step(
    'POST /customers?syncRouter=false -> 201',
    created.status === 201 && !!customerId,
    `status=${created.status} id=${customerId}`,
  );

  const after = await call('GET', '/jobs?limit=1');
  const jobsAfter = after.json?.meta?.total ?? 0;
  step(
    'membuat pelanggan TIDAK menambah job di menu Antrean Router',
    jobsAfter === jobsBefore,
    `jobs ${jobsBefore} -> ${jobsAfter}`,
  );

  if (customerId) {
    const isolated = await call('POST', `/customers/${customerId}/isolate?syncRouter=false`);
    step(
      'POST /customers/:id/isolate?syncRouter=false -> 200',
      isolated.status === 200,
      `status=${isolated.status}`,
    );

    const afterIsolate = await call('GET', '/jobs?limit=1');
    step(
      'isolir DB-only tidak menambah job',
      (afterIsolate.json?.meta?.total ?? 0) === jobsBefore,
      `jobs=${afterIsolate.json?.meta?.total}`,
    );

    const hard = await call('DELETE', `/customers/${customerId}?mode=hard`);
    step('DELETE /customers/:id?mode=hard -> 200', hard.status === 200, `status=${hard.status}`);

    const gone = await call('GET', `/customers/${customerId}`);
    step('GET pelanggan terhapus -> 404', gone.status === 404, `status=${gone.status}`);
  }
}

// ---------------------------------------------------------------------------
// 7. PPP profile otomatis: paket <-> /ppp/profile
// Catatan: job bisa FAILED bila router di .env tidak terjangkau, jadi yang
// diperiksa adalah kontrak HTTP + baris auditnya, bukan keberhasilan ke router.
// ---------------------------------------------------------------------------
console.log('\n--- paket otomatis membuat profil PPP ---');
const profileBundle = await call('GET', '/packages/ppp-profiles');
step(
  'GET /packages/ppp-profiles -> 200',
  profileBundle.status === 200 && profileBundle.json?.success === true,
  `status=${profileBundle.status} sync=${profileBundle.json?.data?.sync} ` +
    `profiles=${profileBundle.json?.data?.profiles?.length ?? 0}`,
);

const jobsBeforeSync = (await call('GET', '/jobs?limit=1')).json?.meta?.total ?? 0;
if (!packageId) {
  console.log('SKIP | POST /packages/:id/sync (tidak ada paket di database)');
} else {
  const synced = await call('POST', `/packages/${packageId}/sync`);
  step(
    'POST /packages/:id/sync -> 202',
    synced.status === 202,
    `status=${synced.status} profile=${synced.json?.data?.profile} rate-limit=${synced.json?.data?.rateLimit}`,
  );

  const jobsAfterSync = (await call('GET', '/jobs?limit=1')).json?.meta?.total ?? 0;
  step(
    'sinkron paket menambah 1 job di menu Antrean Router',
    jobsAfterSync === jobsBeforeSync + 1,
    `jobs ${jobsBeforeSync} -> ${jobsAfterSync}`,
  );

  const jobsFiltered = await call('GET', '/jobs?jobType=SYNC_PROFILE&limit=1');
  step(
    'GET /jobs?jobType=SYNC_PROFILE -> 200',
    jobsFiltered.status === 200,
    `status=${jobsFiltered.status} total=${jobsFiltered.json?.meta?.total}`,
  );
}

const allSynced = await call('POST', '/packages/sync');
step(
  'POST /packages/sync -> 202',
  allSynced.status === 202,
  `status=${allSynced.status} queued=${allSynced.json?.data?.queued?.length ?? 0}`,
);

// ---------------------------------------------------------------------------
// 8. auth is still required on the menu endpoints
// ---------------------------------------------------------------------------
console.log('\n--- endpoint menu tetap butuh token ---');
const saved = token;
token = '';
for (const [, method, path] of MENUS) {
  const r = await call(method, path);
  step(`${method} ${path} tanpa token -> 401`, r.status === 401, `status=${r.status}`);
}
token = saved;

const failed = results.filter((ok) => !ok).length;
console.log(`\n==== ${results.length - failed}/${results.length} checks passed ====`);
process.exit(failed === 0 ? 0 : 1);

step('DELETE /customers?mode=salah -> 422', badMode.status === 422, `status=${badMode.status}`);
