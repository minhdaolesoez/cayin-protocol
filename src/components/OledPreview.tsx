import React from 'react';
import { ES9069Q_FILTERS, EQ_MODE_INFO, type Ru3DeviceState } from '../protocol/index.ts';

export const OledPreview: React.FC<{ state: Ru3DeviceState }> = ({ state }) => {
  const eqLabel = EQ_MODE_INFO.find((m) => m.value === state.eqMode)?.key.toUpperCase() ?? 'OFF';
  const filterCode = ES9069Q_FILTERS.find((f) => f.value === state.dacFilter)?.code ?? 'MinPH';
  const balText =
    state.channelBalance === 0
      ? 'BAL 0'
      : state.channelBalance < 0
        ? `L${Math.abs(state.channelBalance)}`
        : `R${state.channelBalance}`;

  return (
    <div className="oled-chassis">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: '0.02em' }}>CAYIN RU3</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
            ES9069Q · SPV5068 · {state.firmwareVersion}
          </div>
        </div>
        <span className="pill" style={{ fontSize: 11 }}>
          {state.uacVersion === 1 ? '2d87:003b (U2)' : '2d87:003a (U1)'}
        </span>
      </div>

      <div
        className="oled-screen"
        style={{
          opacity: 0.55 + (state.screenBrightness / 9) * 0.45,
        }}
      >
        <div className="oled-top">
          <span>{state.uacVersion === 1 ? 'UAC 2.0 · PCM 384k' : 'UAC 1.0 · PCM 96k'}</span>
          <span>{state.outputMode === 1 ? 'LINE OUT' : 'PHONE OUT'}</span>
        </div>

        <div className="oled-vol-row">
          <div>
            <div style={{ fontSize: 10, color: '#64748b', marginBottom: 2 }}>VOLUME</div>
            <div className="oled-vol-big">{state.outputMode === 1 ? '100' : String(state.volume).padStart(2, '0')}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 11, color: state.eqMode !== 0 ? '#fb923c' : '#64748b', fontWeight: 700 }}>
              EQ: {eqLabel}
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>{balText}</div>
          </div>
        </div>

        <div className="oled-badges">
          <span className={`oled-badge ${state.workMode === 1 ? 'accent' : ''}`}>
            {state.workMode === 1 ? 'HYP 560mW' : 'STD MODE'}
          </span>
          <span className={`oled-badge ${state.gainLevel === 1 ? 'accent' : ''}`}>
            GAIN: {state.gainLevel === 1 ? 'HIGH' : 'LOW'}
          </span>
          <span className="oled-badge">{filterCode}</span>
        </div>
      </div>

      <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
        Live mirror of the RU3 hardware registers over USB HID Report <code className="inline">0x4B</code> (Vendor Page{' '}
        <code className="inline">0xFF01</code>).
      </div>
    </div>
  );
};
