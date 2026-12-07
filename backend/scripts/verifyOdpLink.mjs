/**
 * Live end-to-end verification of the ODP <-> customer link and the
 * "Tarik Kabel" drawn fiber route, as consumed by GET /dashboard/fiber-map.
 *
 * Requires the backend dev server on :5000 with the seeded admin account.
 * Run with: node scripts/verifyOdpLink.mjs
 */
const BASE = 'http://localhost:5000/api';
let token = '';
const results = [];

function step(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ` | ${extra}` : ''}`);
  results.push(ok);
}

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function finish() {
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n==== ${results.length - failed}/${results.length} checks passed ====`);
  process.exit(failed === 0 ? 0 : 1);
}

// ---- login ---------------------------------------------------------------
const login = await call('POST', '/auth/login', {
  email: 'admin@isp.local',
  password: 'admin123',
});
token = login.json?.data?.token ?? login.json?.token ?? '';
if (!token) {
  console.log('Login failed:', JSON.stringify(login.json));
  process.exit(1);
}

const stamp = Date.now();
const createdOdpIds = [];
const createdCustomerIds = [];
const createdRouteIds = [];

try {
  // ---- 1. create a real ODP at a distinctive location --------------------
  const odpName = `ODP-LINK-${stamp}`;
  const odp = await call('POST', '/fiber-odps', {
    name: odpName,
    lat: -6.95,
    lng: 107.65,
    capacity: 8,
  });
  const odpId = odp.json?.data?.id;
  createdOdpIds.push(odpId);
  step('POST /fiber-odps (new ODP)', odp.status === 201 && !!odpId, `id=${odpId}`);

  // ---- 2. create a customer linked to it via odpId -----------------------
  // A real packageId is required by customerSchema; reuse an existing one.
  const pkgList = await call('GET', '/packages');
  const seedPkg = (pkgList.json?.data ?? [])[0];
  if (!seedPkg) {
    console.log('No package found to attach the test customer to — aborting.');
    finish();
  }

  const cust = await call('POST', '/customers', {
    name: `Pelanggan Link ${stamp}`,
    packageId: seedPkg.id,
    phoneNumber: '08120000000',
    address: 'Jl. Verifikasi ODP No. 1',
    odpName,
    odpPort: 1,
    odpId,
    opticalPower: '-20.5 dBm',
    latitude: -6.951,
    longitude: 107.652,
    pppoeUsername: `link${stamp}`.slice(0, 20),
    pppoePassword: 'rahasia123',
    status: 'ACTIVE',
    dueDate: 10,
  });
  const custId = cust.json?.data?.id;
  if (custId) createdCustomerIds.push(custId);
  step(
    'POST /customers with odpId',
    cust.status === 201 && cust.json?.data?.odpId === odpId,
    `status=${cust.status} custId=${custId}`,
  );
  if (!custId) {
    finish();
  }

  // ---- 3. the ODP endpoint must now report the attached client count -----
  const odpAfter = await call('GET', `/fiber-odps/${odpId}`);
  step(
    'GET /fiber-odps/:id -> _count.customers = 1',
    odpAfter.json?.data?._count?.customers === 1,
    `_count=${JSON.stringify(odpAfter.json?.data?._count)}`,
  );

  // ---- 4. deleting an ODP that still has clients must be blocked ---------
  const blockedDel = await call('DELETE', `/fiber-odps/${odpId}`);
  step(
    'DELETE /fiber-odps/:id with clients -> 400',
    blockedDel.status === 400,
    `status=${blockedDel.status}`,
  );

  // ---- 5. fiber map: client hangs off the saved ODP node -----------------
  const map1 = await call('GET', '/dashboard/fiber-map');
  const odpNode = map1.json?.data?.points?.find((p) => p.id === `odp-${odpId}`);
  const clientNode = map1.json?.data?.points?.find((p) => p.id === `client-${custId}`);
  step(
    'fiber-map: saved ODP at its own lat/lng (not legacy centroid)',
    !!odpNode && odpNode.lat === -6.95 && odpNode.lng === 107.65,
    odpNode ? `lat=${odpNode.lat} lng=${odpNode.lng}` : 'ODP node missing',
  );
  step(
    'fiber-map: client node uses the customer coords',
    !!clientNode && clientNode.lat === -6.951 && clientNode.lng === 107.652,
    clientNode ? `lat=${clientNode.lat} lng=${clientNode.lng}` : 'client node missing',
  );
  const foEdge = map1.json?.data?.edges?.find(
    (e) => e.source === `odp-${odpId}` && e.target === `client-${custId}`,
  );
  step(
    'fiber-map: FO edge savedODP -> client exists',
    !!foEdge,
    foEdge ? `id=${foEdge.id}` : 'edge missing',
  );

  // ---- 6. no duplicate legacy node for a linked customer -----------------
  const legacyDup = map1.json?.data?.points?.find((p) => p.id === `odp-legacy-${odpName}`);
  step('fiber-map: linked customer is NOT double-counted as legacy', !legacyDup);

  // ---- 7. "Tarik Kabel": save a drawn route ODP -> client ----------------
  const route = await call('POST', '/fiber-routes', {
    name: `Kabel ODP-${stamp}`,
    sourceType: 'ODP',
    sourceId: `odp-${odpId}`,
    targetType: 'CLIENT',
    targetId: `client-${custId}`,
    cableType: 'G.652D',
    coreCount: 12,
    lengthMeter: 128.5,
    waypoints: [
      [-6.95, 107.65],
      [-6.9505, 107.6508],
      [-6.951, 107.652],
    ],
    color: '#22c55e',
    notes: 'jalur hasil verifikasi',
  });
  const routeId = route.json?.data?.id;
  if (routeId) createdRouteIds.push(routeId);
  step(
    'POST /fiber-routes (Tarik Kabel)',
    route.status === 201 && !!routeId,
    `status=${route.status} id=${routeId}`,
  );

  // ---- 8. fiber map now returns the drawn polyline for that edge ---------
  const map2 = await call('GET', '/dashboard/fiber-map');
  const drawnEdge = map2.json?.data?.edges?.find(
    (e) => e.source === `odp-${odpId}` && e.target === `client-${custId}`,
  );
  step(
    'fiber-map: FO edge carries the saved waypoints',
    !!drawnEdge &&
      Array.isArray(drawnEdge.waypoints) &&
      drawnEdge.waypoints.length === 3 &&
      drawnEdge.routeId === routeId &&
      drawnEdge.lengthMeter === 128.5,
    drawnEdge
      ? `routeId=${drawnEdge.routeId} pts=${drawnEdge.waypoints?.length} len=${drawnEdge.lengthMeter}`
      : 'edge missing',
  );

  // ---- 9. summary.odp counts saved ODPs ----------------------------------
  step(
    'fiber-map: summary.odp >= 1',
    (map2.json?.data?.summary?.odp ?? 0) >= 1,
    `odp=${map2.json?.data?.summary?.odp}`,
  );
} finally {
  // ---- cleanup (order matters: unlink customer BEFORE deleting the ODP) --
  for (const id of createdCustomerIds) await call('DELETE', `/customers/${id}`);
  for (const id of createdRouteIds) await call('DELETE', `/fiber-routes/${id}`);
  for (const id of createdOdpIds) await call('DELETE', `/fiber-odps/${id}`);

  const list = await call('GET', '/fiber-odps');
  const leftovers = (list.json?.data ?? []).filter((o) => createdOdpIds.includes(o.id));
  step('cleanup: temporary records removed', leftovers.length === 0, `leftover=${leftovers.length}`);
}

finish();
