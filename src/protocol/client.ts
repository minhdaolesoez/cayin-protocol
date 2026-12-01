/**
 * High-level Cayin RU3 client with live packet telemetry hooks and SPV5068 retry recovery.
 */

import {
  DEFAULT_BAND_FREQS,
  EqMode,
  FLASH_SETTLE_MS,
  HID_INTERVAL_MS,
  HID_REPORT_ID,
  HidDirection,
  NUM_EQ_BANDS,
  Ru3Opcode,
  type EqModeValue,
  type PeqBand,
  type PeqProfile,
  type Ru3DeviceState,
} from './constants.ts';
import {
  buildApplyEqSlotPayload,
  buildChannelBalanceWritePayload,
  buildReadPeqBandPayload,
  buildReadRegisterPayload,
  buildSaveEqToFlashPayload,
  buildWriteBytePayload,
  buildWritePeqBandPayload,
  createCommandPayload,
  decodeChannelBalanceByte,
  decodeScreenBrightnessByte,
  dissectPacket,
  encodeScreenBrightnessByte,
  parseFirmwareVersionPayload,
  parsePeqBandPayload,
  type DissectedPacket,
} from './packets.ts';
import type { HidTransport } from './transport.ts';

export interface PacketLogEntry extends DissectedPacket {
  id: number;
  timestamp: string;
  rawPayload: Uint8Array;
}

