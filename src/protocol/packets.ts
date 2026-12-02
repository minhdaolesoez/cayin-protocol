/**
 * Wire packet encoders, parsers, and human-readable frame dissector for Cayin RU3 (`0x4B`).
 *
 * Every HID Output/Input report uses Report ID `0x4B` followed by a 63-byte payload:
 *   payload[0] = 0x80 (READ) | 0x01 (WRITE)
 *   payload[1] = opcode
 *   payload[2] = payload_len (or correlation nonce on short PEQ band reads)
 *   payload[3..] = command-specific data
 */

import { decodeQ30Biquad, encodeQ30Biquad } from './biquad.ts';
import {
  DEFAULT_BAND_FREQS,
  DSP_SAMPLE_RATE,
  ES9069Q_FILTERS,
  EQ_MODE_INFO,
  HID_PAYLOAD_BYTES,
  HID_REPORT_ID,
  HidDirection,
  OPCODE_NAMES,
  Ru3Opcode,
  filterCodeFromName,
  filterNameFromCode,
  type HidDirectionCode,
  type PeqBand,
} from './constants.ts';

export const PEQ_BAND_PAYLOAD_LEN = 33; // 0x21

export function createCommandPayload(
  direction: HidDirectionCode,
  opcode: number,
  body: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const buf = new Uint8Array(HID_PAYLOAD_BYTES);
  buf[0] = direction & 0xff;
  buf[1] = opcode & 0xff;
  buf[2] = Math.min(body.length, HID_PAYLOAD_BYTES - 3) & 0xff;
  if (body.length > 0) {
    buf.set(body.subarray(0, HID_PAYLOAD_BYTES - 3), 3);
  }
  return buf;
}

export function buildReadRegisterPayload(opcode: number): Uint8Array {
  return createCommandPayload(HidDirection.READ, opcode);
}

export function buildWriteBytePayload(opcode: number, value: number): Uint8Array {
  return createCommandPayload(HidDirection.WRITE, opcode, new Uint8Array([value & 0xff]));
}

/**
 * Builds a short correlated PEQ band read request (`[0x80, 0x09, nonce, slot, band, 0x00]`).
 * Verified on RU3 firmware V1.0.3: echoes `nonce`, `slot`, and `band` in response bytes 2..4.
 */
export function buildReadPeqBandPayload(slot: number, bandIndex: number, nonce = 1): Uint8Array {
  const buf = new Uint8Array(HID_PAYLOAD_BYTES);
  buf[0] = HidDirection.READ;
  buf[1] = Ru3Opcode.PEQ_BAND;
  buf[2] = nonce & 0xff;
  buf[3] = slot & 0xff;
  buf[4] = bandIndex & 0xff;
  buf[5] = 0x00;
  return buf;
}

/**
 * Builds a 63-byte `0x09` PEQ band write payload for `slot` (`9` = Custom PEQ, `8` = Custom GEQ),
 * encoding Q30 biquad coefficients AND embedding the per-slot integer preamp (`payload[34]`).
 */
