/**
 * NodeMikroTikTransport
 * Implementasi MikroTik RouterOS API binary protocol (port 8728) menggunakan `node:net`.
 */
import net from 'node:net';
import type { QueryablePool } from '../../core/database/pool.js';
import type { Logger } from '../../core/logger.js';
import { NetworkActionDao } from '../../modules/network/dao/NetworkActionDao.js';
import type {
  InterfaceTrafficInfo,
  MikroTikSession,
  MikroTikTransport,
  PppActiveSessionState,
  PppSecretState,
  RouterResourceInfo,
} from './FakeMikroTikTransport.js';

function encodeLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x4000) return Buffer.from([(len >> 8) | 0x80, len & 0xff]);
  if (len < 0x200000) return Buffer.from([(len >> 16) | 0xc0, (len >> 8) & 0xff, len & 0xff]);
  if (len < 0x10000000) {
    return Buffer.from([(len >> 24) | 0xe0, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
  }
  return Buffer.from([0xf0, (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
}

function encodeSentence(words: string[]): Buffer {
  const bufs: Buffer[] = [];
  for (const w of words) {
    const wb = Buffer.from(w, 'utf8');
    bufs.push(encodeLength(wb.length));
    bufs.push(wb);
  }
  bufs.push(Buffer.from([0]));
  return Buffer.concat(bufs);
}

export class RawRosSocketClient {
  private socket: net.Socket;
  private buffer = Buffer.alloc(0);
  private currentSentence: string[] = [];
  private onSentence?: (s: string[]) => void;
  private closed = false;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {
    this.socket = net.createConnection({
      host: this.host,
      port: this.port,
      timeout: this.timeoutMs,
    });
    this.socket.on('data', (d) => this.handleData(d));
    this.socket.on('close', () => {
      this.closed = true;
    });
  }

  isClosed(): boolean {
    return this.closed || this.socket.destroyed;
  }

  waitConnect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.socket.connecting === false && !this.isClosed()) {
        resolve();
        return;
      }
      this.socket.once('connect', () => resolve());
      this.socket.once('error', reject);
      this.socket.once('timeout', () => {
        this.socket.destroy();
        reject(new Error(`Connection timeout to ${this.host}:${this.port}`));
      });
    });
  }

  private handleData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length > 0) {
      if (this.buffer[0] === 0) {
        this.buffer = this.buffer.subarray(1);
        const sentence = this.currentSentence;
        this.currentSentence = [];
        if (this.onSentence) this.onSentence(sentence);
        continue;
      }

      const b = this.buffer[0]!;
      let len = 0;
      let lenBytes = 0;
      if ((b & 0x80) === 0) {
        len = b;
        lenBytes = 1;
      } else if ((b & 0xc0) === 0x80) {
        if (this.buffer.length < 2) return;
        len = ((b & 0x3f) << 8) | this.buffer[1]!;
        lenBytes = 2;
      } else if ((b & 0xe0) === 0xc0) {
        if (this.buffer.length < 3) return;
        len = ((b & 0x1f) << 16) | (this.buffer[1]! << 8) | this.buffer[2]!;
        lenBytes = 3;
      } else if ((b & 0xf0) === 0xe0) {
        if (this.buffer.length < 4) return;
        len = ((b & 0x0f) << 24) | (this.buffer[1]! << 16) | (this.buffer[2]! << 8) | this.buffer[3]!;
        lenBytes = 4;
      } else {
        len = 0;
        lenBytes = 1;
      }

      if (this.buffer.length < lenBytes + len) return;
      const word = this.buffer.subarray(lenBytes, lenBytes + len).toString('utf8');
      this.currentSentence.push(word);
      this.buffer = this.buffer.subarray(lenBytes + len);
    }
  }

  sendCommand(words: string[]): Promise<string[][]> {
    if (this.isClosed()) {
      return Promise.reject(new Error('Cannot send command: socket is closed'));
    }
    return new Promise((resolve, reject) => {
      const replies: string[][] = [];
      const errorHandler = (err: Error): void => {
        this.onSentence = undefined;
        reject(err);
      };
      this.socket.once('error', errorHandler);

      this.onSentence = (sentence) => {
        replies.push(sentence);
        const first = sentence[0];
        if (first === '!done') {
          this.socket.removeListener('error', errorHandler);
          this.onSentence = undefined;
          resolve(replies);
        } else if (first === '!trap' || first === '!fatal') {
          this.socket.removeListener('error', errorHandler);
          this.onSentence = undefined;
          reject(new Error(`RouterOS command rejected: ${sentence.join(' ')}`));
        }
      };

      try {
        this.socket.write(encodeSentence(words));
      } catch (err) {
        this.socket.removeListener('error', errorHandler);
        this.onSentence = undefined;
        reject(err);
      }
    });
  }

  async close(): Promise<void> {
    if (this.isClosed()) return;
    this.closed = true;
    try {
      this.socket.write(encodeSentence(['/quit']));
    } catch {
      // ignore write error
    }
    this.socket.end();
  }
}

