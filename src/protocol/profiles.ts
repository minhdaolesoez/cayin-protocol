/**
 * Bidirectional EQ profile parser & serializer compatible with:
 * 1. Equalizer APO / AutoEQ / Squiglink `.txt`
 * 2. Official Cayin Control `.cyeq` JSON
 */

import {
  DEFAULT_BAND_FREQS,
  FILTER_TYPES,
  NUM_EQ_BANDS,
  type FilterTypeName,
  type PeqBand,
  type PeqProfile,
} from './constants.ts';

export function createFlatProfile(): PeqProfile {
  return {
    preamp: 0,
    bands: DEFAULT_BAND_FREQS.map((freq, index) => ({
      index,
      enabled: true,
      filterType: 'Peak',
      freq,
      gain: 0,
      q: 0.71,
    })),
  };
}

function parseFilterToken(raw: string): FilterTypeName {
  const token = raw.trim().toUpperCase();
  if (token === 'LS' || token === 'LSC' || token === 'LSQ' || token === 'LOWSHELF') return 'LowShelf';
  if (token === 'HS' || token === 'HSC' || token === 'HSQ' || token === 'HIGHSHELF') return 'HighShelf';
  if (token === 'LP' || token === 'LPF' || token === 'LPQ' || token === 'LOWPASS') return 'LowPass';
  if (token === 'HP' || token === 'HPF' || token === 'HPQ' || token === 'HIGHPASS') return 'HighPass';
  if (token === 'BYPASS' || token === 'NONE') return 'BYPASS';
  return 'Peak';
}

/**
 * Parses Equalizer APO / AutoEQ / Squiglink `.txt` OR Cayin `.cyeq` JSON.
 */
export function parseEqProfileText(input: string): { profile: PeqProfile; warnings: string[] } {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Profile text is empty');
  }

  if (trimmed.startsWith('{')) {
    type JsonBand = {
      type?: string;
      filter_type?: string;
      f?: number;
      freq?: number;
      gain?: number;
      q?: number;
      enabled?: boolean;
    };
    const parsed = JSON.parse(trimmed) as {
      preamp?: number;
      global_gain?: number;
      bands?: JsonBand[];
      filters?: JsonBand[];
    };
    const rawBands = parsed.bands ?? parsed.filters;
    if (!Array.isArray(rawBands)) {
      throw new Error('JSON profile does not contain a bands or filters array');
    }
    const base = createFlatProfile();
    const warnings: string[] = [];
    const rawPreamp = Number(parsed.preamp ?? parsed.global_gain ?? 0);
    base.preamp = Math.min(16, Math.max(-16, Math.round(Number.isFinite(rawPreamp) ? rawPreamp : 0)));
    if (Math.abs(rawPreamp - base.preamp) > 0.01) {
      warnings.push(`Preamp rounded from ${rawPreamp} dB to integer ${base.preamp} dB for RU3 hardware.`);
    }
    rawBands.slice(0, NUM_EQ_BANDS).forEach((b, idx) => {
      const filterType = parseFilterToken(String(b.type ?? b.filter_type ?? 'PK'));
      const freq = Math.min(20_000, Math.max(20, Math.round(Number(b.f ?? b.freq ?? DEFAULT_BAND_FREQS[idx]))));
      const gain = Math.min(16, Math.max(-16, Number(Number(b.gain ?? 0).toFixed(2))));
      const q = Math.min(10, Math.max(0.1, Number(Number(b.q ?? 0.71).toFixed(2))));
      base.bands[idx] = {
        index: idx,
        enabled: b.enabled !== false && filterType !== 'BYPASS',
        filterType: filterType === 'BYPASS' ? 'Peak' : filterType,
        freq,
        gain: filterType === 'BYPASS' ? 0 : gain,
        q,
      };
    });
    return { profile: base, warnings };
  }

  const warnings: string[] = [];
  let preamp = 0;
  const parsedBands: PeqBand[] = [];

  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const preampMatch = line.match(/^Preamp:\s*([+-]?\d+(?:[.,]\d+)?)\s*dB/i);
    if (preampMatch) {
      const val = parseFloat(preampMatch[1].replace(',', '.'));
      if (Number.isFinite(val)) {
        const rounded = Math.min(16, Math.max(-16, Math.round(val)));
        if (Math.abs(val - rounded) > 0.01) {
          warnings.push(`Preamp ${val} dB rounded to ${rounded} dB (RU3 hardware integer preamp).`);
        }
        preamp = rounded;
      }
      continue;
    }

    const geqMatch = line.match(/^GraphicEQ:\s*(.+)$/i);
    if (geqMatch) {
      const pairs = geqMatch[1].split(';').map((s) => s.trim()).filter(Boolean);
      pairs.slice(0, NUM_EQ_BANDS).forEach((pair, idx) => {
        const parts = pair.split(/\s+/);
        if (parts.length >= 2) {
          const freq = Math.min(20_000, Math.max(20, Math.round(parseFloat(parts[0]))));
          const gain = Math.min(16, Math.max(-16, parseFloat(parts[1])));
          parsedBands.push({
            index: idx,
            enabled: true,
            filterType: 'Peak',
            freq: Number.isFinite(freq) ? freq : DEFAULT_BAND_FREQS[idx],
            gain: Number.isFinite(gain) ? Number(gain.toFixed(2)) : 0,
            q: 1.41,
          });
        }
      });
      continue;
    }

    const filterMatch = line.match(
      /^Filter\s+\d+:\s*(ON|OFF)\s+([A-Za-z]+)\s+Fc\s+([+-]?\d+(?:[.,]\d+)?)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:[.,]\d+)?)\s*dB)?(?:\s+Q\s+([+-]?\d+(?:[.,]\d+)?))?/i,
    );
    if (filterMatch) {
      const enabled = filterMatch[1].toUpperCase() === 'ON';
      const filterType = parseFilterToken(filterMatch[2]);
      const rawFreq = parseFloat(filterMatch[3].replace(',', '.'));
      const rawGain = filterMatch[4] !== undefined ? parseFloat(filterMatch[4].replace(',', '.')) : 0;
      const rawQ = filterMatch[5] !== undefined ? parseFloat(filterMatch[5].replace(',', '.')) : 0.71;

      const idx = parsedBands.length;
      if (idx >= NUM_EQ_BANDS) {
        warnings.push(`Profile has more than ${NUM_EQ_BANDS} filters; extra bands were truncated.`);
        break;
      }

      parsedBands.push({
        index: idx,
        enabled,
        filterType,
        freq: Math.min(20_000, Math.max(20, Math.round(rawFreq))),
        gain: Math.min(16, Math.max(-16, Number(rawGain.toFixed(2)))),
        q: Math.min(10, Math.max(0.1, Number(rawQ.toFixed(2)))),
      });
    }
  }

  if (parsedBands.length === 0) {
    throw new Error('No valid Equalizer APO / AutoEQ filters found in input');
  }

  const fullBands = createFlatProfile().bands.map((fallback, idx) =>
    parsedBands[idx] ? { ...parsedBands[idx], index: idx } : fallback,
  );

  return {
    profile: { preamp, bands: fullBands },
    warnings,
  };
}