export function buildWritePeqBandPayload(
  slot: number,
  band: PeqBand,
  preampDb = 0,
  sampleRate = DSP_SAMPLE_RATE,
): Uint8Array {
  const effectiveType =
    !band.enabled && (band.filterType === 'LowPass' || band.filterType === 'HighPass')
      ? 'Peak'
      : band.filterType;
  const effectiveGain =
    !band.enabled || effectiveType === 'BYPASS' || effectiveType === 'LowPass' || effectiveType === 'HighPass'
      ? 0
      : band.gain;
  const clampedFreq = Math.min(20_000, Math.max(20, Math.round(band.freq)));
  const clampedQ = Math.min(10, Math.max(0.1, band.q));
  const clampedPreamp = Math.min(16, Math.max(-16, Math.round(preampDb)));

  const q30 = encodeQ30Biquad(effectiveType, clampedFreq, effectiveGain, clampedQ, sampleRate);
  const qWire = Math.round(clampedQ * 256) & 0xffff;
  const gainWire = Math.round((band.enabled ? band.gain : 0) * 256) & 0xffff;
  const typeCode = band.enabled ? filterCodeFromName(effectiveType) : 0;
  const preampWire = clampedPreamp & 0xff;

  const body = new Uint8Array(PEQ_BAND_PAYLOAD_LEN);
  body[0] = slot & 0xff;
  body[1] = band.index & 0xff;
  body[2] = 0;
  body[3] = 0;
  body.set(q30, 4);
  body[24] = clampedFreq & 0xff;
  body[25] = (clampedFreq >> 8) & 0xff;
  body[26] = qWire & 0xff;
  body[27] = (qWire >> 8) & 0xff;
  body[28] = gainWire & 0xff;
  body[29] = (gainWire >> 8) & 0xff;
  body[30] = typeCode & 0xff;
  body[31] = preampWire;
  body[32] = 0x00;

  return createCommandPayload(HidDirection.WRITE, Ru3Opcode.PEQ_BAND, body);
}

export interface ParsedPeqBandPacket {
  nonce: number;
  slot: number;
  band: PeqBand;
  preampDb: number;
  biquad: ReturnType<typeof decodeQ30Biquad>;
}

export function parsePeqBandPayload(payload: Uint8Array): ParsedPeqBandPacket | null {
  if (payload.length < 35 || payload[1] !== Ru3Opcode.PEQ_BAND) {
    return null;
  }
  const nonce = payload[2];
  const slot = payload[3];
  const index = payload[4];
  const rawFreq = payload[27] | (payload[28] << 8);
  const rawQ = payload[29] | (payload[30] << 8);
  let rawGain = payload[31] | (payload[32] << 8);
  if (rawGain >= 0x8000) rawGain -= 0x10000;
  const typeCode = payload[33];
  let preampDb = payload[34];
  if (preampDb >= 0x80) preampDb -= 0x100;

  const biquad = decodeQ30Biquad(payload.subarray(7, 27));
  const fallbackFreq = DEFAULT_BAND_FREQS[index] ?? 1000;

  if (rawFreq === 0 || rawFreq === 0xffff || rawFreq > 24_000 || rawQ === 0 || rawQ === 0xffff) {
    return {
      nonce,
      slot,
      preampDb,
      biquad,
      band: {
        index,
        enabled: true,
        filterType: 'Peak',
        freq: fallbackFreq,
        gain: 0,
        q: 0.71,
      },
    };
  }

  const q = Math.round((rawQ / 256) * 100) / 100;
  const gain = Math.round((rawGain / 256) * 100) / 100;
  const filterType = filterNameFromCode(typeCode);

  return {
    nonce,
    slot,
    preampDb,
    biquad,
    band: {
      index,
      enabled: typeCode !== 0,
      filterType: typeCode === 0 ? 'Peak' : filterType,
      freq: rawFreq,
      gain: typeCode === 0 ? 0 : gain,
      q: q <= 0 ? 0.71 : q,
    },
  };
}

export function buildApplyEqSlotPayload(slot: number): Uint8Array {
  return createCommandPayload(HidDirection.WRITE, Ru3Opcode.APPLY_EQ_SLOT, new Uint8Array([slot & 0xff, 0, 0, 0]));
}

export function buildSaveEqToFlashPayload(): Uint8Array {
  return createCommandPayload(HidDirection.WRITE, Ru3Opcode.SAVE_EQ_TO_FLASH, new Uint8Array(0));
}

/**
 * Encodes channel balance (`-10..+10`, where negative = Left, positive = Right).
 * Left balance uses 4-byte negative little-endian int32 (`[256+bal, 0xff, 0xff, 0xff]`).
 */
