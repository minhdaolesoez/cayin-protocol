/**
 * WebHID transport + cycle-accurate Cayin RU3 (`2d87:003b` V1.0.3) hardware simulator.
 */

import {
  CAYIN_VENDOR_ID,
  DEFAULT_BAND_FREQS,
  EqMode,
  FACTORY_PRESET_GAINS,
  HID_OPEN_SETTLE_MS,
  HID_PAYLOAD_BYTES,
  HID_REPORT_ID,
  HidDirection,
  NUM_EQ_BANDS,
  RU3_PRODUCT_ID_UAC2,
  RU3_SUPPORTED_PRODUCT_IDS,
  Ru3Opcode,
  type PeqBand,
} from './constants.ts';
import { buildWritePeqBandPayload, parsePeqBandPayload } from './packets.ts';

export interface HidTransport {
  readonly isSimulated: boolean;
  getDeviceMetadata(): { vendorId: number; productId: number; productName: string };
  sendReport(reportId: number, payload: Uint8Array): Promise<void>;
  receiveReport(timeoutMs?: number): Promise<Uint8Array>;
  clearInputQueue(): void;
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Extracts bytes safely from `HIDInputReportEvent.data` across both native Chromium
 * `DataView` objects and cross-compartment Firefox WebHID extension wrappers.
 */
export function extractReportBytes(data: unknown): Uint8Array {
  if (!data) return new Uint8Array(0);
  const maybeView = data as DataView;
  if (typeof maybeView.getUint8 === 'function' && typeof maybeView.byteLength === 'number') {
    const out = new Uint8Array(maybeView.byteLength);
    for (let i = 0; i < maybeView.byteLength; i++) {
      out[i] = maybeView.getUint8(i);
    }
    return out;
  }
  if (data instanceof Uint8Array) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (Array.isArray(data)) {
    return Uint8Array.from(data);
  }
  return new Uint8Array(0);
}

/**
 * Normalizes an incoming HID input report into a 63-byte Cayin `0x4B` payload,
 * or returns `null` if the report belongs to another report ID (e.g. `0x03` volume keys).
 */
export function normalizeRu3InputReport(reportId: number | undefined, rawData: unknown): Uint8Array | null {
  const raw = extractReportBytes(rawData);
  if (raw.length === 0) return null;

  let payloadSlice: Uint8Array | null = null;
  if (reportId === HID_REPORT_ID) {
    // Standard WebHID strips the 0x4B report ID byte into `event.reportId` (leaving 63B),
    // while some polyfills may keep the 64B hidraw frame prefixed with 0x4B.
    if (
      raw.length >= HID_PAYLOAD_BYTES + 1 &&
      raw[0] === HID_REPORT_ID &&
      (raw[1] === HidDirection.READ || raw[1] === HidDirection.WRITE)
    ) {
      payloadSlice = raw.subarray(1, 1 + HID_PAYLOAD_BYTES);
    } else {
      payloadSlice = raw.subarray(0, HID_PAYLOAD_BYTES);
    }
  } else if ((reportId === 0 || reportId === undefined) && raw.length >= 4 && raw[0] === HID_REPORT_ID) {
    payloadSlice = raw.subarray(1, 1 + HID_PAYLOAD_BYTES);
  }

  if (!payloadSlice) return null;
  const normalized = new Uint8Array(HID_PAYLOAD_BYTES);
  normalized.set(payloadSlice.subarray(0, HID_PAYLOAD_BYTES));
  return normalized;
}

/**
 * Selects the HID collection interface carrying vendor Report ID `0x4B` (`75`),
 * which matters on platforms (such as Windows) that expose separate `HIDDevice`
 * instances per top-level HID collection.
 */
export function selectBestRu3HidDevice(devices: readonly HIDDevice[]): HIDDevice | null {
  if (!devices || devices.length === 0) return null;
  const withReport4B = devices.find((dev) =>
    Array.isArray(dev.collections) &&
    dev.collections.some(
      (col) =>
        col.outputReports?.some((r) => r.reportId === HID_REPORT_ID) ||
        col.inputReports?.some((r) => r.reportId === HID_REPORT_ID),
    ),
  );
  if (withReport4B) return withReport4B;

  const exactPid = devices.find((dev) =>
    (RU3_SUPPORTED_PRODUCT_IDS as readonly number[]).includes(Number(dev.productId)),
  );
  return exactPid ?? devices[0];
}

function formatOpenError(err: unknown): Error {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  if (
    name === 'NotAllowedError' ||
    name === 'SecurityError' ||
    /denied|access|open|permission/i.test(rawMsg)
  ) {
    return new Error(
      `Failed to open Cayin RU3 USB HID interface (${rawMsg}). Ensure no other browser tab or desktop app is holding the device, and on Linux ensure udev rule 69-cayin-ru3.rules (TAG+="uaccess") is installed.`,
    );
  }
  return err instanceof Error ? err : new Error(rawMsg);
}

export class WebHidRu3Transport implements HidTransport {
  readonly isSimulated = false;
  private device: HIDDevice;
  private queue: Uint8Array[] = [];
  private waiters: Array<{ resolve: (data: Uint8Array) => void; reject: (err: Error) => void }> = [];
  private boundInputHandler: (event: HIDInputReportEvent) => void;
  private boundDisconnectHandler: (event: HIDConnectionEvent) => void;
  private onDisconnect?: () => void;
  private closed = false;

