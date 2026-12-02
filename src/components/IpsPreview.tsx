import React from 'react';
import { ES9069Q_FILTERS, EQ_MODE_INFO, type Ru3DeviceState } from '../protocol/index.ts';

interface IpsPreviewProps {
  state: Ru3DeviceState;
  onSelectTheme?: (theme: 0 | 2) => void;
}

const SpeakerGlyph: React.FC<{ x: number; y: number; color?: string }> = ({ x, y, color = '#f8fafc' }) => (
  <g transform={`translate(${x}, ${y})`} fill="none">
    <path d="M0 5.5H3.6L8.2 1.5V13.5L3.6 9.5H0V5.5Z" fill={color} />
    <path d="M10.8 4.5C12 5.6 12 9.4 10.8 10.5" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    <path d="M13.4 2.4C15.5 4.6 15.5 10.4 13.4 12.6" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
  </g>
);

const Theme1ScreenSvg: React.FC<{ state: Ru3DeviceState }> = ({ state }) => {
  const volText = state.outputMode === 1 ? '100' : String(state.volume);
  const gainText = state.gainLevel === 1 ? 'H' : 'L';
  const outText = state.outputMode === 1 ? 'LO' : 'PO';
  const uacText = state.uacVersion === 1 ? 'U2' : 'U1';
  const modeText = state.workMode === 1 ? 'HYP' : 'STD';
  const eqActive = state.eqMode !== 0;

  return (
    <svg viewBox="0 0 320 156" className="ips-svg" role="img" aria-label="Cayin RU3 IPS Theme 1 preview">
      <rect x="0" y="0" width="320" height="156" rx="10" fill="#050608" />

      {/* Top Status Bar */}
      <SpeakerGlyph x={20} y={20} color="#f8fafc" />
      <text
        x="41"
        y="34"
        fill="#f8fafc"
        fontFamily="Inter, sans-serif"
        fontSize="20"
        fontWeight="800"
        letterSpacing="-0.02em"
      >
        {volText}
      </text>

      {/* [L/H] */}
      <g transform="translate(88, 16)">
        <rect width="26" height="23" rx="3" fill="none" stroke="#e2e8f0" strokeWidth="1.7" />
        <text x="13" y="16.5" textAnchor="middle" fill="#f8fafc" fontFamily="Inter, sans-serif" fontSize="13.5" fontWeight="800">
          {gainText}
        </text>
      </g>

      {/* [EQ] */}
      <g transform="translate(120, 16)" opacity={eqActive ? 1 : 0.3}>
        <rect width="34" height="23" rx="3" fill="none" stroke="#e2e8f0" strokeWidth="1.7" />
        <text x="17" y="16.5" textAnchor="middle" fill="#f8fafc" fontFamily="Inter, sans-serif" fontSize="13.5" fontWeight="800">
          EQ
        </text>
      </g>

      {/* [PO/LO] */}
      <g transform="translate(160, 16)">
        <rect width="34" height="23" rx="3" fill="none" stroke="#e2e8f0" strokeWidth="1.7" />
        <text x="17" y="16.5" textAnchor="middle" fill="#f8fafc" fontFamily="Inter, sans-serif" fontSize="13.5" fontWeight="800">
          {outText}
        </text>
      </g>

      {/* [U2/U1] */}
      <g transform="translate(200, 16)">
        <rect width="34" height="23" rx="3" fill="none" stroke="#e2e8f0" strokeWidth="1.7" />
        <text x="17" y="16.5" textAnchor="middle" fill="#f8fafc" fontFamily="Inter, sans-serif" fontSize="13.5" fontWeight="800">
          {uacText}
        </text>
      </g>

      {/* [STD/HYP] */}
      <g transform="translate(240, 16)">
        <rect width="52" height="23" rx="3" fill="none" stroke="#e2e8f0" strokeWidth="1.7" />
        <text x="26" y="16.5" textAnchor="middle" fill="#f8fafc" fontFamily="Inter, sans-serif" fontSize="13.5" fontWeight="800">
          {modeText}
        </text>
      </g>

      {/* Orange Audio Pulse Glyph */}
      <path
        d="M 42 101 L 57 101 L 66 76 L 78 125 L 87 101 L 101 101"
        fill="none"
        stroke="#ff7a1a"
        strokeWidth="5.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* PCM / Sample Rate */}
      <text
        x="210"
        y="90"
        textAnchor="middle"
        fill="#f8fafc"
        fontFamily="Inter, sans-serif"
        fontSize="22"
        fontWeight="800"
      >
        PCM
      </text>
      <line x1="126" y1="101" x2="294" y2="101" stroke="#e2e8f0" strokeWidth="2.4" strokeLinecap="round" />
      <text
        x="210"
        y="129"
        textAnchor="middle"
        fill="#f8fafc"
        fontFamily="Inter, sans-serif"
        fontSize="22"
        fontWeight="800"
      >
        44.1kHz
      </text>
    </svg>
  );
};