export function buildChannelBalanceWritePayload(balance: number): Uint8Array {
  const clamped = Math.min(10, Math.max(-10, Math.round(balance)));
  if (clamped < 0) {
    const raw = (256 + clamped) & 0xff;
    return createCommandPayload(
      HidDirection.WRITE,
      Ru3Opcode.CHANNEL_BALANCE,
      new Uint8Array([raw, 0xff, 0xff, 0xff]),
    );
  }
  return createCommandPayload(HidDirection.WRITE, Ru3Opcode.CHANNEL_BALANCE, new Uint8Array([clamped & 0xff]));
}

export function decodeChannelBalanceByte(raw: number): number {
  if (raw >= 0 && raw <= 10) return raw;
  if (raw >= 246 && raw <= 255) return -(256 - raw);
  return 0;
}

export function encodeScreenBrightnessByte(level: number): number {
  return (Math.min(9, Math.max(1, Math.round(level))) + 1) & 0xff;
}

export function decodeScreenBrightnessByte(raw: number): number {
  return Math.min(9, Math.max(1, raw - 1));
}

export function parseFirmwareVersionPayload(payload: Uint8Array): string {
  if (payload.length < 4 || payload[1] !== Ru3Opcode.FIRMWARE_VERSION) return 'Unknown';
  let out = '';
  for (let i = 3; i < payload.length; i++) {
    if (payload[i] === 0) break;
    if (payload[i] >= 32 && payload[i] < 127) {
      out += String.fromCharCode(payload[i]);
    }
  }
  return out || 'Unknown';
}

export function formatHex(bytes: Uint8Array, maxBytes = 40): string {
  let lastNonZero = bytes.length - 1;
  while (lastNonZero > 4 && bytes[lastNonZero] === 0) {
    lastNonZero--;
  }
  const limit = Math.min(bytes.length, Math.max(lastNonZero + 1, 6), maxBytes);
  const hex = Array.from(bytes.subarray(0, limit))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
  const trailing = bytes.length - limit;
  return trailing > 0 ? `${hex} (+${trailing}B 00)` : hex;
}

export interface DissectedPacket {
  reportIdHex: string;
  direction: 'TX' | 'RX';
  rwLabel: string;
  opcodeHex: string;
  opcodeName: string;
  summary: string;
  hexPreview: string;
}

