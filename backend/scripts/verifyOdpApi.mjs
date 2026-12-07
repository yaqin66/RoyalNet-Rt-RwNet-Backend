/**
 * Live end-to-end verification of the FiberOdp API + fiber-map integration.
 *
 * Requires the backend dev server to be running on :5000 and the seeded admin
 * (admin@isp.local / admin123). Run with: node scripts/verifyOdpApi.mjs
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

// 1. login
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

// 2. list (previously 404 before the route existed)
const list1 = await call('GET', '/fiber-odps');
step(
  'GET /fiber-odps',
  list1.status === 200 && Array.isArray(list1.json?.data),
  `count=${list1.json?.data?.length}`,
);

// 3. create
const uniqueName = `ODP-TEST-${Date.now()}`;
const created = await call('POST', '/fiber-odps', {
  name: uniqueName,
  lat: -6.9175,
  lng: 107.6191,
  capacity: 8,
  notes: 'dibuat oleh skrip verifikasi',
});
const newId = created.json?.data?.id;
step('POST /fiber-odps', created.status === 201 && !!newId, `status=${created.status} id=${newId}`);

// 4. duplicate name must be rejected with 400 (BadRequest from the controller)
const dup = await call('POST', '/fiber-odps', {
  name: uniqueName,
  lat: -6.9175,
  lng: 107.6191,
});
step('POST /fiber-odps duplicate -> 400', dup.status === 400, `status=${dup.status}`);

// 5. validation: bad latitude is rejected by Zod (422 by project convention)
const bad = await call('POST', '/fiber-odps', { name: 'ODP-BAD', lat: 123, lng: 107 });
step('POST /fiber-odps lat=123 -> 422', bad.status === 422, `status=${bad.status}`);

// 6. update (simulates dragging the marker)
const updated = await call('PUT', `/fiber-odps/${newId}`, { lat: -6.9, lng: 107.61 });
step(
  'PUT /fiber-odps/:id (drag)',
  updated.status === 200 && updated.json?.data?.lat === -6.9,
  `lat=${updated.json?.data?.lat}`,
);

// 7. get one
const one = await call('GET', `/fiber-odps/${newId}`);
step('GET /fiber-odps/:id', one.status === 200, `status=${one.status}`);

// 8. the saved ODP must surface on the fiber map at its stored coordinates
const fmap = await call('GET', '/dashboard/fiber-map');
const mapPoint = fmap.json?.data?.points?.find((p) => p.id === `odp-${newId}`);
step(
  'GET /dashboard/fiber-map contains saved ODP',
  fmap.status === 200 && !!mapPoint,
  mapPoint ? `label=${mapPoint.label} lat=${mapPoint.lat}` : 'not found',
);
step(
  'fiber-map summary.odp is numeric',
  typeof fmap.json?.data?.summary?.odp === 'number',
  `odp=${fmap.json?.data?.summary?.odp}`,
);

// 9. delete
const del = await call('DELETE', `/fiber-odps/${newId}`);
step('DELETE /fiber-odps/:id', del.status === 200, `status=${del.status}`);

// 10. confirm it is gone
const gone = await call('GET', `/fiber-odps/${newId}`);
step('GET deleted ODP -> 404', gone.status === 404, `status=${gone.status}`);

const failed = results.filter((ok) => !ok).length;
console.log(`\n==== ${results.length - failed}/${results.length} checks passed ====`);
process.exit(failed === 0 ? 0 : 1);
