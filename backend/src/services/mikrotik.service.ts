import { RouterOSClient } from 'routeros-client';
import type { RouterOSAPI } from 'routeros-client';
import { prisma } from '../config/prisma';
import { decryptSecret } from '../utils/crypto';
import { NotFound } from '../utils/errors';

export interface RouterCredentials {
  id: string;
  name: string;
  host: string;
  username: string;
  password: string;
  port: number;
}

/**
 * Load and decrypt router credentials from the database.
 */
export async function getRouterCredentials(routerId: string): Promise<RouterCredentials> {
  const router = await prisma.mikrotikRouter.findUnique({ where: { id: routerId } });
  if (!router) throw NotFound(`Router dengan id ${routerId} tidak ditemukan`);

  return {
    id: router.id,
    name: router.name,
    host: router.ipAddress,
    username: router.apiUsername,
    password: decryptSecret(router.apiPassword),
    port: router.apiPort,
  };
}

/**
 * RouterOS item id of a printed row.
 *
 * routeros-client rewrites `.id` to `id` (camelCase mode) which is what the
 * library's own `update`/`remove` expect. Reading the wrong key silently yields
 * `undefined` and RouterOS answers "failure: no such item".
 */
function recordId(row: { id?: string; '.id'?: string }): string {
  const id = row.id ?? row['.id'];
  if (!id) throw new Error('RouterOS tidak mengembalikan .id untuk baris ini');
  return id;
}

/**
 * Open a connection to RouterOS API and run `fn` with the connected client.
 * The connection is always closed afterwards (even on error).
 *
 * IMPORTANT — routeros-client 1.x API shape:
 * `new RouterOSClient()` is only a connection factory. The object that actually
 * talks to the router (`menu()`, `write()`, …) is the client returned by
 * `connect()`. Calling `menu()` on the factory throws "api.menu is not a
 * function", so `fn` always receives the object from `connect()`, never the
 * factory itself.
 *
 * The timeout is intentionally short so a dead router fails fast and BullMQ
 * can retry with exponential backoff.
 */
export async function withRouter<T>(
  routerId: string,
  fn: (client: RouterOSAPI) => Promise<T>,
): Promise<T> {
  const creds = await getRouterCredentials(routerId);

  const api = new RouterOSClient({
    host: creds.host,
    user: creds.username,
    password: creds.password,
    port: creds.port,
    timeout: 10,
    keepalive: false,
  });

  // routeros-client emits 'error' on the factory; without a listener Node
  // would crash the process on an unhandled 'error' event.
  api.on('error', () => {
    /* surfaced through the rejected promise of the in-flight command */
  });

  let client: RouterOSAPI | undefined;
  try {
    client = await api.connect();
    return await fn(client);
  } finally {
    try {
      await api.close();
    } catch {
      /* ignore close errors */
    }
  }
}

/**
 * 1. Create a PPPoE secret:  /ppp/secret/add
 */
export async function createPppoeSecret(
  routerId: string,
  input: { username: string; password: string; profile: string; comment?: string },
): Promise<void> {
  await withRouter(routerId, async (client) => {
    // Remove an existing secret with the same name to make the operation idempotent.
    const existing = await client
      .menu('/ppp/secret')
      .where('name', input.username)
      .getOnly();
    if (existing) {
      await client.menu('/ppp/secret').remove(recordId(existing));
    }

    await client.menu('/ppp/secret').add({
      name: input.username,
      password: input.password,
      service: 'pppoe',
      profile: input.profile,
      comment: input.comment ?? 'Managed by ISP Billing System',
    });
  });
}

/**
 * 1b. Delete a PPP secret:  /ppp/secret/remove
 *
 * Idempotent — a secret that is already gone is not an error, so cleanup and
 * "delete customer" flows can call it without first checking existence.
 */
export async function removePppoeSecret(routerId: string, username: string): Promise<void> {
  await withRouter(routerId, async (client) => {
    const existing = await client.menu('/ppp/secret').where('name', username).getOnly();
    if (!existing) return;
    await client.menu('/ppp/secret').remove(recordId(existing));
  });
}

/**
 * 2. Change the PPP profile of an existing secret:  /ppp/secret/set
 * Used to isolate a customer or restore their original package profile.
 *
 * routeros-client 1.1.2 signature is `update(data, ids)` — data comes FIRST.
 * Passing `(id, data)` makes RouterOS reply "Item not found with the reference
 * provided in numbers".
 */
