import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CayinRu3Client,
  EqMode,
  HID_REPORT_ID,
  Q30_SCALE,
  SimulatedRu3Transport,
  buildChannelBalanceWritePayload,
  buildWritePeqBandPayload,
  decodeChannelBalanceByte,
  decodeQ30Biquad,
  decodeScreenBrightnessByte,
  encodeQ30Biquad,
  encodeScreenBrightnessByte,
  normalizeRu3InputReport,
  parseEqProfileText,
  parsePeqBandPayload,
  selectBestRu3HidDevice,
  serializeToAutoEqTxt,
  serializeToCayinCyeq,
  type HidTransport,
} from '../src/protocol/index.ts';

test('Q30 identity biquad matches SPV5068 hardware 0x40000000 wire bytes', () => {
  const bytes = encodeQ30Biquad('Peak', 1000, 0, 0.75, 96_000);
  assert.equal(bytes.length, 20);
  const view = new DataView(bytes.buffer);
  // b0/a0 == 1.0 -> 0x40000000 (1 << 30)
  assert.equal(view.getInt32(0, true), Q30_SCALE);
  // Feedback terms are negated on the wire: w1 == -w3 and w2 == -w4
  assert.equal(view.getInt32(4, true), -view.getInt32(12, true));
  assert.equal(view.getInt32(8, true), -view.getInt32(16, true));

  const decoded = decodeQ30Biquad(bytes);
  assert.ok(Math.abs(decoded.b0 - 1.0) < 1e-9);
  assert.ok(Math.abs(decoded.b1 - decoded.a1) < 1e-9);
});

test('0x09 PEQ band write packet matches Cayin RU3 Slot 9 wire layout', () => {
  const pkt = buildWritePeqBandPayload(
    9,
    { index: 0, enabled: true, filterType: 'LowShelf', freq: 35, gain: 2.2, q: 0.7 },
    -4,
  );
  assert.equal(pkt.length, 63);
  assert.equal(pkt[0], 0x01); // WRITE
  assert.equal(pkt[1], 0x09); // PEQ_BAND
  assert.equal(pkt[2], 33); // 0x21 payload len
  assert.equal(pkt[3], 9); // Slot 9 = PEQ_CUSTOM
  assert.equal(pkt[4], 0); // Band 0
  // Exact bytes verified on physical RU3 V1.0.3 hardware:
  // c7 65 03 40 06 56 32 80 24 5d ca 3f c4 ac cd 7f df 3f 32 c0 23 00 b3 00 33 02 01 fc
  const expectedTail = '23 00 b3 00 33 02 01 fc';
  const actualTail = Array.from(pkt.subarray(27, 35))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
  assert.equal(actualTail, expectedTail);

  const parsed = parsePeqBandPayload(pkt);
  assert.ok(parsed);
  assert.equal(parsed.slot, 9);
  assert.equal(parsed.preampDb, -4);
  assert.equal(parsed.band.freq, 35);
  assert.equal(parsed.band.gain, 2.2);
  assert.equal(parsed.band.q, 0.7);
  assert.equal(parsed.band.filterType, 'LowShelf');
});

test('Equalizer APO / AutoEQ .txt and Cayin .cyeq roundtrip cleanly', () => {
  const input = `Preamp: -4 dB
Filter 1: ON LSC Fc 35 Hz Gain 2.2 dB Q 0.7
Filter 2: ON PK Fc 250 Hz Gain 1 dB Q 1.2
Filter 3: ON HSC Fc 12000 Hz Gain 1.5 dB Q 0.7`;
  const { profile, warnings } = parseEqProfileText(input);
  assert.equal(warnings.length, 0);
  assert.equal(profile.preamp, -4);
  assert.equal(profile.bands[0].filterType, 'LowShelf');
  assert.equal(profile.bands[2].filterType, 'HighShelf');

  const exportedTxt = serializeToAutoEqTxt(profile);
  assert.match(exportedTxt, /^Preamp: -4 dB/m);
  assert.match(exportedTxt, /Filter 1: ON LSC Fc 35 Hz Gain 2\.2 dB Q 0\.7/);

  const cyeq = serializeToCayinCyeq(profile);
  const fromCyeq = parseEqProfileText(cyeq);
  assert.equal(fromCyeq.profile.preamp, -4);
  assert.equal(fromCyeq.profile.bands[0].freq, 35);
});

test('Channel balance and screen brightness encodings match RU3 firmware', () => {
  const left5 = buildChannelBalanceWritePayload(-5);
  assert.deepEqual(Array.from(left5.subarray(0, 7)), [0x01, 0x16, 0x04, 251, 0xff, 0xff, 0xff]);
  assert.equal(decodeChannelBalanceByte(251), -5);

  const right4 = buildChannelBalanceWritePayload(4);
  assert.deepEqual(Array.from(right4.subarray(0, 4)), [0x01, 0x16, 0x01, 4]);
  assert.equal(decodeChannelBalanceByte(4), 4);

  assert.equal(encodeScreenBrightnessByte(1), 2);
  assert.equal(encodeScreenBrightnessByte(9), 10);
  assert.equal(decodeScreenBrightnessByte(2), 1);
  assert.equal(decodeScreenBrightnessByte(10), 9);
});