/**
 * Serializes a PEQ profile to standard Equalizer APO / AutoEQ `.txt` format.
 */
export function serializeToAutoEqTxt(profile: PeqProfile): string {
  const fmtNum = (n: number) => {
    const rounded = Math.round(n * 100) / 100;
    return Object.is(rounded, -0) ? '0' : String(rounded);
  };
  const lines = [`Preamp: ${fmtNum(Math.round(profile.preamp))} dB`];
  profile.bands.slice(0, NUM_EQ_BANDS).forEach((b, i) => {
    const info = FILTER_TYPES.find((f) => f.name === b.filterType) ?? FILTER_TYPES[0];
    const state = b.enabled && b.filterType !== 'BYPASS' ? 'ON' : 'OFF';
    const token = b.filterType === 'BYPASS' ? 'PK' : info.apoToken;
    const gain = b.enabled && info.supportsGain ? b.gain : 0;
    lines.push(`Filter ${i + 1}: ${state} ${token} Fc ${Math.round(b.freq)} Hz Gain ${fmtNum(gain)} dB Q ${fmtNum(b.q)}`);
  });
  return lines.join('\n') + '\n';
}

/**
 * Serializes a PEQ profile to Cayin Control's `.cyeq` JSON format.
 */
export function serializeToCayinCyeq(profile: PeqProfile, name = 'Cayin RU3 Custom PEQ'): string {
  const payload = {
    format: 'cayin-eq',
    version: 1,
    name,
    description: 'Exported from Cayin RU3 Protocol Studio',
    type: 'PEQ',
    device: 'RU3',
    preamp: Math.round(profile.preamp),
    createdAt: new Date().toISOString(),
    app: { name: 'Cayin Control', version: '1.0.0' },
    bands: profile.bands.slice(0, NUM_EQ_BANDS).map((b) => {
      const info = FILTER_TYPES.find((f) => f.name === b.filterType) ?? FILTER_TYPES[0];
      return {
        type: !b.enabled || b.filterType === 'BYPASS' ? 'BYPASS' : info.shortLabel,
        f: Math.round(b.freq),
        gain: Number(b.gain.toFixed(2)),
        q: Number(b.q.toFixed(2)),
      };
    }),
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Computes minimum negative integer preamp (`<= 0 dB`) needed so peak composite gain <= 0 dB.
 */
export function computeAutoHeadroomPreamp(peakCurveDb: number, currentPreamp: number): number {
  const rawPeakWithoutPreamp = peakCurveDb - currentPreamp;
  if (rawPeakWithoutPreamp <= 0) return 0;
  return Math.max(-16, -Math.ceil(rawPeakWithoutPreamp));
}
