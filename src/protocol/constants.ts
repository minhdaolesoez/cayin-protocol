/**
 * Reverse-engineered USB HID protocol constants for the Cayin RU3
 * (ESS ES9069Q DAC + SmartPeak/Walkplay SPV5068 RISC-V USB Bridge).
 */

export const CAYIN_VENDOR_ID = 0x2d87; // Zhuhai Spark Electronic Equipment Co., Ltd. (Cayin)
export const RU3_PRODUCT_ID_UAC1 = 0x003a; // Cayin RU3 (U1) - UAC 1.0 (PCM 96 kHz)
export const RU3_PRODUCT_ID_UAC2 = 0x003b; // Cayin RU3 (U2) - UAC 2.0 (PCM 384/768 kHz, DSD256/512)
export const RU3_SUPPORTED_PRODUCT_IDS = [RU3_PRODUCT_ID_UAC1, RU3_PRODUCT_ID_UAC2] as const;

export const RU3_DFU_VENDOR_ID = 0x0666;
export const RU3_DFU_PRODUCT_ID = 0x0888; // Bootloader / OTA mode ("USB20")

export const HID_USAGE_PAGE_VENDOR = 0xff01;
export const HID_REPORT_ID = 0x4b; // 75 ('K')
export const HID_PAYLOAD_BYTES = 63; // 63-byte payload + 1-byte Report ID = 64-byte USB interrupt report
export const HID_COMMAND_HEADER_BYTES = 3; // [rw, opcode, length]
export const HID_OPEN_SETTLE_MS = 250; // SPV5068 post-open interrupt endpoint settle (matches Cayin Control)
export const HID_INTERVAL_MS = 25; // Inter-command spacing for reliable SPV5068 HID transfers
export const FLASH_SETTLE_MS = 250;

export const DSP_SAMPLE_RATE = 96_000;
export const NUM_EQ_BANDS = 10;
export const DEFAULT_BAND_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export const HidDirection = {
  WRITE: 0x01,
  READ: 0x80,
} as const;

export type HidDirectionCode = (typeof HidDirection)[keyof typeof HidDirection];

export const Ru3Opcode = {
  REG_RW: 0x00,
  SAVE_EQ_TO_FLASH: 0x01,
  SET_ADC_GAIN_OFFSET: 0x02,
  /** Repurposed on RU3 as Analog Gain Level (`0` = Low, `1` = High), NOT preamp! */
  GAIN_LEVEL: 0x03,
  SAVE_GAIN_TO_FLASH: 0x04,
  ERASE_FLASH_CONFIG: 0x05,
  SET_ADC_VOLUME: 0x06,
  SET_DAC_VOLUME: 0x07,
  I2C_RW: 0x08,
  /** Read/write 33-byte PEQ/GEQ band slot + Q30 biquad + metadata + slot preamp */
  PEQ_BAND: 0x09,
  /** Commit staged slot bands into active DSP registers (`[slot, 0, 0, 0]`) */
  APPLY_EQ_SLOT: 0x0a,
  I2S_CONFIG: 0x0b,
  FIRMWARE_VERSION: 0x0c,
  FLASH_DATA_RW: 0x0d,
  READ_CHIP_ID: 0x0e,
  /** ESS ES9069Q reconstruction filter (`0..7`) */
  DAC_FILTER: 0x11,
  PCBA_KEY_SINGLE: 0x12,
  PCBA_KEY_LONG: 0x13,
  DEVICE_NAME: 0x14,
  /** Channel balance (`0` = Center, `1..10` = R1..R10, `246..255` = L10..L1) */
  CHANNEL_BALANCE: 0x16,
  RESTORE_FACTORY: 0x17,
  HEADPHONE_LIGHT: 0x18,
  LEGACY_GAIN_LEVEL: 0x19,
  /** Active EQ mode / preset (`0` = Off, `1..7` = Factory Presets, `8` = Custom GEQ, `9` = Custom PEQ) */
  EQ_MODE: 0x1a,
  NOISE_REDUCTION: 0x1b,
  MIC_GAIN_OFFSET: 0x1c,
  /** Amplifier operating mode (`0` = STD Standard, `1` = HYP Hyper) */
  AMP_WORK_MODE: 0x1d,
  /** USB Audio Class (`0` = UAC 1.0 `2d87:003a`, `1` = UAC 2.0 `2d87:003b`) */
  UAC_VERSION: 0x1e,
  /** IPS backlight brightness (`wire = level + 1`, UI `1..9` <-> wire `2..10`) */
  SCREEN_BRIGHTNESS: 0x1f,
  /** IPS sleep timer (`0`=10s, `1`=20s, `2`=30s, `3`=40s, `4`=50s, `5`=60s, `6`=Never) */
  SCREEN_AUTO_OFF: 0x20,
  /** Undocumented status register (`0x21`) observed answering reads on V1.0.3 */
  STATUS_21: 0x21,
  /** Output stage mode (`0` = PO Phone Out, `1` = LO Line Out) */
  OUTPUT_MODE: 0x22,
  /** Hardware digital volume (`0..100`) */
  VOLUME: 0x23,
  /** Device IPS screen UI theme (`0` = Theme 1, `2` = Theme 2) */
  THEME: 0x24,
  /** Reboot into `0666:0888` DFU bootloader */
  ENTER_UPDATE_MODE: 0xff,
} as const;