  constructor(device: HIDDevice, onDisconnect?: () => void) {
    this.device = device;
    this.onDisconnect = onDisconnect;

    this.boundInputHandler = (event: HIDInputReportEvent) => {
      const copy = normalizeRu3InputReport(event.reportId, event.data);
      if (!copy) return;
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter.resolve(copy);
      } else {
        if (this.queue.length >= 64) this.queue.shift();
        this.queue.push(copy);
      }
    };

    this.boundDisconnectHandler = (event: HIDConnectionEvent) => {
      if (event.device === this.device && !this.closed) {
        this.closed = true;
        this.detachListeners();
        for (const w of this.waiters.splice(0)) {
          w.reject(new Error('Cayin RU3 USB device was disconnected.'));
        }
        this.onDisconnect?.();
      }
    };
  }

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && Boolean(navigator.hid);
  }

  /**
   * Must be invoked directly from a user click handler with NO preceding `await`
   * so transient user activation is preserved across all browsers.
   */
  static async promptForDevice(): Promise<HIDDevice> {
    if (!WebHidRu3Transport.isSupported()) {
      throw new Error(
        'WebHID API is not available in this browser. Open in Chrome, Edge, Brave, or Chromium (or Firefox with the WebHID extension) over HTTPS or localhost.',
      );
    }
    const devices = await navigator.hid.requestDevice({
      filters: [{ vendorId: CAYIN_VENDOR_ID }],
    });
    const chosen = selectBestRu3HidDevice(devices);
    if (!chosen) {
      throw new Error('No Cayin RU3 device selected.');
    }
    return chosen;
  }

  static async openDevice(
    dev: HIDDevice,
    options: { onDisconnect?: () => void; settleMs?: number } = {},
  ): Promise<WebHidRu3Transport> {
    try {
      if (!dev.opened) {
        await dev.open();
      }
    } catch (err) {
      throw formatOpenError(err);
    }
    const transport = new WebHidRu3Transport(dev, options.onDisconnect);
    transport.attachListeners();
    const settleMs = options.settleMs ?? HID_OPEN_SETTLE_MS;
    if (settleMs > 0) {
      await sleep(settleMs);
    }
    transport.clearInputQueue();
    return transport;
  }

  static async requestAndOpen(options: {
    beforeOpen?: (dev: HIDDevice) => Promise<void>;
    onDisconnect?: () => void;
  } = {}): Promise<WebHidRu3Transport> {
    const dev = await WebHidRu3Transport.promptForDevice();
    if (options.beforeOpen) {
      await options.beforeOpen(dev);
    }
    return WebHidRu3Transport.openDevice(dev, { onDisconnect: options.onDisconnect });
  }

  static async tryAutoReconnect(options: {
    onDisconnect?: () => void;
  } = {}): Promise<WebHidRu3Transport | null> {
    if (!WebHidRu3Transport.isSupported()) return null;
    try {
      const devices = await navigator.hid.getDevices();
      const candidates = devices.filter(
        (d) =>
          Number(d.vendorId) === CAYIN_VENDOR_ID &&
          (RU3_SUPPORTED_PRODUCT_IDS as readonly number[]).includes(Number(d.productId)),
      );
      const match = selectBestRu3HidDevice(candidates);
      if (!match) return null;
      return await WebHidRu3Transport.openDevice(match, { onDisconnect: options.onDisconnect });
    } catch {
      return null;
    }
  }

  get underlyingDevice(): HIDDevice {
    return this.device;
  }

  private attachListeners(): void {
    this.device.addEventListener('inputreport', this.boundInputHandler);
    navigator.hid?.addEventListener('disconnect', this.boundDisconnectHandler);
  }

  private detachListeners(): void {
    try {
      this.device.removeEventListener('inputreport', this.boundInputHandler);
    } catch {
      // Ignore if device already vanished
    }
    try {
      navigator.hid?.removeEventListener('disconnect', this.boundDisconnectHandler);
    } catch {
      // Ignore
    }
  }

  getDeviceMetadata(): { vendorId: number; productId: number; productName: string } {
    return {
      vendorId: this.device.vendorId,
      productId: this.device.productId,
      productName: this.device.productName || 'Cayin RU3 (U2)',
    };
  }

  clearInputQueue(): void {
    this.queue.length = 0;
  }

  async sendReport(reportId: number, payload: Uint8Array): Promise<void> {
    if (this.closed || !this.device.opened) {
      throw new Error('Cayin RU3 HID connection is closed. Click "Connect Cayin RU3 (WebHID)" to reconnect.');
    }
    const normalized = new Uint8Array(HID_PAYLOAD_BYTES);
    normalized.set(payload.subarray(0, HID_PAYLOAD_BYTES));
    await this.device.sendReport(reportId, normalized);
  }

  async receiveReport(timeoutMs = 1000): Promise<Uint8Array> {
    const queued = this.queue.shift();
    if (queued) return queued;

    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === wrappedResolve);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error(`HID response timeout after ${timeoutMs} ms`));
      }, timeoutMs);

      const wrappedResolve = (data: Uint8Array) => {
        clearTimeout(timer);
        resolve(data);
      };
      const wrappedReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
      this.waiters.push({ resolve: wrappedResolve, reject: wrappedReject });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.detachListeners();
    for (const w of this.waiters.splice(0)) {
      w.reject(new Error('Transport closed'));
    }
    if (this.device.opened) {
      try {
        await this.device.close();
      } catch {
        // Ignore close errors on already-removed USB devices
      }
    }
  }
}

