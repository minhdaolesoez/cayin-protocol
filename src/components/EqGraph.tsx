import React, { useMemo, useRef, useState } from 'react';
import {
  BAND_COLORS,
  evaluateBandResponseDb,
  generateLogFrequencies,
  type PeqBand,
} from '../protocol/index.ts';

interface EqGraphProps {
  bands: PeqBand[];
  preamp: number;
  selectedBand: number;
  onSelectBand: (index: number) => void;
  onDragBand: (index: number, patch: Partial<PeqBand>) => void;
}

const SVG_W = 1000;
const SVG_H = 290;
const PAD_L = 44;
const PAD_R = 18;
const PAD_T = 16;
const PAD_B = 28;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;
const DB_MAX = 18;
const DB_MIN = -18;
const F_MIN = 20;
const F_MAX = 20_000;

function freqToX(f: number): number {
  const ratio = Math.log(Math.max(F_MIN, Math.min(F_MAX, f)) / F_MIN) / Math.log(F_MAX / F_MIN);
  return PAD_L + ratio * PLOT_W;
}

function xToFreq(x: number): number {
  const ratio = Math.max(0, Math.min(1, (x - PAD_L) / PLOT_W));
  return Math.round(F_MIN * Math.pow(F_MAX / F_MIN, ratio));
}

function dbToY(db: number): number {
  const clamped = Math.max(DB_MIN, Math.min(DB_MAX, db));
  return PAD_T + ((DB_MAX - clamped) / (DB_MAX - DB_MIN)) * PLOT_H;
}

function yToDb(y: number): number {
  const ratio = Math.max(0, Math.min(1, (y - PAD_T) / PLOT_H));
  return Number((DB_MAX - ratio * (DB_MAX - DB_MIN)).toFixed(2));
}

const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const GRID_DBS = [18, 12, 6, 0, -6, -12, -18];