const Theme2ScreenSvg: React.FC<{ state: Ru3DeviceState }> = ({ state }) => {
  const volText = state.outputMode === 1 ? '100' : String(state.volume);
  const gainText = state.gainLevel === 1 ? 'H' : 'L';
  const outText = state.outputMode === 1 ? 'LO' : 'PO';
  const uacText = state.uacVersion === 1 ? 'U2' : 'U1';
  const modeText = state.workMode === 1 ? 'HYP' : 'STD';
  const eqActive = state.eqMode !== 0;

  return (
    <svg viewBox="0 0 320 156" className="ips-svg" role="img" aria-label="Cayin RU3 IPS Theme 2 preview">
      <defs>
        <radialGradient id="ru3BlueHud" cx="50%" cy="50%" r="56%">
          <stop offset="52%" stopColor="#00b7ff" />
          <stop offset="82%" stopColor="#0277e6" />
          <stop offset="100%" stopColor="#032b63" />
        </radialGradient>
        <pattern id="ru3Scanlines" width="4" height="3" patternUnits="userSpaceOnUse">
          <rect width="4" height="1" fill="rgba(0, 10, 28, 0.28)" />
        </pattern>
      </defs>

      <rect x="0" y="0" width="320" height="156" rx="10" fill="#04070d" />

      {/* Outer Glowing Blue Stadium HUD Ring */}
      <rect x="14" y="10" width="292" height="136" rx="68" fill="url(#ru3BlueHud)" />
      <rect x="14" y="10" width="292" height="136" rx="68" fill="url(#ru3Scanlines)" />

      {/* Segment Divider Cut Lines */}
      <g stroke="#040812" strokeWidth="3.2">
        <line x1="160" y1="8" x2="160" y2="40" />
        <line x1="160" y1="116" x2="160" y2="148" />
        <line x1="22" y1="42" x2="62" y2="54" />
        <line x1="22" y1="114" x2="62" y2="102" />
        <line x1="298" y1="42" x2="258" y2="54" />
        <line x1="298" y1="114" x2="258" y2="102" />
      </g>

      {/* Inner Dark Pill Cutout */}
      <rect
        x="52"
        y="37"
        width="216"
        height="82"
        rx="41"
        fill="#040913"
        stroke="#0ea5e9"
        strokeOpacity="0.55"
        strokeWidth="1.5"
      />

      {/* Top-Left Segment: Speaker + Volume */}
      <SpeakerGlyph x={84} y={16} color="#e0f7ff" />
      <text
        x="105"
        y="29"
        fill="#e0f7ff"
        fontFamily="Inter, sans-serif"
        fontSize="16"
        fontWeight="800"
      >
        {volText}
      </text>

      {/* Top-Right Segment: Gain */}
      <text
        x="212"
        y="29"
        textAnchor="middle"
        fill="#e0f7ff"
        fontFamily="Inter, sans-serif"
        fontSize="16"
        fontWeight="800"
      >
        {gainText}
      </text>

      {/* Left Cap: UAC */}
      <text
        x="33"
        y="83"
        textAnchor="middle"
        fill="#e0f7ff"
        fontFamily="Inter, sans-serif"
        fontSize="15.5"
        fontWeight="800"
      >
        {uacText}
      </text>

      {/* Right Cap: EQ */}
      <text
        x="287"
        y="83"
        textAnchor="middle"
        fill="#e0f7ff"
        opacity={eqActive ? 1 : 0.32}
        fontFamily="Inter, sans-serif"
        fontSize="15.5"
        fontWeight="800"
      >
        EQ
      </text>

      {/* Bottom-Left Segment: STD / HYP */}
      <text
        x="108"
        y="137"
        textAnchor="middle"
        fill="#e0f7ff"
        fontFamily="Inter, sans-serif"
        fontSize="15"
        fontWeight="800"
      >
        {modeText}
      </text>

      {/* Bottom-Right Segment: PO / LO */}
      <text
        x="212"
        y="137"
        textAnchor="middle"
        fill="#e0f7ff"
        fontFamily="Inter, sans-serif"
        fontSize="15"
        fontWeight="800"
      >
        {outText}
      </text>

      {/* Blue/Violet Audio Pulse Glyph */}
      <path
        d="M 70 79 L 82 79 L 90 57 L 101 101 L 109 79 L 120 79"
        fill="none"
        stroke="#67a8ff"
        strokeWidth="4.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* PCM / Sample Rate */}
      <text
        x="194"
        y="70"
        textAnchor="middle"
        fill="#e6f9ff"
        fontFamily="Inter, sans-serif"
        fontSize="19.5"
        fontWeight="800"
      >
        PCM
      </text>
      <line x1="134" y1="79" x2="254" y2="79" stroke="#38bdf8" strokeWidth="2.3" strokeLinecap="round" />
      <text
        x="194"
        y="102"
        textAnchor="middle"
        fill="#e6f9ff"
        fontFamily="Inter, sans-serif"
        fontSize="19.5"
        fontWeight="800"
      >
        44.1kHz
      </text>
    </svg>
  );
};

