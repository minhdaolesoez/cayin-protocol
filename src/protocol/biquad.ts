/**
 * RBJ Audio EQ Cookbook biquad designer and SPV5068 signed Q30 fixed-point codec.
 *
 * Matches the Cayin RU3 SPV5068 DSP hardware (`0x40000000 == 1.0`, feedback terms negated
 * on the wire: `[b0/a0, b1/a0, b2/a0, -a1/a0, -a2/a0]`) bit-for-bit.
 */

import { DSP_SAMPLE_RATE, type FilterTypeName, type PeqBand } from './constants.ts';

export const Q30_SCALE = 1_073_741_824; // 2^30 = 0x40000000
const INT32_MAX = 2_147_483_647;

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

export function computeBiquadCoeffs(
  filterType: FilterTypeName,
  freq: number,
  gainDb: number,
  q: number,
  sampleRate = DSP_SAMPLE_RATE,
): BiquadCoeffs {
  if (filterType === 'BYPASS') {
    return { b0: 1, b1: 0, b2: 0, a0: 1, a1: 0, a2: 0 };
  }

  const nyquistLimit = sampleRate * 0.4995;
  const clampedFreq = Math.min(Math.max(freq, 1), nyquistLimit);
  const clampedQ = Math.max(0.05, q);
  const w0 = (2 * Math.PI * clampedFreq) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * clampedQ);
  const A = Math.pow(10, gainDb / 40);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (filterType) {
    case 'Peak':
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
      break;
    case 'LowShelf':
      b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    case 'HighShelf':
      b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    case 'LowPass':
      b0 = (1 - cosW0) / 2;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'HighPass':
      b0 = (1 + cosW0) / 2;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a0: 1,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

export function quantizeQ30(value: number): number {
  const rounded = Math.round(value * Q30_SCALE);
  if (!Number.isFinite(rounded) || Math.abs(rounded) > INT32_MAX) {
    throw new Error(`Coefficient ${value.toFixed(4)} exceeds SPV5068 Q30 fixed-point range (±2.0)`);
  }
  return rounded;
}

/**
 * Encodes a biquad into 20 bytes (5x little-endian int32 in Q30) with negated `a1`, `a2`.
 */
export function encodeQ30Biquad(
  filterType: FilterTypeName,
  freq: number,
  gainDb: number,
  q: number,
  sampleRate = DSP_SAMPLE_RATE,
): Uint8Array {
  const c = computeBiquadCoeffs(filterType, freq, gainDb, q, sampleRate);
  const words = [
    quantizeQ30(c.b0),
    quantizeQ30(c.b1),
    quantizeQ30(c.b2),
    quantizeQ30(-c.a1),
    quantizeQ30(-c.a2),
  ];
  const out = new Uint8Array(20);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 5; i++) {
    view.setInt32(i * 4, words[i], true);
  }
  return out;
}

/**
 * Decodes 20 wire bytes (5x little-endian int32 in Q30) back into normalized biquad coefficients.
 */
export function decodeQ30Biquad(bytes: Uint8Array): BiquadCoeffs {
  if (bytes.length < 20) {
    throw new Error('Q30 biquad requires 20 bytes');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, 20);
  const w0 = view.getInt32(0, true) / Q30_SCALE;
  const w1 = view.getInt32(4, true) / Q30_SCALE;
  const w2 = view.getInt32(8, true) / Q30_SCALE;
  const w3 = view.getInt32(12, true) / Q30_SCALE;
  const w4 = view.getInt32(16, true) / Q30_SCALE;
  return {
    b0: w0,
    b1: w1,
    b2: w2,
    a0: 1,
    a1: -w3,
    a2: -w4,
  };
}

/**
 * Evaluates magnitude (in dB) of a biquad at frequency `f` Hz.
 */
export function evaluateBiquadDb(coeffs: BiquadCoeffs, f: number, sampleRate = DSP_SAMPLE_RATE): number {
  const w = (2 * Math.PI * f) / sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = Math.cos(2 * w);
  const sin2W = Math.sin(2 * w);

  const numRe = coeffs.b0 + coeffs.b1 * cosW + coeffs.b2 * cos2W;
  const numIm = -(coeffs.b1 * sinW + coeffs.b2 * sin2W);
  const denRe = coeffs.a0 + coeffs.a1 * cosW + coeffs.a2 * cos2W;
  const denIm = -(coeffs.a1 * sinW + coeffs.a2 * sin2W);

  const numMag = Math.hypot(numRe, numIm);
  const denMag = Math.hypot(denRe, denIm);
  if (denMag < 1e-12 || numMag < 1e-12) return -120;
  return 20 * Math.log10(numMag / denMag);
}

export function evaluateBandResponseDb(band: PeqBand, f: number, sampleRate = DSP_SAMPLE_RATE): number {
  if (!band.enabled || band.filterType === 'BYPASS') return 0;
  const effectiveGain =
    band.filterType === 'LowPass' || band.filterType === 'HighPass' ? 0 : band.gain;
  try {
    const q30 = encodeQ30Biquad(band.filterType, band.freq, effectiveGain, band.q, sampleRate);
    return evaluateBiquadDb(decodeQ30Biquad(q30), f, sampleRate);
  } catch {
    const ideal = computeBiquadCoeffs(band.filterType, band.freq, effectiveGain, band.q, sampleRate);
    return evaluateBiquadDb(ideal, f, sampleRate);
  }
}

export function generateLogFrequencies(count = 256, fMin = 20, fMax = 20_000): number[] {
  const ratio = fMax / fMin;
  return Array.from({ length: count }, (_, i) => fMin * Math.pow(ratio, i / (count - 1)));
}