export type PacketListener = (entry: PacketLogEntry) => void;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class CayinRu3Client {
  private transport: HidTransport;
  private nonce = 1;
  private logId = 0;
  private listeners = new Set<PacketListener>();
  private mutex: Promise<void> = Promise.resolve();

  constructor(transport: HidTransport) {
    this.transport = transport;
  }

  get isSimulated(): boolean {
    return this.transport.isSimulated;
  }

  getDeviceMetadata(): { vendorId: number; productId: number; productName: string } {
    return this.transport.getDeviceMetadata();
  }

  private get commandGapMs(): number {
    return this.transport.isSimulated ? 2 : HID_INTERVAL_MS;
  }

  onPacket(listener: PacketListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitPacket(direction: 'TX' | 'RX', payload: Uint8Array): void {
    if (this.listeners.size === 0) return;
    const now = new Date();
    const timestamp = `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`;
    const entry: PacketLogEntry = {
      id: ++this.logId,
      timestamp,
      rawPayload: new Uint8Array(payload),
      ...dissectPacket(direction, payload),
    };
    for (const listener of this.listeners) {
      listener(entry);
    }
  }

  private async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.mutex;
    let release!: () => void;
    this.mutex = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private nextNonce(): number {
    this.nonce = ((this.nonce + 1) & 0xff) || 1;
    return this.nonce;
  }

  private async writePayload(payload: Uint8Array): Promise<void> {
    this.emitPacket('TX', payload);
    await this.transport.sendReport(HID_REPORT_ID, payload);
  }

  private async queryPayload(
    payload: Uint8Array,
    matchFn: (rx: Uint8Array) => boolean,
    timeoutMs = 450,
  ): Promise<Uint8Array> {
    this.transport.clearInputQueue();
    await this.writePayload(payload);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const remaining = Math.max(50, deadline - Date.now());
      const rx = await this.transport.receiveReport(remaining);
      this.emitPacket('RX', rx);
      if (matchFn(rx)) {
        return rx;
      }
    }
    throw new Error(`No matching response for opcode 0x${payload[1].toString(16).padStart(2, '0')}`);
  }

  /**
   * SPV5068 USB bridge hardware occasionally drops ~1 in 10 interrupt requests;
   * retrying up to 3 times recovers cleanly without failing device initialization.
   */
  private async queryWithRetry(
    buildRequest: () => Uint8Array,
    matchFn: (rx: Uint8Array, req: Uint8Array) => boolean,
    attempts = 3,
    perAttemptTimeoutMs = 400,
  ): Promise<Uint8Array> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const req = buildRequest();
      try {
        return await this.queryPayload(req, (rx) => matchFn(rx, req), perAttemptTimeoutMs);
      } catch (err) {
        lastError = err;
        // Abort immediately if the underlying WebHID handle was closed/unplugged
        if (err instanceof Error && /closed|disconnected/i.test(err.message)) {
          throw err;
        }
        if (attempt < attempts - 1) {
          await sleep(this.transport.isSimulated ? 2 : 35);
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async readRegisterByte(opcode: number, fallback = 0): Promise<number> {
    return this.runExclusive(async () => {
      try {
        const rx = await this.queryWithRetry(
          () => buildReadRegisterPayload(opcode),
          (data) => data[0] === HidDirection.READ && data[1] === opcode,
          3,
          350,
        );
        return rx[3];
      } catch (err) {
        if (err instanceof Error && /closed|disconnected/i.test(err.message)) {
          throw err;
        }
        return fallback;
      }
    });
  }

  async readFirmwareVersion(): Promise<string> {
    return this.runExclusive(async () => {
      const rx = await this.queryWithRetry(
        () => buildReadRegisterPayload(Ru3Opcode.FIRMWARE_VERSION),
        (data) => data[0] === HidDirection.READ && data[1] === Ru3Opcode.FIRMWARE_VERSION,
        3,
        500,
      );
      return parseFirmwareVersionPayload(rx);
    });
  }

  async readDeviceState(): Promise<Ru3DeviceState> {
    const meta = this.transport.getDeviceMetadata();
    const gap = this.commandGapMs;

    let firmwareVersion = 'V1.0.3';
    try {
      firmwareVersion = await this.readFirmwareVersion();
    } catch (err) {
      if (err instanceof Error && /closed|disconnected/i.test(err.message)) {
        throw err;
      }
    }

    await sleep(gap);
    const eqModeRaw = await this.readRegisterByte(Ru3Opcode.EQ_MODE, 0);
    await sleep(gap);
    const uacRaw = await this.readRegisterByte(Ru3Opcode.UAC_VERSION, 1);
    await sleep(gap);
    const dacFilter = await this.readRegisterByte(Ru3Opcode.DAC_FILTER, 2);
    await sleep(gap);
    const gainRaw = await this.readRegisterByte(Ru3Opcode.GAIN_LEVEL, 0);
    await sleep(gap);
    const volume = await this.readRegisterByte(Ru3Opcode.VOLUME, 50);
    await sleep(gap);
    const brightRaw = await this.readRegisterByte(Ru3Opcode.SCREEN_BRIGHTNESS, 5);
    await sleep(gap);
    const autoOff = await this.readRegisterByte(Ru3Opcode.SCREEN_AUTO_OFF, 2);
    await sleep(gap);
    const outputRaw = await this.readRegisterByte(Ru3Opcode.OUTPUT_MODE, 0);
    await sleep(gap);
    const themeRaw = await this.readRegisterByte(Ru3Opcode.THEME, 0);
    await sleep(gap);
    const balRaw = await this.readRegisterByte(Ru3Opcode.CHANNEL_BALANCE, 0);

    return {
      connected: true,
      simulated: this.transport.isSimulated,
      productName: meta.productName,
      vendorId: meta.vendorId,
      productId: meta.productId,
      firmwareVersion,
      eqMode: (eqModeRaw >= 0 && eqModeRaw <= 9 ? eqModeRaw : 0) as EqModeValue,
      uacVersion: uacRaw === 0 ? 0 : 1,
      dacFilter: Math.min(7, Math.max(0, dacFilter)),
      gainLevel: gainRaw === 1 ? 1 : 0,
      workMode: 0, // Firmware V1.0.3 treats 0x1D as write-only
      outputMode: outputRaw === 1 ? 1 : 0,
      channelBalance: decodeChannelBalanceByte(balRaw),
      volume: Math.min(100, Math.max(0, volume)),
      screenBrightness: decodeScreenBrightnessByte(brightRaw),
      screenAutoOff: Math.min(6, Math.max(0, autoOff)),
      theme: themeRaw === 2 ? 2 : 0,
    };
  }

  async readPeqSlot(slot: number = EqMode.PEQ_CUSTOM): Promise<PeqProfile> {
    return this.runExclusive(async () => {
      const bands: PeqBand[] = [];
      let preamp = 0;
      const gap = this.commandGapMs;

      for (let idx = 0; idx < NUM_EQ_BANDS; idx++) {
        let parsed = null;
        try {
          const rx = await this.queryWithRetry(
            () => buildReadPeqBandPayload(slot, idx, this.nextNonce()),
            (data, req) =>
              data[0] === HidDirection.READ &&
              data[1] === Ru3Opcode.PEQ_BAND &&
              data[2] === req[2] &&
              data[3] === slot &&
              data[4] === idx,
            4,
            400,
          );
          parsed = parsePeqBandPayload(rx);
        } catch (err) {
          if (err instanceof Error && /closed|disconnected/i.test(err.message)) {
            throw err;
          }
        }

        if (parsed) {
          if (idx === 0) preamp = parsed.preampDb;
          bands.push(parsed.band);
        } else {
          bands.push({
            index: idx,
            enabled: true,
            filterType: 'Peak',
            freq: DEFAULT_BAND_FREQS[idx],
            gain: 0,
            q: 0.71,
          });
        }
        if (idx < NUM_EQ_BANDS - 1) await sleep(gap);
      }

      return { preamp, bands };
    });
  }

  /**
   * Writes 10 bands + per-slot integer preamp to `slot` (`9` = Custom PEQ) and applies to DSP RAM.
   * When `persistToFlash` is true, also issues `0x01` (`SAVE_EQ_TO_FLASH`) and verifies readback.
   */
  async writePeqProfile(
    profile: PeqProfile,
    options: { slot?: number; persistToFlash?: boolean; activateSlot?: boolean } = {},
  ): Promise<PeqProfile> {
    const slot = options.slot ?? EqMode.PEQ_CUSTOM;
    const persistToFlash = options.persistToFlash ?? false;
    const activateSlot = options.activateSlot ?? true;
    const gap = this.commandGapMs;

    await this.runExclusive(async () => {
      for (let i = 0; i < NUM_EQ_BANDS; i++) {
        const band = profile.bands[i] ?? {
          index: i,
          enabled: true,
          filterType: 'Peak',
          freq: DEFAULT_BAND_FREQS[i],
          gain: 0,
          q: 0.71,
        };
        const pkt = buildWritePeqBandPayload(slot, { ...band, index: i }, profile.preamp);
        await this.writePayload(pkt);
        await sleep(gap);
      }

      await this.writePayload(buildApplyEqSlotPayload(slot));
      await sleep(this.transport.isSimulated ? 2 : 30);

      if (activateSlot && (slot === EqMode.PEQ_CUSTOM || slot === EqMode.GEQ_CUSTOM)) {
        await this.writePayload(buildWriteBytePayload(Ru3Opcode.EQ_MODE, slot));
        await sleep(this.transport.isSimulated ? 2 : 30);
      }

      if (persistToFlash) {
        await this.writePayload(buildSaveEqToFlashPayload());
        await sleep(this.transport.isSimulated ? 5 : FLASH_SETTLE_MS);
      }
    });

    return this.readPeqSlot(slot);
  }

  async setEqMode(mode: EqModeValue): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.EQ_MODE, mode));
      await sleep(this.commandGapMs);
    });
  }

  async setDacFilter(filterIndex: number): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.DAC_FILTER, filterIndex & 0x07));
      await sleep(this.commandGapMs);
    });
  }

  async setGainLevel(highGain: 0 | 1): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.GAIN_LEVEL, highGain));
      await sleep(this.commandGapMs);
    });
  }

  async setWorkMode(hyperMode: 0 | 1): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.AMP_WORK_MODE, hyperMode));
      await sleep(this.commandGapMs);
    });
  }

  async setOutputMode(lineOut: 0 | 1): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.OUTPUT_MODE, lineOut));
      await sleep(this.commandGapMs);
    });
  }

  async setChannelBalance(balance: number): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildChannelBalanceWritePayload(balance));
      await sleep(this.commandGapMs);
    });
  }

  async setVolume(volume: number): Promise<void> {
    await this.runExclusive(async () => {
      const clamped = Math.min(100, Math.max(0, Math.round(volume)));
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.VOLUME, clamped));
      await sleep(this.commandGapMs);
    });
  }

  async setScreenBrightness(level: number): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(
        buildWriteBytePayload(Ru3Opcode.SCREEN_BRIGHTNESS, encodeScreenBrightnessByte(level)),
      );
      await sleep(this.commandGapMs);
    });
  }

  async setScreenAutoOff(code: number): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.SCREEN_AUTO_OFF, Math.min(6, Math.max(0, code))));
      await sleep(this.commandGapMs);
    });
  }

  async setTheme(theme: 0 | 2): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.THEME, theme));
      await sleep(this.commandGapMs);
    });
  }

  async setUacVersion(uac: 0 | 1): Promise<void> {
    await this.runExclusive(async () => {
      await this.writePayload(buildWriteBytePayload(Ru3Opcode.UAC_VERSION, uac));
    });
  }

  async sendRawCommand(
    direction: typeof HidDirection.READ | typeof HidDirection.WRITE,
    opcode: number,
    bodyBytes: Uint8Array,
  ): Promise<Uint8Array | null> {
    return this.runExclusive(async () => {
      const pkt = createCommandPayload(direction, opcode, bodyBytes);
      if (direction === HidDirection.READ) {
        return this.queryWithRetry(
          () => pkt,
          (rx) => rx[0] === HidDirection.READ && rx[1] === opcode,
          2,
          600,
        );
      }
      await this.writePayload(pkt);
      return null;
    });
  }

  async disconnect(): Promise<void> {
    await this.transport.close();
  }
}