export const IpsPreview: React.FC<IpsPreviewProps> = ({ state, onSelectTheme }) => {
  const eqLabel = EQ_MODE_INFO.find((m) => m.value === state.eqMode)?.label ?? 'OFF';
  const filterCode = ES9069Q_FILTERS.find((f) => f.value === state.dacFilter)?.code ?? 'MinPH';
  const screenOpacity = 0.55 + (state.screenBrightness / 9) * 0.45;

  return (
    <div className="ips-chassis">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: '0.02em' }}>0.96&quot; IPS SCREEN</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
            ES9069Q · SPV5068 · {state.firmwareVersion}
          </div>
        </div>
        <span className="pill" style={{ fontSize: 11 }}>
          {state.uacVersion === 1 ? '2d87:003b (U2)' : '2d87:003a (U1)'}
        </span>
      </div>

      {/* Theme 1 Preview */}
      <div
        className={`ips-theme-frame ${state.theme === 0 ? 'active-orange' : ''}`}
        onClick={() => onSelectTheme?.(0)}
        role={onSelectTheme ? 'button' : undefined}
        tabIndex={onSelectTheme ? 0 : undefined}
      >
        <div className="ips-theme-label">
          <span>Theme 1 (0x00)</span>
          {state.theme === 0 && <span className="ips-active-tag orange">ACTIVE</span>}
        </div>
        <div className="ips-bezel" style={{ opacity: screenOpacity }}>
          <Theme1ScreenSvg state={state} />
        </div>
      </div>

      {/* Theme 2 Preview */}
      <div
        className={`ips-theme-frame ${state.theme === 2 ? 'active-blue' : ''}`}
        onClick={() => onSelectTheme?.(2)}
        role={onSelectTheme ? 'button' : undefined}
        tabIndex={onSelectTheme ? 0 : undefined}
      >
        <div className="ips-theme-label">
          <span>Theme 2 (0x02)</span>
          {state.theme === 2 && <span className="ips-active-tag blue">ACTIVE</span>}
        </div>
        <div className="ips-bezel" style={{ opacity: screenOpacity }}>
          <Theme2ScreenSvg state={state} />
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
        <span>EQ: {eqLabel}</span>
        <span>FLT: {filterCode}</span>
      </div>
    </div>
  );
};
