import snmp from 'net-snmp';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';

export interface CdataOltSystemInfo {
  readonly model: string;
  readonly firmware: string;
  readonly serialNumber: string;
  readonly uptimeSeconds: number;
  readonly activePonPorts: number;
  readonly totalPonPorts: number;
}

export interface CdataOnuDto {
  readonly ponPort: string;
  readonly onuId: number;
  readonly onuName: string;
  readonly description: string;
  readonly vendor: string;
  readonly model: string;
  readonly serialNumber: string;
  readonly swVersion: string;
  readonly hwVersion: string;
  readonly status: 'online' | 'los' | 'dying_gasp' | 'offline';
  readonly runningState: number;
  readonly rxPowerDbm: number | null;
  readonly txPowerDbm: number | null;
  readonly opticalStatus: 'ok' | 'warning' | 'critical' | 'los' | 'unknown';
  readonly lastDownCause: number;
  readonly lastDownCauseLabel: string;
  readonly onlineDurationSeconds: number;
  readonly lastDownAt: string | null;
  readonly lastUpAt: string | null;
  readonly lineProfile: string;
  readonly serviceProfile: string;
}

const CDATA_SYS_INFO_OID = '1.3.6.1.4.1.17409.2.3.1';
const CDATA_PON_PORT_OID = '1.3.6.1.4.1.17409.2.3.3.1.1';
const CDATA_ONU_BASE_INFO_OID = '1.3.6.1.4.1.17409.2.8.4.1.1';
const CDATA_ONU_FW_INFO_OID = '1.3.6.1.4.1.17409.2.8.4.2.1';
const CDATA_ONU_DDM_OID = '1.3.6.1.4.1.17409.2.8.4.4.1';
const CDATA_ONU_FDB_OID = '1.3.6.1.4.1.17409.2.3.4.7.1';

interface RawVarbind {
  readonly oid: string;
  readonly strValue: string;
  readonly hexValue: string;
  readonly numValue: number | null;
}

function decodePonAndOnuId(rawIndex: number): { ponPort: string; onuId: number } {
  // Index C-Data FD1604E-C1: 21495809 (0x01480001) -> PON 0/1/1, ONU 1
  if (rawIndex > 65535) {
    const slot = (rawIndex >> 24) & 0xff;
    const pon = ((rawIndex >> 16) & 0x0f) || 1;
    const onu = rawIndex & 0xffff;
    if (onu > 0) {
      return { ponPort: `0/${slot || 1}/${pon}`, onuId: onu };
    }
  }
  return { ponPort: '0/1/1', onuId: rawIndex };
}

function decodeGponSerialNumber(hexValue: string, fallbackStr: string): string {
  // Format 8-byte GPON SN: 4 byte ASCII vendor (43494F54 = CIOT) + 4 byte hex serial (16E2E118)
  if (hexValue.length === 16) {
    const vendorHex = hexValue.slice(0, 8);
    const serialHex = hexValue.slice(8);
    const vendorAscii = Buffer.from(vendorHex, 'hex')
      .toString('ascii')
      .replace(/[^\x20-\x7E]/g, '');
    if (vendorAscii.length === 4) {
      return `${vendorAscii}${serialHex}`;
    }
    return hexValue;
  }
  return fallbackStr || hexValue || '-';
}

function classifyRxPower(
  rx: number | null,
  isOnline: boolean,
): 'ok' | 'warning' | 'critical' | 'los' | 'unknown' {
  if (!isOnline) return 'los';
  if (rx === null || !Number.isFinite(rx)) return 'unknown';
  if (rx < -27.0) return 'critical';
  if (rx < -25.0) return 'warning';
  return 'ok';
}

export class CdataSnmpClient {
  constructor(
    private readonly host: string,
    private readonly community: string = 'royalnet_ro',
  ) {}