export const OPCODE_NAMES: Record<number, string> = {
  0x00: 'REG_RW',
  0x01: 'SAVE_EQ_TO_FLASH',
  0x02: 'ADC_GAIN_OFFSET',
  0x03: 'GAIN_LEVEL (Low/High)',
  0x04: 'SAVE_GAIN_TO_FLASH',
  0x05: 'ERASE_FLASH_CONFIG',
  0x06: 'SET_ADC_VOLUME',
  0x07: 'SET_DAC_VOLUME',
  0x08: 'I2C_RW',
  0x09: 'PEQ_BAND (Slot/Biquad)',
  0x0a: 'APPLY_EQ_SLOT',
  0x0b: 'I2S_CONFIG',
  0x0c: 'FIRMWARE_VERSION',
  0x0d: 'FLASH_DATA_RW',
  0x0e: 'READ_CHIP_ID',
  0x11: 'DAC_FILTER (ES9069Q)',
  0x12: 'PCBA_KEY_SINGLE',
  0x13: 'PCBA_KEY_LONG',
  0x14: 'DEVICE_NAME',
  0x16: 'CHANNEL_BALANCE',
  0x17: 'RESTORE_FACTORY',
  0x18: 'HEADPHONE_LIGHT',
  0x19: 'LEGACY_GAIN_LEVEL',
  0x1a: 'EQ_MODE',
  0x1b: 'NOISE_REDUCTION',
  0x1c: 'MIC_GAIN_OFFSET',
  0x1d: 'AMP_WORK_MODE (STD/HYP)',
  0x1e: 'UAC_VERSION (1.0/2.0)',
  0x1f: 'SCREEN_BRIGHTNESS',
  0x20: 'SCREEN_AUTO_OFF',
  0x21: 'STATUS_21',
  0x22: 'OUTPUT_MODE (PO/LO)',
  0x23: 'VOLUME (0..100)',
  0x24: 'IPS_THEME',
  0xff: 'ENTER_DFU_MODE',
};

export const EqMode = {
  OFF: 0,
  JAZZ: 1,
  POP: 2,
  ROCK: 3,
  DANCE: 4,
  RNB: 5,
  CLASSICAL: 6,
  HIPHOP: 7,
  GEQ_CUSTOM: 8,
  PEQ_CUSTOM: 9,
} as const;

export type EqModeValue = (typeof EqMode)[keyof typeof EqMode];

export const EQ_MODE_INFO: ReadonlyArray<{
  value: EqModeValue;
  key: string;
  label: string;
  description: string;
  flashSlot: number | null;
}> = [
  { value: 0, key: 'off', label: 'OFF (Bit-Perfect)', description: 'Hardware DSP bypassed', flashSlot: null },
  { value: 1, key: 'jazz', label: 'Jazz', description: 'Warm midrange & airy highs (-4 dB preamp)', flashSlot: 0 },
  { value: 2, key: 'pop', label: 'Pop', description: 'Punchy bass & smooth vocal dip (-1 dB preamp)', flashSlot: 1 },
  { value: 3, key: 'rock', label: 'Rock', description: 'Upper-bass slam & crisp treble (-3 dB preamp)', flashSlot: 2 },
  { value: 4, key: 'dance', label: 'Dance', description: 'Sub-bass & upper-harmonic energy (-3 dB preamp)', flashSlot: 3 },
  { value: 5, key: 'rnb', label: 'R&B', description: 'Rich low end & forward vocals', flashSlot: 4 },
  { value: 6, key: 'classical', label: 'Classical', description: 'Full bodied low-register foundation', flashSlot: 5 },
  { value: 7, key: 'hiphop', label: 'Hip-Hop', description: 'Deep sub-bass shelf & snare snap', flashSlot: 6 },
  { value: 8, key: 'geq', label: 'Custom GEQ (Slot 8)', description: '10-band fixed-frequency Graphic EQ', flashSlot: 8 },
  { value: 9, key: 'peq', label: 'Custom PEQ (Slot 9)', description: '10-band Parametric EQ', flashSlot: 9 },
];

/** Built-in 10-band GEQ gain tables (at 32..16000 Hz, Q=0.71..1.4) verified from RU3 flash & Cayin Control */
export const FACTORY_PRESET_GAINS: Record<number, readonly number[]> = {
  0: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  1: [0, 0, 0, 4, 4, 4, 0, 2, 3, 4],
  2: [3, 1, 0, -2, -4, -4, -2, 0, 1, 2],
  3: [-2, 0, 2, 4, -2, -2, 0, 0, 4, 4],
  4: [-2, 3, 4, 1, -2, -2, 0, 0, 4, 4],
  5: [2, 2, 1, 0, 1, 2, 1, 0, -1, -2],
  6: [0, 8, 8, 4, 0, 0, 0, 0, 2, 2],
  7: [4, 3, 2, 0, 1, 2, 0, 1, 2, 1],
};