export interface NodeMikroTikTransportOptions {
  readonly pool: QueryablePool;
  readonly logger?: Logger;
  readonly envLookup?: (envName: string) => string | undefined;
}

export class NodeMikroTikTransport implements MikroTikTransport {
  constructor(private readonly options: NodeMikroTikTransportOptions) {}

  async openSession(routerKode: string): Promise<MikroTikSession> {
    const dao = new NetworkActionDao(this.options.pool);
    const router = await dao.findRouterByKode(routerKode);
    if (!router) {
      throw new Error(`Router with code '${routerKode}' not found in database`);
    }

    const host = router.host;
    const port = router.api_port || 8728;
    const timeoutMs = router.min_write_interval_ms
      ? Math.max(router.min_write_interval_ms * 4, 8000)
      : 8000;

    const envGetter = this.options.envLookup ?? ((k: string) => process.env[k]);
    const plainPassword = envGetter(router.api_password_ref);

    if (plainPassword === undefined) {
      throw new Error(
        `Missing environment variable '${router.api_password_ref}' for router '${routerKode}'`,
      );
    }

    const client = new RawRosSocketClient(host, port, timeoutMs);
    await client.waitConnect();

    await client.sendCommand([
      '/login',
      `=name=${router.api_username}`,
      `=password=${plainPassword}`,
    ]);

    const parseWordsToMap = (words: string[]): Map<string, string> => {
      const map = new Map<string, string>();
      for (const w of words) {
        if (w.startsWith('=')) {
          const eqIdx = w.indexOf('=', 1);
          if (eqIdx !== -1) {
            map.set(w.slice(1, eqIdx), w.slice(eqIdx + 1));
          }
        }
      }
      return map;
    };

    return {
      routerKode,
      isClosed: () => client.isClosed(),

      probeResource: async (): Promise<RouterResourceInfo> => {
        const replies = await client.sendCommand(['/system/resource/print']);
        const re = replies.find((r) => r[0] === '!re');
        if (!re) throw new Error('No resource data returned by RouterOS');
        const kv = parseWordsToMap(re);
        const cpuLoadStr = kv.get('cpu-load') ?? '0';
        return {
          boardName: kv.get('board-name') ?? kv.get('platform') ?? 'MikroTik',
          version: kv.get('version') ?? 'unknown',
          cpuLoadPct: Number.parseInt(cpuLoadStr, 10) || 0,
          uptime: kv.get('uptime') ?? '0s',
        };
      },

      getPppSecret: async (username: string): Promise<PppSecretState | null> => {
        const replies = await client.sendCommand(['/ppp/secret/print', `?name=${username}`]);
        const re = replies.find((r) => r[0] === '!re');
        if (!re) return null;
        const kv = parseWordsToMap(re);
        return {
          username: kv.get('name') ?? username,
          profile: kv.get('profile') ?? 'default',
          disabled: kv.get('disabled') === 'true',
          callerIdMac: kv.get('caller-id') || null,
          comment: kv.get('comment') || null,
        };
      },

      listPppSecrets: async (): Promise<PppSecretState[]> => {
        const replies = await client.sendCommand(['/ppp/secret/print']);
        const results: PppSecretState[] = [];
        for (const r of replies) {
          if (r[0] === '!re') {
            const kv = parseWordsToMap(r);
            const name = kv.get('name');
            if (name) {
              results.push({
                username: name,
                profile: kv.get('profile') ?? 'default',
                disabled: kv.get('disabled') === 'true',
                callerIdMac: kv.get('caller-id') || null,
                comment: kv.get('comment') || null,
              });
            }
          }
        }
        return results;
      },

      listPppActiveSessions: async (): Promise<PppActiveSessionState[]> => {
        const replies = await client.sendCommand(['/ppp/active/print']);
        const results: PppActiveSessionState[] = [];
        for (const r of replies) {
          if (r[0] === '!re') {
            const kv = parseWordsToMap(r);
            const name = kv.get('name');
            const id = kv.get('.id') ?? '*0';
            if (name) {
              const bytesInStr = kv.get('bytes-in') ?? '0';
              const bytesOutStr = kv.get('bytes-out') ?? '0';
              results.push({
                id,
                username: name,
                service: kv.get('service') ?? 'pppoe',
                callerIdMac: kv.get('caller-id') || null,
                address: kv.get('address') || null,
                uptime: kv.get('uptime') ?? '0s',
                bytesIn: BigInt(bytesInStr.replace(/[^0-9]/g, '') || '0'),
                bytesOut: BigInt(bytesOutStr.replace(/[^0-9]/g, '') || '0'),
              });
            }
          }
        }
        return results;
      },

      provisionPppSecret: async (input: {
        username: string;
        passwordRef: string;
        profile: string;
        comment?: string | undefined;
      }): Promise<'created' | 'updated'> => {
        const existing = await client.sendCommand(['/ppp/secret/print', `?name=${input.username}`]);
        const re = existing.find((r) => r[0] === '!re');
        if (re) {
          const kv = parseWordsToMap(re);
          const id = kv.get('.id');
          const target = id ? `=.id=${id}` : `=numbers=${input.username}`;
          const setWords = [
            '/ppp/secret/set',
            target,
            `=password=${input.passwordRef}`,
            `=profile=${input.profile}`,
            '=disabled=no',
          ];
          if (input.comment !== undefined && input.comment.trim() !== '') {
            setWords.push(`=comment=${input.comment.trim()}`);
          }
          await client.sendCommand(setWords);
          return 'updated';
        }
        const addWords = [
          '/ppp/secret/add',
          `=name=${input.username}`,
          `=password=${input.passwordRef}`,
          `=profile=${input.profile}`,
          '=service=pppoe',
        ];
        if (input.comment !== undefined && input.comment.trim() !== '') {
          addWords.push(`=comment=${input.comment.trim()}`);
        }
        await client.sendCommand(addWords);
        return 'created';
      },

      removePppSecret: async (username: string): Promise<boolean> => {
        const existing = await client.sendCommand(['/ppp/secret/print', `?name=${username}`]);
        const matchingRows = existing.filter((r) => r[0] === '!re');
        if (matchingRows.length === 0) return false;

        let removed = false;
        for (const re of matchingRows) {
          const id = parseWordsToMap(re).get('.id');
          if (!id) continue;
          try {
            await client.sendCommand(['/ppp/secret/remove', `=.id=${id}`]);
            removed = true;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (/no such item|not found/i.test(message)) continue;
            throw err;
          }
        }
        return removed;
      },

      setPppCallerId: async (username: string, macAddress: string): Promise<void> => {
        const existing = await client.sendCommand(['/ppp/secret/print', `?name=${username}`]);
        const re = existing.find((r) => r[0] === '!re');
        const id = re ? parseWordsToMap(re).get('.id') : null;
        const target = id ? `=.id=${id}` : `=numbers=${username}`;
        await client.sendCommand(['/ppp/secret/set', target, `=caller-id=${macAddress.toUpperCase()}`]);
      },

      setPppSecretProfile: async (username: string, profile: string): Promise<void> => {
        const existing = await client.sendCommand(['/ppp/secret/print', `?name=${username}`]);
        const re = existing.find((r) => r[0] === '!re');
        if (!re) {
          throw new Error(
            `PPPoE secret '${username}' tidak ditemukan di router; jalankan provision terlebih dahulu`,
          );
        }
        const id = parseWordsToMap(re).get('.id');
        const target = id ? `=.id=${id}` : `=numbers=${username}`;
        await client.sendCommand(['/ppp/secret/set', target, `=profile=${profile}`]);
      },

      setPppSecretDisabled: async (username: string, disabled: boolean): Promise<void> => {
        const existing = await client.sendCommand(['/ppp/secret/print', `?name=${username}`]);
        const re = existing.find((r) => r[0] === '!re');
        if (!re) {
          throw new Error(
            `PPPoE secret '${username}' tidak ditemukan di router; jalankan provision terlebih dahulu`,
          );
        }
        const id = parseWordsToMap(re).get('.id');
        const target = id ? `=.id=${id}` : `=numbers=${username}`;
        await client.sendCommand([
          '/ppp/secret/set',
          target,
          `=disabled=${disabled ? 'yes' : 'no'}`,
          `=comment=${disabled ? 'AUTO-ISOLIR: Tagihan Jatuh Tempo' : 'AKTIF: RoyalNet'}`,
        ]);
      },

      kickActiveSession: async (username: string): Promise<boolean> => {
        const active = await client.sendCommand(['/ppp/active/print', `?name=${username}`]);
        const re = active.find((r) => r[0] === '!re');
        if (!re) return false;
        const id = parseWordsToMap(re).get('.id');
        if (!id) return false;
        try {
          await client.sendCommand(['/ppp/active/remove', `=.id=${id}`]);
          return true;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (/no such item|not found/i.test(message)) return false;
          throw err;
        }
      },

      monitorInterfaceTraffic: async (interfaceName: string): Promise<InterfaceTrafficInfo> => {
        const replies = await client.sendCommand([
          '/interface/monitor-traffic',
          `=interface=${interfaceName}`,
          '=once=',
        ]);
        const re = replies.find((r) => r[0] === '!re');
        if (!re) {
          return { interfaceName, rxBps: 0n, txBps: 0n };
        }
        const kv = parseWordsToMap(re);
        const rxStr = kv.get('rx-bits-per-second') ?? '0';
        const txStr = kv.get('tx-bits-per-second') ?? '0';
        return {
          interfaceName,
          rxBps: BigInt(rxStr.replace(/[^0-9]/g, '') || '0'),
          txBps: BigInt(txStr.replace(/[^0-9]/g, '') || '0'),
        };
      },

      close: async (): Promise<void> => {
        await client.close();
      },
    };
  }
}