/**
 * Stateful hardware emulator modeled directly from a physical Cayin RU3 (`2d87:003b`, FW `V1.0.3`).
 */
export class SimulatedRu3Transport implements HidTransport {
  readonly isSimulated = true;
  private queue: Uint8Array[] = [];
  private regs = new Map<number, number>([
    [Ru3Opcode.SET_ADC_GAIN_OFFSET, 0x00],
    [Ru3Opcode.GAIN_LEVEL, 0x00], // Low Gain
    [Ru3Opcode.DAC_FILTER, 0x02], // Linear Phase Fast Roll-Off
    [Ru3Opcode.CHANNEL_BALANCE, 0x00], // Center
    [Ru3Opcode.EQ_MODE, EqMode.PEQ_CUSTOM],
    [Ru3Opcode.AMP_WORK_MODE, 0x01], // Hyper Mode
    [Ru3Opcode.UAC_VERSION, 0x01], // UAC 2.0
    [Ru3Opcode.SCREEN_BRIGHTNESS, 0x05], // Level 4 (wire 5)
    [Ru3Opcode.SCREEN_AUTO_OFF, 0x02], // 30s
    [Ru3Opcode.STATUS_21, 0x00],
    [Ru3Opcode.OUTPUT_MODE, 0x00], // PO
    [Ru3Opcode.VOLUME, 49], // 0x31 captured from real RU3
    [Ru3Opcode.THEME, 0x00],
  ]);

  private slots = new Map<number, Uint8Array[]>();

  constructor() {
    // Initialize factory presets 0..6
    const presetPreamps = [-4, -1, -3, -3, -3, -8, -5];
    for (let slot = 0; slot <= 6; slot++) {
      const gains = FACTORY_PRESET_GAINS[slot + 1] ?? FACTORY_PRESET_GAINS[0];
      const bands = DEFAULT_BAND_FREQS.map((freq, index) =>
        buildWritePeqBandPayload(
          slot,
          { index, enabled: true, filterType: 'Peak', freq, gain: gains[index] ?? 0, q: 0.71 },
          presetPreamps[slot] ?? 0,
        ),
      );
      this.slots.set(slot, bands);
    }

    // Slot 8: Custom GEQ flat
    this.slots.set(
      8,
      DEFAULT_BAND_FREQS.map((freq, index) =>
        buildWritePeqBandPayload(8, { index, enabled: true, filterType: 'Peak', freq, gain: 0, q: 1.4 }, 0),
      ),
    );

    // Slot 9: Custom PEQ with realistic audiophile tuning curve
    const demoBands: PeqBand[] = [
      { index: 0, enabled: true, filterType: 'LowShelf', freq: 35, gain: 2.2, q: 0.7 },
      { index: 1, enabled: true, filterType: 'LowShelf', freq: 80, gain: 1.2, q: 1.1 },
      { index: 2, enabled: true, filterType: 'Peak', freq: 250, gain: 1.0, q: 1.2 },
      { index: 3, enabled: true, filterType: 'Peak', freq: 650, gain: -0.8, q: 1.4 },
      { index: 4, enabled: true, filterType: 'Peak', freq: 1800, gain: 0.8, q: 1.6 },
      { index: 5, enabled: true, filterType: 'Peak', freq: 3200, gain: -1.2, q: 2.0 },
      { index: 6, enabled: true, filterType: 'Peak', freq: 4800, gain: 1.0, q: 2.2 },
      { index: 7, enabled: true, filterType: 'Peak', freq: 6300, gain: -2.5, q: 3.0 },
      { index: 8, enabled: true, filterType: 'Peak', freq: 8500, gain: -1.8, q: 2.8 },
      { index: 9, enabled: true, filterType: 'HighShelf', freq: 12000, gain: 1.5, q: 0.7 },
    ];
    this.slots.set(
      9,
      demoBands.map((b) => buildWritePeqBandPayload(9, b, -4)),
    );
  }