export type FilterTypeCode = 0 | 1 | 2 | 3 | 4 | 5;
export type FilterTypeName = 'BYPASS' | 'LowShelf' | 'Peak' | 'HighShelf' | 'LowPass' | 'HighPass';

export const FILTER_TYPES: ReadonlyArray<{
  code: FilterTypeCode;
  name: FilterTypeName;
  apoToken: string;
  shortLabel: string;
  supportsGain: boolean;
}> = [
  { code: 2, name: 'Peak', apoToken: 'PK', shortLabel: 'PK', supportsGain: true },
  { code: 1, name: 'LowShelf', apoToken: 'LSC', shortLabel: 'LS', supportsGain: true },
  { code: 3, name: 'HighShelf', apoToken: 'HSC', shortLabel: 'HS', supportsGain: true },
  { code: 4, name: 'LowPass', apoToken: 'LPQ', shortLabel: 'LP', supportsGain: false },
  { code: 5, name: 'HighPass', apoToken: 'HPQ', shortLabel: 'HP', supportsGain: false },
  { code: 0, name: 'BYPASS', apoToken: 'PK', shortLabel: 'BYP', supportsGain: false },
];

export function filterCodeFromName(name: FilterTypeName): FilterTypeCode {
  const found = FILTER_TYPES.find((f) => f.name === name);
  return found ? found.code : 2;
}

export function filterNameFromCode(code: number): FilterTypeName {
  const found = FILTER_TYPES.find((f) => f.code === code);
  return found ? found.name : 'Peak';
}

export const ES9069Q_FILTERS: ReadonlyArray<{
  value: number;
  code: string;
  name: string;
  characteristic: string;
}> = [
  { value: 0, code: 'MinPH', name: 'Minimum Phase', characteristic: 'Zero pre-ringing, natural transient attack' },
  { value: 1, code: 'LinPH_Apo_FR', name: 'Linear Phase Apodizing Fast', characteristic: 'Steep Nyquist rejection, symmetric impulse' },
  { value: 2, code: 'LinPH_FR', name: 'Linear Phase Fast Roll-Off', characteristic: 'Reference flat passband & phase linearity' },
  { value: 3, code: 'LinPH_FR_LR', name: 'Linear Phase Fast Low-Ripple', characteristic: 'Minimized passband ripple, neutral imaging' },
  { value: 4, code: 'LinPH_SR', name: 'Linear Phase Slow Roll-Off', characteristic: 'Gentle attenuation, reduced time-domain ringing' },
  { value: 5, code: 'MinPH_FR', name: 'Minimum Phase Fast Roll-Off', characteristic: 'Punchy bass attack with sharp stopband' },
  { value: 6, code: 'MinPH_SR', name: 'Minimum Phase Slow Roll-Off', characteristic: 'Organic decay, minimal post-ringing' },
  { value: 7, code: 'MinPH_SR_LD', name: 'Minimum Phase Low Dispersion', characteristic: 'Hybrid phase-optimized transient response' },
];

export const SCREEN_AUTO_OFF_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: '10s' },
  { value: 1, label: '20s' },
  { value: 2, label: '30s' },
  { value: 3, label: '40s' },
  { value: 4, label: '50s' },
  { value: 5, label: '60s' },
  { value: 6, label: 'Never' },
];

export const BAND_COLORS = [
  '#f97316',
  '#fbbf24',
  '#34d399',
  '#2dd4bf',
  '#38bdf8',
  '#818cf8',
  '#c084fc',
  '#f472b6',
  '#fb7185',
  '#a3e635',
] as const;

export interface PeqBand {
  index: number;
  enabled: boolean;
  filterType: FilterTypeName;
  freq: number; // 20..20000 Hz
  gain: number; // -16..+16 dB
  q: number; // 0.1..10.0
}

export interface PeqProfile {
  preamp: number; // -16..+16 integer dB on RU3 wire
  bands: PeqBand[];
}

export interface Ru3DeviceState {
  connected: boolean;
  simulated: boolean;
  productName: string;
  vendorId: number;
  productId: number;
  firmwareVersion: string;
  eqMode: EqModeValue;
  uacVersion: 0 | 1;
  dacFilter: number; // 0..7
  gainLevel: 0 | 1; // 0 = Low, 1 = High
  workMode: 0 | 1; // 0 = STD, 1 = HYP
  outputMode: 0 | 1; // 0 = PO, 1 = LO
  channelBalance: number; // -10..+10 (L10..R10)
  volume: number; // 0..100
  screenBrightness: number; // 1..9
  screenAutoOff: number; // 0..6
  theme: 0 | 2;
}