  async fetchOltAndOnus(): Promise<{
    systemInfo: CdataOltSystemInfo;
    onus: CdataOnuDto[];
  }> {
    const [sysVbs, ponVbs, baseVbs, fwVbs, ddmVbs] = await Promise.all([
      this.walkSubtree(CDATA_SYS_INFO_OID),
      this.walkSubtree(CDATA_PON_PORT_OID),
      this.walkSubtree(CDATA_ONU_BASE_INFO_OID),
      this.walkSubtree(CDATA_ONU_FW_INFO_OID),
      this.walkSubtree(CDATA_ONU_DDM_OID),
    ]);

    // Opsional: ambil info VLAN & Port dari FDB ONU (.2.3.4.7.1)
    let fdbVbs: RawVarbind[] = [];
    try {
      fdbVbs = await this.walkSubtree(CDATA_ONU_FDB_OID, 4000);
    } catch {
      fdbVbs = [];
    }

    // 1. Parse System Info OLT
    let model = 'FD1604E-C1';
    let firmware = '-';
    let serialNumber = '-';
    let uptimeSeconds = 0;

    for (const vb of sysVbs) {
      if (vb.oid.endsWith('.1.2.1.1.2.1') && vb.strValue) model = vb.strValue;
      if (vb.oid.endsWith('.1.3.1.1.8.1.0') && vb.strValue) firmware = vb.strValue;
      if (vb.oid.endsWith('.1.3.1.1.12.1.0') && vb.strValue) serialNumber = vb.strValue;
      if (vb.oid.endsWith('.1.2.1.1.5.1') && vb.numValue !== null) {
        uptimeSeconds = Math.floor(vb.numValue / 100);
      }
    }

    // 2. Hitung Port PON aktif & total
    let totalPonPorts = 0;
    let activePonPorts = 0;
    for (const vb of ponVbs) {
      if (vb.oid.includes('.3.1.1.5.1.0.')) {
        totalPonPorts += 1;
        if (vb.numValue === 1) activePonPorts += 1;
      }
    }

    // 3. Kelompokkan kolom Base ONU (.2.8.4.1.1.<col>.<onuIndex>)
    const baseByIdx = new Map<number, Record<number, RawVarbind>>();
    for (const vb of baseVbs) {
      const parts = vb.oid.split('.');
      const onuIndex = Number(parts[parts.length - 1]);
      const col = Number(parts[parts.length - 2]);
      if (!Number.isFinite(onuIndex) || !Number.isFinite(col)) continue;

      const entry = baseByIdx.get(onuIndex) ?? {};
      entry[col] = vb;
      baseByIdx.set(onuIndex, entry);
    }

    // 4. Kelompokkan Firmware Version (.2.8.4.2.1.2.<onuIndex>)
    const fwByIdx = new Map<number, string>();
    for (const vb of fwVbs) {
      const parts = vb.oid.split('.');
      const onuIndex = Number(parts[parts.length - 1]);
      const col = Number(parts[parts.length - 2]);
      if (col === 2 && Number.isFinite(onuIndex) && vb.strValue) {
        fwByIdx.set(onuIndex, vb.strValue);
      }
    }

    // 5. Kelompokkan Optical DDM (.2.8.4.4.1.<col>.<onuIndex>.0.<ponIndex>)
    // col 4 = Rx Power (0.01 dBm), col 5 = Tx Power (0.01 dBm), col 8 = Temp (0.01 C)
    const ddmByIdx = new Map<
      number,
      { rx: number | null; tx: number | null; tempC: number | null }
    >();
    for (const vb of ddmVbs) {
      const parts = vb.oid.split('.');
      if (parts.length < 4) continue;
      const onuIndex = Number(parts[parts.length - 3]);
      const col = Number(parts[parts.length - 4]);
      if (!Number.isFinite(onuIndex) || !Number.isFinite(col) || vb.numValue === null) continue;

      const prev = ddmByIdx.get(onuIndex) ?? { rx: null, tx: null, tempC: null };
      if (col === 4 && vb.numValue > -5000 && vb.numValue < 1000) {
        prev.rx = Number((vb.numValue / 100).toFixed(2));
      } else if (col === 5 && vb.numValue > -2000 && vb.numValue < 1500) {
        prev.tx = Number((vb.numValue / 100).toFixed(2));
      } else if (col === 8 && vb.numValue > 0 && vb.numValue < 12000) {
        prev.tempC = Number((vb.numValue / 100).toFixed(1));
      }
      ddmByIdx.set(onuIndex, prev);
    }

    // 6. Kelompokkan VLAN & Port FDB (.2.3.4.7.1.<col>.<onuIndex>.1)
    const fdbByIdx = new Map<number, { vlan: string; port: string }>();
    for (const vb of fdbVbs) {
      const parts = vb.oid.split('.');
      if (parts.length < 3) continue;
      const onuIndex = Number(parts[parts.length - 2]);
      const col = Number(parts[parts.length - 3]);
      if (!Number.isFinite(onuIndex) || !Number.isFinite(col)) continue;

      const prev = fdbByIdx.get(onuIndex) ?? { vlan: '-', port: '-' };
      if (col === 4) prev.vlan = vb.strValue;
      if (col === 5) prev.port = vb.strValue;
      fdbByIdx.set(onuIndex, prev);
    }

    // 7. Gabungkan semua atribut per ONU
    const onus: CdataOnuDto[] = [];
    for (const [rawIndex, cols] of baseByIdx.entries()) {
      const { ponPort, onuId } = decodePonAndOnuId(rawIndex);
      const rawName = cols[2]?.strValue || `gpon ${ponPort} onu ${onuId}`;
      const sn = decodeGponSerialNumber(cols[3]?.hexValue || '', cols[3]?.strValue || '');
      const vendor = cols[5]?.strValue || 'CIOT';
      const onuModel = cols[6]?.strValue || 'GM219-S';
      const operState = cols[8]?.numValue ?? 1;
      const isOnline = operState === 1;
      const uptimeSec = cols[12]?.numValue ?? 0;
      const hwVersion = cols[14]?.strValue || '-';
      const swVersion = fwByIdx.get(rawIndex) || '-';

      const ddm = ddmByIdx.get(rawIndex);
      const rxPowerDbm = isOnline ? (ddm?.rx ?? null) : null;
      const txPowerDbm = isOnline ? (ddm?.tx ?? null) : null;
      const opticalStatus = classifyRxPower(rxPowerDbm, isOnline);

      const fdb = fdbByIdx.get(rawIndex);
      const tempLabel = ddm?.tempC !== null && ddm?.tempC !== undefined ? ` • Suhu ${ddm.tempC}°C` : '';
      const desc = fdb
        ? `VLAN ${fdb.vlan} • Port #${fdb.port}${tempLabel}`
        : tempLabel.replace(/^ • /, '');

      onus.push({
        ponPort,
        onuId,
        onuName: rawName,
        description: desc,
        vendor,
        model: onuModel,
        serialNumber: sn,
        swVersion,
        hwVersion,
        status: isOnline ? 'online' : 'los',
        runningState: isOnline ? 1 : 0,
        rxPowerDbm,
        txPowerDbm,
        opticalStatus,
        lastDownCause: isOnline ? 0 : 1,
        lastDownCauseLabel: isOnline ? 'Normal (SNMP DDM)' : 'Offline / LOS (SNMP)',
        onlineDurationSeconds: isOnline ? uptimeSec : 0,
        lastDownAt: null,
        lastUpAt: null,
        lineProfile: fdb ? `VLAN-${fdb.vlan}` : '-',
        serviceProfile: fdb ? `Port-${fdb.port}` : '-',
      });
    }

    return {
      systemInfo: {
        model,
        firmware,
        serialNumber,
        uptimeSeconds,
        activePonPorts,
        totalPonPorts: totalPonPorts || 4,
      },
      onus: onus.sort((a, b) => a.ponPort.localeCompare(b.ponPort) || a.onuId - b.onuId),
    };
  }