export async function updatePppoeProfile(
  routerId: string,
  username: string,
  newProfile: string,
): Promise<void> {
  await withRouter(routerId, async (client) => {
    const secret = await client.menu('/ppp/secret').where('name', username).getOnly();
    if (!secret) {
      throw new Error(`PPPoE secret "${username}" tidak ditemukan di router`);
    }
    // Fresh menu object — the `.where()` filter stays on the previous one and
    // must not be turned into a `query` parameter of `set`.
    await client.menu('/ppp/secret').update({ profile: newProfile }, recordId(secret));
  });
}

/**
 * 3. Disconnect an active PPP session:  /ppp/active/print -> /ppp/active/remove
 * This forces the customer's ONT/modem to re-establish the session with the
 * (new) profile immediately instead of waiting for the old session to drop.
 */
export async function disconnectActiveSession(
  routerId: string,
  username: string,
): Promise<number> {
  return withRouter(routerId, async (client) => {
    const sessions = await client.menu('/ppp/active').where('name', username).get();
    let removed = 0;
    for (const session of sessions) {
      // Fresh menu per removal so the filter above is never sent as `query`.
      await client.menu('/ppp/active').remove(recordId(session));
      removed += 1;
    }
    return removed;
  });
}

/**
 * Convenience: change the profile AND immediately disconnect any active session.
 * Used for both isolir (overdue) and reactivation (paid).
 *
 * Implemented as ONE router connection instead of calling
 * `updatePppoeProfile()` + `disconnectActiveSession()` back to back. Each
 * `withRouter()` call opens a TCP connection and performs a RouterOS login, so
 * the previous version cost two handshakes per customer. The isolir cron runs
 * this for every overdue customer in a single sweep, which made the difference
 * measurable on a busy POP.
 */
export async function setProfileAndDisconnect(
  routerId: string,
  username: string,
  profile: string,
): Promise<void> {
  await withRouter(routerId, async (client) => {
    const secret = await client.menu('/ppp/secret').where('name', username).getOnly();
    if (!secret) {
      throw new Error(`PPPoE secret "${username}" tidak ditemukan di router`);
    }
    // Fresh menu object — the `.where()` filter stays on the previous one and
    // must not be turned into a `query` parameter of `set`.
    await client.menu('/ppp/secret').update({ profile }, recordId(secret));

    const sessions = await client.menu('/ppp/active').where('name', username).get();
    for (const session of sessions) {
      // Fresh menu per removal so the filter above is never sent as `query`.
      await client.menu('/ppp/active').remove(recordId(session));
    }
  });
}

/**
 * List the PPP profile names that exist on the router.
 *
 * Used to validate a customer's profile *before* creating the secret: RouterOS
 * rejects an unknown profile with a cryptic error and the secret never appears
 * in Winbox, which looks exactly like "web and router are not connected".
 */
export async function listPppProfiles(routerId: string): Promise<string[]> {
  return withRouter(routerId, async (client) => {
    const rows = await client.menu('/ppp/profile').get();
    return rows.map((row) => String(row.name)).filter(Boolean);
  });
}

export interface PppProfileRow {
  id: string;
  name: string;
  rateLimit: string;
  localAddress: string;
  comment: string;
}

/**
 * Read the PPP profiles with their attributes.
 *
 * `listPppProfiles()` only returns names because that is all the secret
 * validation needs. The Paket Internet menu also compares `rate-limit`, so the
 * admin can see at a glance that a package changed but the router still has the
 * old speed.
 *
 * NOTE: routeros-client rewrites RouterOS property names to camelCase, so the
 * row carries `rateLimit` / `localAddress`, and RouterOS' `.id` becomes `id`.
 */
export async function listPppProfilesDetailed(routerId: string): Promise<PppProfileRow[]> {
  return withRouter(routerId, async (client) => {
    const rows = await client.menu('/ppp/profile').get();
    return rows.map((row) => ({
      id: String(row.id ?? row['.id'] ?? ''),
      name: String(row.name ?? ''),
      rateLimit: String(row.rateLimit ?? ''),
      localAddress: String(row.localAddress ?? ''),
      comment: String(row.comment ?? ''),
    }));
  });
}

/** Attributes accepted by `/ppp/profile/add` and `/ppp/profile/set`. */
export interface PppProfileInput {
  name: string;
  /** RouterOS rate-limit, e.g. "20M/20M" (rx/tx). */
  rateLimit: string;
  localAddress?: string | null;
  comment?: string;
}

/**
 * RouterOS accepts a bare number as "both directions", but the Paket menu's
 * `speedLimit` is free text typed by an admin. Normalising here means
 * "20 Mbps", "20M" and "20M/20M" all produce the same profile instead of
 * RouterOS silently rejecting the value.
 *
 * Returns `null` when the input cannot be turned into a valid rate-limit, so
 * the caller can fail with an actionable Indonesian message.
 */