  getDeviceMetadata(): { vendorId: number; productId: number; productName: string } {
    return {
      vendorId: CAYIN_VENDOR_ID,
      productId: RU3_PRODUCT_ID_UAC2,
      productName: 'Cayin RU3 (U2) [Simulated V1.0.3]',
    };
  }

  clearInputQueue(): void {
    this.queue.length = 0;
  }

  async sendReport(_reportId: number, payload: Uint8Array): Promise<void> {
    const rw = payload[0];
    const opcode = payload[1];

    if (rw === HidDirection.WRITE) {
      if (opcode === Ru3Opcode.PEQ_BAND) {
        const parsed = parsePeqBandPayload(payload);
        if (parsed && parsed.band.index >= 0 && parsed.band.index < NUM_EQ_BANDS) {
          let arr = this.slots.get(parsed.slot);
          if (!arr) {
            arr = Array.from({ length: NUM_EQ_BANDS }, () => new Uint8Array(HID_PAYLOAD_BYTES));
            this.slots.set(parsed.slot, arr);
          }
          const copy = new Uint8Array(HID_PAYLOAD_BYTES);
          copy.set(payload.subarray(0, HID_PAYLOAD_BYTES));
          arr[parsed.band.index] = copy;
          // Mirror slot preamp across all bands in that slot just like SPV5068 RAM
          for (const frame of arr) {
            frame[34] = payload[34];
          }
        }
      } else if (opcode === Ru3Opcode.RESTORE_FACTORY) {
        this.regs.set(Ru3Opcode.DAC_FILTER, 0x02);
        this.regs.set(Ru3Opcode.CHANNEL_BALANCE, 0x00);
        this.regs.set(Ru3Opcode.EQ_MODE, EqMode.OFF);
        this.regs.set(Ru3Opcode.AMP_WORK_MODE, 0x00);
      } else if (
        opcode !== Ru3Opcode.APPLY_EQ_SLOT &&
        opcode !== Ru3Opcode.SAVE_EQ_TO_FLASH
      ) {
        this.regs.set(opcode, payload[3]);
      }
      return;
    }

    if (rw === HidDirection.READ) {
      const resp = new Uint8Array(HID_PAYLOAD_BYTES);
      resp[0] = HidDirection.READ;
      resp[1] = opcode;
      resp[2] = payload[2];

      if (opcode === Ru3Opcode.FIRMWARE_VERSION) {
        const ver = 'V1.0.3';
        for (let i = 0; i < ver.length; i++) resp[3 + i] = ver.charCodeAt(i);
        this.queue.push(resp);
      } else if (opcode === Ru3Opcode.PEQ_BAND) {
        const slot = payload[3];
        const band = payload[4];
        const slotArr = this.slots.get(slot) ?? this.slots.get(9)!;
        const stored = slotArr[band] ?? slotArr[0];
        resp.set(stored);
        resp[0] = HidDirection.READ;
        resp[1] = Ru3Opcode.PEQ_BAND;
        resp[2] = payload[2]; // Echo correlation nonce!
        resp[3] = slot;
        resp[4] = band;
        this.queue.push(resp);
      } else if (this.regs.has(opcode)) {
        resp[3] = this.regs.get(opcode)! & 0xff;
        this.queue.push(resp);
      }
    }
  }

  async receiveReport(timeoutMs = 500): Promise<Uint8Array> {
    await sleep(2);
    const next = this.queue.shift();
    if (!next) {
      throw new Error(`Simulated RU3: no reply for command (timeout ${timeoutMs} ms)`);
    }
    return next;
  }

  async close(): Promise<void> {
    this.queue.length = 0;
  }
}