export function dissectPacket(direction: 'TX' | 'RX', payload: Uint8Array): DissectedPacket {
  const rw = payload[0];
  const opcode = payload[1];
  const rwLabel = rw === HidDirection.READ ? 'READ (0x80)' : rw === HidDirection.WRITE ? 'WRITE (0x01)' : `0x${rw.toString(16)}`;
  const opcodeName = OPCODE_NAMES[opcode] ?? `UNKNOWN_0x${opcode.toString(16).padStart(2, '0')}`;
  const full = new Uint8Array(1 + payload.length);
  full[0] = HID_REPORT_ID;
  full.set(payload, 1);

  let summary = `${rwLabel} ${opcodeName}`;

  if (opcode === Ru3Opcode.FIRMWARE_VERSION && direction === 'RX') {
    summary = `Firmware = "${parseFirmwareVersionPayload(payload)}"`;
  } else if (opcode === Ru3Opcode.PEQ_BAND) {
    if (direction === 'TX' && rw === HidDirection.READ) {
      summary = `Read Slot ${payload[3]} Band ${payload[4]} (nonce=0x${payload[2].toString(16).padStart(2, '0')})`;
    } else {
      const parsed = parsePeqBandPayload(payload);
      if (parsed) {
        const b = parsed.band;
        const sign = b.gain >= 0 ? '+' : '';
        summary = `Slot ${parsed.slot} B${b.index + 1}: ${b.filterType} ${b.freq}Hz ${sign}${b.gain.toFixed(2)}dB Q=${b.q.toFixed(2)} (Preamp ${parsed.preampDb >= 0 ? '+' : ''}${parsed.preampDb}dB)`;
      }
    }
  } else if (opcode === Ru3Opcode.APPLY_EQ_SLOT) {
    summary = `Commit Slot ${payload[3]} -> DSP Active Registers`;
  } else if (opcode === Ru3Opcode.SAVE_EQ_TO_FLASH) {
    summary = `Persist Staged DSP State -> Internal Flash`;
  } else if (opcode === Ru3Opcode.EQ_MODE && (direction === 'RX' || rw === HidDirection.WRITE)) {
    const mode = EQ_MODE_INFO.find((m) => m.value === payload[3]);
    summary = `EQ Mode = ${payload[3]} (${mode?.label ?? 'Unknown'})`;
  } else if (opcode === Ru3Opcode.GAIN_LEVEL && (direction === 'RX' || rw === HidDirection.WRITE)) {
    summary = `Analog Gain = ${payload[3] === 1 ? 'High (1)' : 'Low (0)'}`;
  } else if (opcode === Ru3Opcode.DAC_FILTER && (direction === 'RX' || rw === HidDirection.WRITE)) {
    const flt = ES9069Q_FILTERS.find((f) => f.value === payload[3]);
    summary = `ES9069Q Filter = ${payload[3]} (${flt?.name ?? 'Unknown'})`;
  } else if (opcode === Ru3Opcode.AMP_WORK_MODE && (direction === 'RX' || rw === HidDirection.WRITE)) {
    summary = `Amp Mode = ${payload[3] === 1 ? 'HYP Hyper (1)' : 'STD Standard (0)'}`;
  } else if (opcode === Ru3Opcode.OUTPUT_MODE && (direction === 'RX' || rw === HidDirection.WRITE)) {
    summary = `Output = ${payload[3] === 1 ? 'LO Line Out (1)' : 'PO Phone Out (0)'}`;
  } else if (opcode === Ru3Opcode.VOLUME && (direction === 'RX' || rw === HidDirection.WRITE)) {
    summary = `Hardware Volume = ${payload[3]} / 100`;
  } else if (opcode === Ru3Opcode.CHANNEL_BALANCE && (direction === 'RX' || rw === HidDirection.WRITE)) {
    const bal = decodeChannelBalanceByte(payload[3]);
    summary = `Channel Balance = ${bal === 0 ? 'Center (0)' : bal < 0 ? `L${Math.abs(bal)}` : `R${bal}`}`;
  } else if (opcode === Ru3Opcode.SCREEN_BRIGHTNESS && (direction === 'RX' || rw === HidDirection.WRITE)) {
    summary = `IPS Brightness = Level ${decodeScreenBrightnessByte(payload[3])} (wire=0x${payload[3].toString(16).padStart(2, '0')})`;
  } else if (opcode === Ru3Opcode.SCREEN_AUTO_OFF && (direction === 'RX' || rw === HidDirection.WRITE)) {
    const labels = ['10s', '20s', '30s', '40s', '50s', '60s', 'Never'];
    summary = `IPS Auto-Off = ${labels[payload[3]] ?? payload[3]}`;
  } else if (opcode === Ru3Opcode.THEME && (direction === 'RX' || rw === HidDirection.WRITE)) {
    summary = `IPS Theme = ${payload[3] === 2 ? 'Theme 2 (0x02)' : 'Theme 1 (0x00)'}`;
  } else if (opcode === Ru3Opcode.UAC_VERSION && (direction === 'RX' || rw === HidDirection.WRITE)) {
    summary = `USB Audio Class = ${payload[3] === 0 ? 'UAC 1.0 (2d87:003a)' : 'UAC 2.0 (2d87:003b)'}`;
  }

  return {
    reportIdHex: `0x${HID_REPORT_ID.toString(16).toUpperCase()}`,
    direction,
    rwLabel,
    opcodeHex: `0x${opcode.toString(16).padStart(2, '0').toUpperCase()}`,
    opcodeName,
    summary,
    hexPreview: formatHex(full),
  };
}