  private walkSubtree(baseOid: string, timeoutMs = 8000): Promise<RawVarbind[]> {
    return new Promise((resolve, reject) => {
      const session = snmp.createSession(this.host, this.community, {
        version: snmp.Version2c,
        timeout: timeoutMs,
        retries: 1,
      });

      const results: RawVarbind[] = [];

      session.subtree(
        baseOid,
        15,
        (vbs) => {
          for (const vb of vbs) {
            if (!snmp.isVarbindError(vb) && vb.value != null) {
              const val = vb.value;
              const isBuf = Buffer.isBuffer(val);
              const strValue = isBuf
                ? val.toString('utf8').replace(/[^\x20-\x7E]/g, '').trim()
                : String(val);
              const hexValue = isBuf ? val.toString('hex').toUpperCase() : '';
              const numValue =
                typeof val === 'number'
                  ? val
                  : Number.isFinite(Number(strValue)) && strValue !== ''
                    ? Number(strValue)
                    : null;

              results.push({
                oid: vb.oid,
                strValue,
                hexValue,
                numValue,
              });
            }
          }
        },
        (error) => {
          session.close();
          if (error) {
            reject(
              new AppError(
                ERROR_CODES.VALIDATION_FAILED,
                422,
                `SNMP C-Data (${this.host}) gagal: ${error.message}`,
              ),
            );
          } else {
            resolve(results);
          }
        },
      );
    });
  }
}