export const EqGraph: React.FC<EqGraphProps> = ({
  bands,
  preamp,
  selectedBand,
  onSelectBand,
  onDragBand,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);

  const freqs = useMemo(() => generateLogFrequencies(260, F_MIN, F_MAX), []);

  const { compositePath, areaPath, activeBandPath, peakDb, rmsDb } = useMemo(() => {
    let maxDb = -Infinity;
    let powerSum = 0;
    const pts: string[] = [];

    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i];
      let sum = preamp;
      for (const b of bands) {
        sum += evaluateBandResponseDb(b, f);
      }
      if (sum > maxDb) maxDb = sum;
      powerSum += Math.pow(10, sum / 20);
      pts.push(`${freqToX(f).toFixed(1)},${dbToY(sum).toFixed(1)}`);
    }

    const rms = 20 * Math.log10(powerSum / freqs.length);
    const line = `M ${pts.join(' L ')}`;
    const area = `${line} L ${freqToX(F_MAX).toFixed(1)},${dbToY(0).toFixed(1)} L ${freqToX(F_MIN).toFixed(1)},${dbToY(0).toFixed(1)} Z`;

    const sel = bands[selectedBand];
    let selPath = '';
    if (sel) {
      const bPts = freqs.map((f) => `${freqToX(f).toFixed(1)},${dbToY(evaluateBandResponseDb(sel, f)).toFixed(1)}`);
      selPath = `M ${bPts.join(' L ')}`;
    }

    return {
      compositePath: line,
      areaPath: area,
      activeBandPath: selPath,
      peakDb: maxDb,
      rmsDb: rms,
    };
  }, [bands, preamp, freqs, selectedBand]);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingIdx === null || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * SVG_W;
    const svgY = ((e.clientY - rect.top) / rect.height) * SVG_H;
    const band = bands[draggingIdx];
    if (!band) return;

    const newFreq = Math.min(20_000, Math.max(20, xToFreq(svgX)));
    const supportsGain = band.filterType !== 'LowPass' && band.filterType !== 'HighPass' && band.filterType !== 'BYPASS';
    const newGain = supportsGain ? Math.min(16, Math.max(-16, yToDb(svgY))) : 0;
    onDragBand(draggingIdx, { freq: newFreq, gain: newGain, enabled: true });
  };

  const stopDrag = () => setDraggingIdx(null);

  return (
    <div className="graph-wrapper">
      <div className="card-header" style={{ marginBottom: 8 }}>
        <div className="graph-stats">
          <span>
            DSP Rate: <strong>96.0 kHz (Q30)</strong>
          </span>
          <span>
            Peak:{' '}
            <strong style={{ color: peakDb > 0.05 ? '#f87171' : '#34d399' }}>
              {peakDb >= 0 ? '+' : ''}
              {peakDb.toFixed(2)} dB
            </strong>
          </span>
          <span>
            Avg: <strong>{rmsDb >= 0 ? '+' : ''}{rmsDb.toFixed(2)} dB</strong>
          </span>
          <span>
            Preamp: <strong>{preamp >= 0 ? '+' : ''}{preamp} dB</strong>
          </span>
        </div>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
          Drag band nodes to tune Frequency &amp; Gain · Scroll wheel on node adjusts Q
        </span>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        className="eq-svg"
        onPointerMove={handlePointerMove}
        onPointerUp={stopDrag}
        onPointerLeave={stopDrag}
      >
        <defs>
          <linearGradient id="ru3CurveGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e57a2e" stopOpacity="0.34" />
            <stop offset="50%" stopColor="#e57a2e" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.16" />
          </linearGradient>
        </defs>

        {/* Frequency Grid */}
        {GRID_FREQS.map((f) => {
          const x = freqToX(f);
          return (
            <g key={f}>
              <line x1={x} y1={PAD_T} x2={x} y2={SVG_H - PAD_B} stroke="#1a2030" strokeWidth="1" />
              <text
                x={x}
                y={SVG_H - 8}
                fill="#646e85"
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
                textAnchor="middle"
              >
                {f >= 1000 ? `${f / 1000}k` : f}
              </text>
            </g>
          );
        })}

        {/* dB Grid */}
        {GRID_DBS.map((db) => {
          const y = dbToY(db);
          const isZero = db === 0;
          return (
            <g key={db}>
              <line
                x1={PAD_L}
                y1={y}
                x2={SVG_W - PAD_R}
                y2={y}
                stroke={isZero ? '#334155' : '#181e2c'}
                strokeWidth={isZero ? '1.4' : '1'}
                strokeDasharray={isZero ? undefined : '3 3'}
              />
              <text
                x={PAD_L - 8}
                y={y + 4}
                fill={isZero ? '#cbd5e1' : '#646e85'}
                fontSize="11"
                fontFamily="JetBrains Mono, monospace"
                textAnchor="end"
              >
                {db > 0 ? `+${db}` : db}
              </text>
            </g>
          );
        })}

        {/* Preamp reference line */}
        {preamp !== 0 && (
          <line
            x1={PAD_L}
            y1={dbToY(preamp)}
            x2={SVG_W - PAD_R}
            y2={dbToY(preamp)}
            stroke="rgba(245, 158, 11, 0.45)"
            strokeWidth="1"
            strokeDasharray="6 4"
          />
        )}

        {/* Composite Fill & Stroke */}
        <path d={areaPath} fill="url(#ru3CurveGrad)" />
        {activeBandPath && (
          <path
            d={activeBandPath}
            fill="none"
            stroke={BAND_COLORS[selectedBand % BAND_COLORS.length]}
            strokeWidth="1.6"
            strokeDasharray="4 3"
            opacity="0.85"
          />
        )}
        <path d={compositePath} fill="none" stroke="#f5924a" strokeWidth="2.6" />

        {/* Interactive Band Handles */}
        {bands.map((b, idx) => {
          const cx = freqToX(b.freq);
          const cy = dbToY(b.enabled ? b.gain : 0);
          const color = BAND_COLORS[idx % BAND_COLORS.length];
          const isSel = idx === selectedBand;
          return (
            <g
              key={idx}
              style={{ cursor: 'grab' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget as SVGGElement).setPointerCapture?.(e.pointerId);
                onSelectBand(idx);
                setDraggingIdx(idx);
              }}
              onWheel={(e) => {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 0.15 : -0.15;
                const nextQ = Math.min(10, Math.max(0.1, Number((b.q + delta).toFixed(2))));
                onDragBand(idx, { q: nextQ });
              }}
            >
              {isSel && <circle cx={cx} cy={cy} r={14} fill={color} opacity={0.22} />}
              <circle
                cx={cx}
                cy={cy}
                r={isSel ? 8.5 : 7}
                fill={b.enabled ? color : '#1e293b'}
                stroke="#090b0f"
                strokeWidth="2"
              />
              <text
                x={cx}
                y={cy + 3.5}
                fontSize="9.5"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill={b.enabled ? '#090b0f' : '#94a3b8'}
                textAnchor="middle"
              >
                {idx + 1}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};