export function toRateLimit(speedLimit: string): string | null {
  const raw = speedLimit.trim().replace(/\s+/g, '');
  if (!raw) return null;

  const token = /^(\d+(?:\.\d+)?[kKmMgG]?)(?:\/(\d+(?:\.\d+)?[kKmMgG]?))?$/;
  const match = token.exec(raw);
  if (!match) return null;

  const [, rx, tx] = match;
  const normalise = (part: string) => (/^\d+(\.\d+)?$/.test(part) ? `${part}M` : part);
  return tx === undefined ? normalise(rx) : `${normalise(rx)}/${normalise(tx)}`;
}

/**
 * 4. Create or update a PPP profile:  /ppp/profile/add | /ppp/profile/set
 *
 * Idempotent by name, exactly like `createPppoeSecret`. Existing profiles are
 * updated (never removed and re-added) so active PPPoE sessions that reference
 * the profile are not disturbed.
 *
 * Two routeros-client quirks handled here:
 * - `update(data, ids)` argument order — see the note on `updatePppoeProfile`.
 * - A row's id arrives as `id`, not `.id`, and parameter keys are plain
 *   camelCase (`rateLimit`), not the dash-separated RouterOS names.
 */
export async function upsertPppProfile(routerId: string, input: PppProfileInput): Promise<void> {
  await withRouter(routerId, async (client) => {
    const data: Record<string, string> = {
      name: input.name,
      rateLimit: input.rateLimit,
    };
    if (input.comment) data.comment = input.comment;
    if (input.localAddress) data.localAddress = input.localAddress;

    const existing = await client.menu('/ppp/profile').where('name', input.name).getOnly();
    if (existing) {
      // `client.menu()` always returns the SAME menu object, and `.where()`
      // appends a query filter to it. Reusing that object for `set` sends
      // `query` as a *parameter*, which RouterOS rejects. A fresh menu has no
      // leftover filter.
      await client.menu('/ppp/profile').update(data, existing.id);
      return;
    }
    await client.menu('/ppp/profile').add(data);
  });
}

/**
 * 5. Delete a PPP profile:  /ppp/profile/remove
 *
 * Idempotent — a profile that is already gone is not an error. RouterOS refuses
 * to delete a profile that is still referenced by a secret, and that message is
 * passed through so the Jobs menu explains why.
 */
export async function removePppProfile(routerId: string, name: string): Promise<void> {
  await withRouter(routerId, async (client) => {
    const existing = await client.menu('/ppp/profile').where('name', name).getOnly();
    if (!existing) return;
    // Fresh menu object: the filter above must not leak into `remove`.
    await client.menu('/ppp/profile').remove(existing.id);
  });
}

export interface RouterPingResult {
  online: boolean;
  identity?: string;
  /** Human readable reason when `online` is false — shown in the admin UI. */
  error?: string;
}

/**
 * Connectivity probe used by the test endpoint / admin UI.
 *
 * The failure reason is reported instead of being swallowed: "router is off",
 * "API port is closed" and "wrong password" all used to look identical from the
 * UI, which made them impossible to tell apart.
 */
export async function pingRouter(routerId: string): Promise<RouterPingResult> {
  try {
    const identity = await withRouter(routerId, async (client) => {
      const identityMenu = await client.menu('/system identity').getOnly();
      // RouterOS returns the value under the `name` key.
      return String(identityMenu?.name ?? 'unknown');
    });
    return { online: true, identity };
  } catch (err) {
    return { online: false, error: describeRouterError(err) };
  }
}

/**
 * Translate the errors routeros-client throws into an actionable message.
 */
export function describeRouterError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (lower.includes('invalid') && lower.includes('password')) {
    return 'Username/password API salah (cek user & password pada tab API di Winbox)';
  }
  if (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('socktmout') ||
    // `connect ETIMEDOUT` is the most common wording from Node's socket layer
    // when a firewall drops packets instead of rejecting them. Without this the
    // admin only sees the raw errno, which says nothing about the port.
    lower.includes('etimedout')
  ) {
    return (
      'Timeout: host tidak menjawab. Pastikan IP benar, port API terbuka, ' +
      'dan firewall router tidak memblokir laptop ini'
    );
  }
  if (lower.includes('econnrefused')) {
    return 'Koneksi ditolak: port API (8728/8729) tidak terbuka di router — aktifkan /ip service api';
  }
  if (lower.includes('ehostunreach') || lower.includes('enetunreach') || lower.includes('enotfound')) {
    return 'Host tidak dapat dijangkau: cek IP Address dan koneksi jaringan';
  }
  if (lower.includes('not a function')) {
    return `Kesalahan integrasi library routeros-client: ${raw}`;
  }
  return raw;
}