test('CayinRu3Client reads and writes PEQ + registers over SimulatedRu3Transport', async () => {
  const client = new CayinRu3Client(new SimulatedRu3Transport());
  const st = await client.readDeviceState();
  assert.equal(st.firmwareVersion, 'V1.0.3');
  assert.equal(st.volume, 49);

  const slot9 = await client.readPeqSlot(EqMode.PEQ_CUSTOM);
  assert.equal(slot9.preamp, -4);
  assert.equal(slot9.bands[0].freq, 35);

  slot9.preamp = -6;
  slot9.bands[0].gain = 3.5;
  const readback = await client.writePeqProfile(slot9, { persistToFlash: false });
  assert.equal(readback.preamp, -6);
  assert.equal(readback.bands[0].gain, 3.5);

  await client.setGainLevel(1);
  assert.equal(await client.readRegisterByte(0x03), 1);
  await client.disconnect();
});

test('WebHID report normalization handles Chromium DataView, Xray DataView, and 64B polyfill frames while ignoring 0x03 keys', () => {
  // 1. Standard Chromium 63B DataView with reportId = 0x4B
  const raw63 = new Uint8Array(63);
  raw63[0] = 0x80;
  raw63[1] = 0x0c;
  raw63[3] = 0x56; // 'V'
  const norm1 = normalizeRu3InputReport(HID_REPORT_ID, new DataView(raw63.buffer));
  assert.ok(norm1);
  assert.equal(norm1.length, 63);
  assert.equal(norm1[0], 0x80);
  assert.equal(norm1[1], 0x0c);
  assert.equal(norm1[3], 0x56);

  // 2. Cross-compartment Firefox Xray-like DataView (getUint8 + byteLength, throwing on .buffer)
  const xrayView = {
    byteLength: 63,
    get buffer(): ArrayBuffer {
      throw new Error('Permission denied to access property "buffer"');
    },
    getUint8(i: number) {
      return raw63[i];
    },
  };
  const norm2 = normalizeRu3InputReport(HID_REPORT_ID, xrayView);
  assert.ok(norm2);
  assert.equal(norm2[0], 0x80);
  assert.equal(norm2[3], 0x56);

  // 3. 64-byte hidraw-prefixed polyfill report (reportId = 0, byte[0] = 0x4B)
  const raw64 = new Uint8Array(64);
  raw64[0] = HID_REPORT_ID;
  raw64.set(raw63, 1);
  const norm3 = normalizeRu3InputReport(0, raw64);
  assert.ok(norm3);
  assert.equal(norm3[0], 0x80);
  assert.equal(norm3[1], 0x0c);

  // 4. Consumer Control volume button report (reportId = 0x03) must be ignored
  assert.equal(normalizeRu3InputReport(0x03, new Uint8Array([0x01, 0x00])), null);
});

test('selectBestRu3HidDevice prefers collection exposing vendor Report ID 0x4B', () => {
  const consumerOnly = {
    vendorId: 0x2d87,
    productId: 0x003b,
    collections: [{ inputReports: [{ reportId: 0x03 }], outputReports: [] }],
  } as unknown as HIDDevice;
  const vendor4B = {
    vendorId: 0x2d87,
    productId: 0x003b,
    collections: [{ inputReports: [{ reportId: 0x4b }], outputReports: [{ reportId: 0x4b }] }],
  } as unknown as HIDDevice;

  assert.equal(selectBestRu3HidDevice([consumerOnly, vendor4B]), vendor4B);
});

test('CayinRu3Client recovers transparently when SPV5068 drops ~25% of HID queries', async () => {
  const inner = new SimulatedRu3Transport();
  let sendCount = 0;
  const flakyTransport: HidTransport = {
    isSimulated: true,
    getDeviceMetadata: () => inner.getDeviceMetadata(),
    clearInputQueue: () => inner.clearInputQueue(),
    close: () => inner.close(),
    async sendReport(reportId, payload) {
      sendCount++;
      // Drop every 3rd READ packet to simulate SPV5068 USB interrupt packet loss
      if (payload[0] === 0x80 && sendCount % 3 === 0) {
        return;
      }
      await inner.sendReport(reportId, payload);
    },
    receiveReport: (timeoutMs) => inner.receiveReport(timeoutMs),
  };

  const client = new CayinRu3Client(flakyTransport);
  const state = await client.readDeviceState();
  assert.equal(state.firmwareVersion, 'V1.0.3');
  assert.equal(state.volume, 49);

  const peq = await client.readPeqSlot(EqMode.PEQ_CUSTOM);
  assert.equal(peq.preamp, -4);
  assert.equal(peq.bands.length, 10);
  assert.equal(peq.bands[0].freq, 35);
  await client.disconnect();
});
