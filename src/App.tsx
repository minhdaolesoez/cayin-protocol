import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Cpu,
  Download,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Terminal,
  Upload,
  Usb,
  Zap,
} from 'lucide-react';
import {
  BAND_COLORS,
  CayinRu3Client,
  ES9069Q_FILTERS,
  EQ_MODE_INFO,
  EqMode,
  FILTER_TYPES,
  HidDirection,
  OPCODE_NAMES,
  Ru3Opcode,
  SCREEN_AUTO_OFF_OPTIONS,
  SimulatedRu3Transport,
  WebHidRu3Transport,
  buildWritePeqBandPayload,
  computeAutoHeadroomPreamp,
  createFlatProfile,
  evaluateBandResponseDb,
  formatHex,
  generateLogFrequencies,
  parseEqProfileText,
  serializeToAutoEqTxt,
  serializeToCayinCyeq,
  type EqModeValue,
  type FilterTypeName,
  type PacketLogEntry,
  type PeqBand,
  type PeqProfile,
  type Ru3DeviceState,
} from './protocol/index.ts';
import { EqGraph } from './components/EqGraph.tsx';
import { OledPreview } from './components/OledPreview.tsx';

type ActiveTab = 'peq' | 'hardware' | 'sniffer' | 'protocol';

const SAMPLE_PROFILES: ReadonlyArray<{ name: string; txt: string }> = [
  {
    name: 'Moondrop Aria 2 Fine-Tuned',
    txt: `Preamp: -4 dB
Filter 1: ON LSC Fc 35 Hz Gain 2.2 dB Q 0.7
Filter 2: ON LSC Fc 80 Hz Gain 1.2 dB Q 1.1
Filter 3: ON PK Fc 250 Hz Gain 1 dB Q 1.2
Filter 4: ON PK Fc 650 Hz Gain -0.8 dB Q 1.4
Filter 5: ON PK Fc 1800 Hz Gain 0.8 dB Q 1.6
Filter 6: ON PK Fc 3200 Hz Gain -1.2 dB Q 2
Filter 7: ON PK Fc 4800 Hz Gain 1 dB Q 2.2
Filter 8: ON PK Fc 6300 Hz Gain -2.5 dB Q 3
Filter 9: ON PK Fc 8500 Hz Gain -1.8 dB Q 2.8
Filter 10: ON HSC Fc 12000 Hz Gain 1.5 dB Q 0.7`,
  },
  {
    name: 'Sub-Bass Shelf & Air',
    txt: `Preamp: -5 dB
Filter 1: ON LSC Fc 65 Hz Gain 4.5 dB Q 0.71
Filter 2: ON PK Fc 220 Hz Gain -1.2 dB Q 1.1
Filter 3: ON PK Fc 1000 Hz Gain 0 dB Q 1.0
Filter 4: ON PK Fc 2800 Hz Gain 1.6 dB Q 1.5
Filter 5: ON PK Fc 4500 Hz Gain -1.5 dB Q 2.4
Filter 6: ON PK Fc 6000 Hz Gain 0 dB Q 1.0
Filter 7: ON PK Fc 8000 Hz Gain -2.0 dB Q 3.0
Filter 8: ON HSC Fc 11500 Hz Gain 2.5 dB Q 0.71
Filter 9: ON PK Fc 14000 Hz Gain 0 dB Q 1.0
Filter 10: ON PK Fc 16000 Hz Gain 0 dB Q 1.0`,
  },
];

const UDEV_RULE_SNIPPET = `# /etc/udev/rules.d/69-cayin-ru3.rules
# Grants active desktop seat access (WebHID & hidraw) to Cayin RU3 (UAC 1.0 & UAC 2.0)
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="2d87", ATTRS{idProduct}=="003a", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="2d87", ATTRS{idProduct}=="003b", TAG+="uaccess"`;

export const App: React.FC = () => {
  const clientRef = useRef<CayinRu3Client | null>(null);
  const connectionEpochRef = useRef(0);
  const [tab, setTab] = useState<ActiveTab>('peq');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [packets, setPackets] = useState<PacketLogEntry[]>([]);
  const [webHidAvailable, setWebHidAvailable] = useState<boolean>(() => WebHidRu3Transport.isSupported());

  const [deviceState, setDeviceState] = useState<Ru3DeviceState>({
    connected: false,
    simulated: true,
    productName: 'Cayin RU3 (U2)',
    vendorId: 0x2d87,
    productId: 0x003b,
    firmwareVersion: 'V1.0.3',
    eqMode: EqMode.PEQ_CUSTOM,
    uacVersion: 1,
    dacFilter: 2,
    gainLevel: 0,
    workMode: 1,
    outputMode: 0,
    channelBalance: 0,
    volume: 49,
    screenBrightness: 4,
    screenAutoOff: 2,
    theme: 0,
  });

  const [peq, setPeq] = useState<PeqProfile>(() => createFlatProfile());
  const [selectedBand, setSelectedBand] = useState(0);

  // Import/Export modal
  const [ioModalOpen, setIoModalOpen] = useState(false);
  const [ioText, setIoText] = useState('');

  // Raw command console state
  const [rawRw, setRawRw] = useState<'read' | 'write'>('read');
  const [rawOpcode, setRawOpcode] = useState<number>(Ru3Opcode.FIRMWARE_VERSION);
  const [rawHexBody, setRawHexBody] = useState<string>('');
  const [rawResult, setRawResult] = useState<string>('');

  // Protocol tab live Q30 inspector
  const [calcBand, setCalcBand] = useState<PeqBand>({
    index: 0,
    enabled: true,
    filterType: 'LowShelf',
    freq: 35,
    gain: 2.2,
    q: 0.7,
  });
  const [calcPreamp, setCalcPreamp] = useState(-4);

  const attachPreparedClient = useCallback(async (client: CayinRu3Client, label: string, epoch: number) => {
    clientRef.current = client;
    client.onPacket((entry) => {
      if (connectionEpochRef.current === epoch) {
        setPackets((prev) => [entry, ...prev].slice(0, 250));
      }
    });

    const meta = client.getDeviceMetadata();
    setDeviceState((prev) => ({
      ...prev,
      connected: true,
      simulated: client.isSimulated,
      productName: meta.productName,
      vendorId: meta.vendorId,
      productId: meta.productId,
    }));

    setBusy(true);
    setErrorMsg(null);
    try {
      const st = await client.readDeviceState();
      if (connectionEpochRef.current !== epoch) return;
      setDeviceState(st);
      const slot9 = await client.readPeqSlot(EqMode.PEQ_CUSTOM);
      if (connectionEpochRef.current !== epoch) return;
      setPeq(slot9);
      setStatusMsg(label);
    } catch (err) {
      if (connectionEpochRef.current !== epoch) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (connectionEpochRef.current === epoch) {
        setBusy(false);
      }
    }
  }, []);

  const switchToSimulator = useCallback(
    async (message: string) => {
      const epoch = ++connectionEpochRef.current;
      const prev = clientRef.current;
      clientRef.current = null;
      if (prev) {
        await prev.disconnect().catch(() => {});
      }
      if (connectionEpochRef.current !== epoch) return;
      await attachPreparedClient(new CayinRu3Client(new SimulatedRu3Transport()), message, epoch);
    },
    [attachPreparedClient],
  );

  useEffect(() => {
    // Re-check WebHID availability slightly after mount in case a browser WebHID extension injects asynchronously
    const timer = setTimeout(() => {
      setWebHidAvailable(WebHidRu3Transport.isSupported());
    }, 300);

    const epoch = ++connectionEpochRef.current;
    (async () => {
      const existing = await WebHidRu3Transport.tryAutoReconnect({
        onDisconnect: () => {
          void switchToSimulator('Cayin RU3 USB disconnected — switched back to Simulator.');
        },
      });
      if (connectionEpochRef.current !== epoch) {
        await existing?.close().catch(() => {});
        return;
      }
      if (existing) {
        setWebHidAvailable(true);
        await attachPreparedClient(
          new CayinRu3Client(existing),
          'Auto-reconnected to physical Cayin RU3 via WebHID.',
          epoch,
        );
      } else {
        await attachPreparedClient(
          new CayinRu3Client(new SimulatedRu3Transport()),
          'Interactive RU3 Hardware Simulator active — click "Connect Cayin RU3 (WebHID)" to pair physical USB DAC (2d87:003b).',
          epoch,
        );
      }
    })();

    return () => {
      clearTimeout(timer);
      connectionEpochRef.current++;
      const current = clientRef.current;
      clientRef.current = null;
      if (current) {
        void current.disconnect().catch(() => {});
      }
    };
  }, [attachPreparedClient, switchToSimulator]);

  const handleConnectUsb = async () => {
    setErrorMsg(null);
    try {
      // Must be the very first await inside the click handler to preserve transient user gesture activation!
      const chosenDevice = await WebHidRu3Transport.promptForDevice();
      setWebHidAvailable(true);

      const epoch = ++connectionEpochRef.current;
      const prev = clientRef.current;
      clientRef.current = null;
      if (prev) {
        // Close any previous WebHID handle BEFORE opening `chosenDevice` so we never self-close the shared HIDDevice!
        await prev.disconnect().catch(() => {});
      }

      const transport = await WebHidRu3Transport.openDevice(chosenDevice, {
        onDisconnect: () => {
          void switchToSimulator('Cayin RU3 USB disconnected — switched back to Simulator.');
        },
      });
      if (connectionEpochRef.current !== epoch) {
        await transport.close().catch(() => {});
        return;
      }

      const pidHex = chosenDevice.productId.toString(16).padStart(4, '0');
      await attachPreparedClient(
        new CayinRu3Client(transport),
        `Connected to physical Cayin RU3 (2d87:${pidHex}) over WebHID.`,
        epoch,
      );
    } catch (err) {
      if (err instanceof Error && err.name === 'NotFoundError') {
        setStatusMsg('Device picker closed without selecting a DAC.');
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartSimulator = async () => {
    await switchToSimulator('Disconnected USB DAC and switched to Cayin RU3 V1.0.3 Simulator.');
  };

  const handleReadFromDac = async () => {
    if (!clientRef.current) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const st = await clientRef.current.readDeviceState();
      setDeviceState(st);
      const loaded = await clientRef.current.readPeqSlot(EqMode.PEQ_CUSTOM);
      setPeq(loaded);
      setStatusMsg('Loaded Slot 9 (Custom PEQ) & hardware registers from DAC.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePushPeq = async (persistToFlash: boolean) => {
    if (!clientRef.current) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const verified = await clientRef.current.writePeqProfile(peq, {
        slot: EqMode.PEQ_CUSTOM,
        persistToFlash,
        activateSlot: true,
      });
      setPeq(verified);
      setDeviceState((s) => ({ ...s, eqMode: EqMode.PEQ_CUSTOM }));
      setStatusMsg(
        persistToFlash
          ? 'Saved 10-band PEQ + Preamp to RU3 Flash (Slot 9) and verified readback.'
          : 'Applied 10-band PEQ + Preamp to RU3 DSP RAM (Slot 9 audition).',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSelectEqMode = async (mode: EqModeValue) => {
    if (!clientRef.current) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await clientRef.current.setEqMode(mode);
      setDeviceState((s) => ({ ...s, eqMode: mode }));
      const modeMeta = EQ_MODE_INFO.find((m) => m.value === mode);
      if (modeMeta && modeMeta.flashSlot !== null) {
        const slotData = await clientRef.current.readPeqSlot(modeMeta.flashSlot);
        setPeq(slotData);
      }
      setStatusMsg(`Switched active RU3 EQ mode to ${modeMeta?.label ?? mode}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const updateBand = (index: number, patch: Partial<PeqBand>) => {
    setPeq((prev) => ({
      ...prev,
      bands: prev.bands.map((b, i) => (i === index ? { ...b, ...patch } : b)),
    }));
  };

  const peakCurveDb = useMemo(() => {
    const freqs = generateLogFrequencies(200, 20, 20_000);
    let peak = -Infinity;
    for (const f of freqs) {
      let sum = peq.preamp;
      for (const b of peq.bands) sum += evaluateBandResponseDb(b, f);
      if (sum > peak) peak = sum;
    }
    return peak;
  }, [peq]);

  const handleAutoPreamp = () => {
    const suggested = computeAutoHeadroomPreamp(peakCurveDb, peq.preamp);
    setPeq((prev) => ({ ...prev, preamp: suggested }));
    setStatusMsg(`Auto-headroom set integer preamp to ${suggested} dB to prevent digital clipping.`);
  };

  const openImportExport = () => {
    setIoText(serializeToAutoEqTxt(peq));
    setIoModalOpen(true);
  };

  const handleApplyImportedText = () => {
    try {
      const { profile, warnings } = parseEqProfileText(ioText);
      setPeq(profile);
      setIoModalOpen(false);
      setErrorMsg(null);
      setStatusMsg(
        warnings.length > 0
          ? `Imported profile (${warnings.join(' ')})`
          : 'Imported Equalizer APO / AutoEQ profile into editor.',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const downloadFile = (filename: string, content: string, mime = 'text/plain') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSendRaw = async () => {
    if (!clientRef.current) return;
    setErrorMsg(null);
    try {
      const cleaned = rawHexBody.replace(/[^0-9a-fA-F]/g, '');
      if (cleaned.length % 2 !== 0) {
        throw new Error('Hex payload must have an even number of hex digits.');
      }
      const bytes = new Uint8Array(cleaned.length / 2);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
      }
      const dir = rawRw === 'read' ? HidDirection.READ : HidDirection.WRITE;
      const rx = await clientRef.current.sendRawCommand(dir, rawOpcode, bytes);
      if (rx) {
        const full = new Uint8Array(64);
        full[0] = 0x4b;
        full.set(rx, 1);
        setRawResult(`RX (64B): ${formatHex(full, 64)}`);
      } else {
        setRawResult('WRITE dispatched cleanly (64B report 0x4B).');
      }
    } catch (err) {
      setRawResult(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const calcWirePacket = useMemo(() => {
    try {
      const payload = buildWritePeqBandPayload(9, calcBand, calcPreamp);
      const framed = new Uint8Array(37);
      framed[0] = 0x4b;
      framed.set(payload.subarray(0, 36), 1);
      return Array.from(framed)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(' ');
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, [calcBand, calcPreamp]);

  return (
    <div className="app-shell">
      {/* Header */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">RU3</div>
          <div>
            <div className="brand-title">
              Cayin RU3 Protocol Studio
              <span className={`pill ${deviceState.simulated ? 'sim' : 'live'}`}>
                <span className="dot" />
                {deviceState.simulated ? 'Simulator (V1.0.3)' : `Live USB · ${deviceState.firmwareVersion}`}
              </span>
            </div>
            <div className="brand-sub">
              VID:PID 2d87:003b · Report 0x4B (Usage Page 0xFF01) · ESS ES9069Q + SPV5068 · 96 kHz Q30 DSP
            </div>
          </div>
        </div>

        <div className="topbar-actions">
          <button className="btn btn-primary" onClick={handleConnectUsb} disabled={busy}>
            <Usb size={15} />
            {deviceState.simulated ? 'Connect Cayin RU3 (WebHID)' : 'Reconnect USB'}
          </button>
          {!deviceState.simulated && (
            <button className="btn" onClick={handleStartSimulator} disabled={busy}>
              <Cpu size={15} />
              Disconnect / Simulator
            </button>
          )}
          <button className="btn" onClick={handleReadFromDac} disabled={busy}>
            <RefreshCw size={15} />
            Sync from DAC
          </button>
        </div>
      </header>

      {/* Banners */}
      {!webHidAvailable && (
        <div className="banner info" style={{ borderColor: 'rgba(249, 115, 22, 0.45)', color: '#fed7aa' }}>
          <span>
            WebHID (`navigator.hid`) was not detected in this browser. The studio is running in{' '}
            <strong>Hardware Simulator</strong> mode — open in Chrome, Edge, Brave, or Chromium (or Firefox with the
            WebHID extension) over HTTPS/localhost to control a physical Cayin RU3 (`2d87:003b`).
          </span>
        </div>
      )}
      {errorMsg && (
        <div className="banner error">
          <span>{errorMsg}</span>
          <button className="btn btn-sm" onClick={() => setErrorMsg(null)}>
            Dismiss
          </button>
        </div>
      )}
      {statusMsg && !errorMsg && (
        <div className="banner info">
          <span>{statusMsg}</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, opacity: 0.85 }}>
            {packets.length} HID frames logged
          </span>
        </div>
      )}

      {/* Navigation */}
      <nav className="nav-tabs">
        <button className={`nav-tab ${tab === 'peq' ? 'active' : ''}`} onClick={() => setTab('peq')}>
          <Sliders size={16} />
          10-Band PEQ Studio
        </button>
        <button className={`nav-tab ${tab === 'hardware' ? 'active' : ''}`} onClick={() => setTab('hardware')}>
          <Zap size={16} />
          DAC &amp; Hardware Controls
        </button>
        <button className={`nav-tab ${tab === 'sniffer' ? 'active' : ''}`} onClick={() => setTab('sniffer')}>
          <Terminal size={16} />
          Live HID 0x4B Packet Sniffer ({packets.length})
        </button>
        <button className={`nav-tab ${tab === 'protocol' ? 'active' : ''}`} onClick={() => setTab('protocol')}>
          <BookOpen size={16} />
          Reverse-Engineered Protocol Spec
        </button>
      </nav>

      {/* TAB 1: PEQ STUDIO */}
      {tab === 'peq' && (
        <>
          <section className="card">
            <div className="card-header">
              <div>
                <div className="card-title">
                  <Activity size={16} color="var(--accent)" />
                  Hardware EQ Mode &amp; Slot Selector (Opcode 0x1A)
                </div>
                <div className="card-subtitle">
                  Slot 9 (<code className="inline">PEQ_CUSTOM</code>) stores 10 full biquad filters in signed Q30
                  fixed-point + byte-34 integer preamp.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-sm" onClick={openImportExport}>
                  <Upload size={13} />
                  Import / Export (.txt / .cyeq)
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    downloadFile('cayin-ru3-autoeq.txt', serializeToAutoEqTxt(peq), 'text/plain')
                  }
                >
                  <Download size={13} />
                  AutoEQ .txt
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    downloadFile('cayin-ru3-profile.cyeq', serializeToCayinCyeq(peq), 'application/json')
                  }
                >
                  <Download size={13} />
                  Cayin .cyeq
                </button>
              </div>
            </div>

            <div className="eq-mode-strip" style={{ marginBottom: 14 }}>
              {EQ_MODE_INFO.map((m) => (
                <button
                  key={m.value}
                  className={`preset-chip ${deviceState.eqMode === m.value ? 'active' : ''}`}
                  onClick={() => handleSelectEqMode(m.value)}
                  disabled={busy}
                  title={m.description}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <EqGraph
              bands={peq.bands}
              preamp={peq.preamp}
              selectedBand={selectedBand}
              onSelectBand={setSelectedBand}
              onDragBand={updateBand}
            />

            {/* Preamp & Commit Action Bar */}
            <div className="preamp-bar">
              <div className="preamp-slider-wrap">
                <span style={{ fontSize: 13, fontWeight: 600 }}>Preamp (Byte 34):</span>
                <input
                  type="range"
                  min={-16}
                  max={16}
                  step={1}
                  value={Math.round(peq.preamp)}
                  onChange={(e) => setPeq((p) => ({ ...p, preamp: parseInt(e.target.value, 10) }))}
                />
                <span className="mono-badge">
                  {peq.preamp > 0 ? `+${peq.preamp}` : peq.preamp} dB
                </span>
                <button className="btn btn-sm" onClick={handleAutoPreamp} title="Set negative preamp to avoid >0 dB clipping">
                  <Sparkles size={13} />
                  Auto Headroom
                </button>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {SAMPLE_PROFILES.map((sp) => (
                  <button
                    key={sp.name}
                    className="btn btn-sm"
                    onClick={() => {
                      const { profile } = parseEqProfileText(sp.txt);
                      setPeq(profile);
                      setStatusMsg(`Loaded sample curve "${sp.name}". Click Apply or Save to push to RU3.`);
                    }}
                  >
                    {sp.name}
                  </button>
                ))}
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setPeq(createFlatProfile());
                    setStatusMsg('Reset editor bands to flat 0 dB.');
                  }}
                >
                  <RotateCcw size={13} />
                  Flatten
                </button>
                <button className="btn btn-emerald" onClick={() => handlePushPeq(false)} disabled={busy}>
                  <Zap size={14} />
                  Apply to RAM
                </button>
                <button className="btn btn-primary" onClick={() => handlePushPeq(true)} disabled={busy}>
                  <Save size={14} />
                  Save to Flash
                </button>
              </div>
            </div>
          </section>

          {/* 10 Parametric Band Cards */}
          <section className="card">
            <div className="card-header">
              <div className="card-title">10-Band Parametric Filter Bank (Slot 9 · Q30 @ 96 kHz)</div>
              <div className="card-subtitle">
                Supports Peak (PK), Low-Shelf (LSC), High-Shelf (HSC), Low-Pass (LPQ), High-Pass (HPQ), and Bypass
              </div>
            </div>

            <div className="bands-grid">
              {peq.bands.map((b, idx) => {
                const color = BAND_COLORS[idx % BAND_COLORS.length];
                const typeMeta = FILTER_TYPES.find((f) => f.name === b.filterType) ?? FILTER_TYPES[0];
                return (
                  <div
                    key={idx}
                    className={`band-card ${selectedBand === idx ? 'selected' : ''} ${!b.enabled ? 'disabled' : ''}`}
                    onClick={() => setSelectedBand(idx)}
                  >
                    <div className="band-top">
                      <span className="band-num" style={{ color }}>
                        B{idx + 1}
                      </span>
                      <button
                        type="button"
                        className={`band-toggle ${b.enabled ? 'on' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateBand(idx, { enabled: !b.enabled });
                        }}
                      >
                        {b.enabled ? 'ON' : 'BYP'}
                      </button>
                    </div>

                    <div className="band-field">
                      <label>Type</label>
                      <select
                        value={b.filterType}
                        onChange={(e) =>
                          updateBand(idx, {
                            filterType: e.target.value as FilterTypeName,
                            enabled: e.target.value !== 'BYPASS',
                          })
                        }
                      >
                        {FILTER_TYPES.filter((f) => f.name !== 'BYPASS').map((f) => (
                          <option key={f.name} value={f.name}>
                            {f.apoToken} ({f.shortLabel})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="band-field">
                      <label>Freq (Hz)</label>
                      <input
                        type="number"
                        min={20}
                        max={20000}
                        step={1}
                        value={b.freq}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (Number.isFinite(v)) updateBand(idx, { freq: Math.min(20_000, Math.max(20, v)) });
                        }}
                      />
                    </div>

                    <div className="band-field">
                      <label>Gain (dB)</label>
                      <input
                        type="number"
                        min={-16}
                        max={16}
                        step={0.1}
                        disabled={!typeMeta.supportsGain}
                        value={typeMeta.supportsGain ? b.gain : 0}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (Number.isFinite(v)) updateBand(idx, { gain: Math.min(16, Math.max(-16, v)) });
                        }}
                      />
                    </div>

                    <div className="band-field">
                      <label>Q Factor</label>
                      <input
                        type="number"
                        min={0.1}
                        max={10}
                        step={0.05}
                        value={b.q}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (Number.isFinite(v)) updateBand(idx, { q: Math.min(10, Math.max(0.1, v)) });
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}

      {/* TAB 2: HARDWARE & DAC CONTROLS */}
      {tab === 'hardware' && (
        <div className="hw-layout">
          <OledPreview state={deviceState} />

          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">ESS ES9069Q &amp; SPV5068 Hardware Registers</div>
                <div className="card-subtitle">
                  Direct real-time USB HID register control over Report ID <code className="inline">0x4B</code>
                </div>
              </div>
            </div>

            <div className="controls-grid">
              {/* Hardware Volume */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>Hardware Digital Volume</span>
                  <span className="ctrl-opcode">CMD 0x23 · {deviceState.volume}/100</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={deviceState.volume}
                  disabled={deviceState.outputMode === 1}
                  onChange={async (e) => {
                    const v = parseInt(e.target.value, 10);
                    setDeviceState((s) => ({ ...s, volume: v }));
                    await clientRef.current?.setVolume(v);
                  }}
                />
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  100-step hardware attenuator (locked to fixed full-scale in Line Out mode).
                </span>
              </div>

              {/* Amplifier Work Mode */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>Amplifier Power Mode</span>
                  <span className="ctrl-opcode">CMD 0x1D</span>
                </div>
                <div className="seg-group">
                  <button
                    className={`seg-btn ${deviceState.workMode === 0 ? 'active' : ''}`}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, workMode: 0 }));
                      await clientRef.current?.setWorkMode(0);
                    }}
                  >
                    STD (Standard)
                  </button>
                  <button
                    className={`seg-btn ${deviceState.workMode === 1 ? 'active' : ''}`}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, workMode: 1 }));
                      await clientRef.current?.setWorkMode(1);
                    }}
                  >
                    HYP (Hyper 560mW)
                  </button>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  Switches dual op-amp rail drive between energy-saving STD and high-current HYP.
                </span>
              </div>

              {/* Analog Gain Level */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>Analog Gain Stage</span>
                  <span className="ctrl-opcode">CMD 0x03</span>
                </div>
                <div className="seg-group">
                  <button
                    className={`seg-btn ${deviceState.gainLevel === 0 ? 'active' : ''}`}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, gainLevel: 0 }));
                      await clientRef.current?.setGainLevel(0);
                    }}
                  >
                    Low Gain (L)
                  </button>
                  <button
                    className={`seg-btn ${deviceState.gainLevel === 1 ? 'active' : ''}`}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, gainLevel: 1 }));
                      await clientRef.current?.setGainLevel(1);
                    }}
                  >
                    High Gain (H)
                  </button>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  Note: RU3 maps Low/High gain to <code className="inline">0x03</code> (unlike Walkplay preamp!).
                </span>
              </div>

              {/* Output Mode PO / LO */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>Output Stage Mode</span>
                  <span className="ctrl-opcode">CMD 0x22</span>
                </div>
                <div className="seg-group">
                  <button
                    className={`seg-btn ${deviceState.outputMode === 0 ? 'active' : ''}`}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, outputMode: 0 }));
                      await clientRef.current?.setOutputMode(0);
                    }}
                  >
                    PO (Phone Out)
                  </button>
                  <button
                    className={`seg-btn ${deviceState.outputMode === 1 ? 'active' : ''}`}
                    onClick={async () => {
                      if (
                        deviceState.outputMode !== 1 &&
                        !window.confirm(
                          'Line Out (LO) outputs unattenuated full-scale voltage for external amplifiers. Lower headphone volume or unplug IEMs before switching. Continue?',
                        )
                      ) {
                        return;
                      }
                      setDeviceState((s) => ({ ...s, outputMode: 1 }));
                      await clientRef.current?.setOutputMode(1);
                    }}
                  >
                    LO (Line Out)
                  </button>
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  PO enables volume control for headphones; LO outputs fixed line-level reference.
                </span>
              </div>

              {/* Channel Balance */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>Channel Balance (L10 – R10)</span>
                  <span className="ctrl-opcode">
                    CMD 0x16 ·{' '}
                    {deviceState.channelBalance === 0
                      ? 'Center'
                      : deviceState.channelBalance < 0
                        ? `L${Math.abs(deviceState.channelBalance)}`
                        : `R${deviceState.channelBalance}`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-10}
                  max={10}
                  step={1}
                  value={deviceState.channelBalance}
                  onChange={async (e) => {
                    const bal = parseInt(e.target.value, 10);
                    setDeviceState((s) => ({ ...s, channelBalance: bal }));
                    await clientRef.current?.setChannelBalance(bal);
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)' }}>
                  <span>L10 (0xF6)</span>
                  <button
                    className="btn btn-sm"
                    style={{ padding: '1px 7px', fontSize: 10.5 }}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, channelBalance: 0 }));
                      await clientRef.current?.setChannelBalance(0);
                    }}
                  >
                    Center (0)
                  </button>
                  <span>R10 (0x0A)</span>
                </div>
              </div>

              {/* OLED Brightness */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>OLED Screen Brightness</span>
                  <span className="ctrl-opcode">CMD 0x1F · Level {deviceState.screenBrightness}/9</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={9}
                  step={1}
                  value={deviceState.screenBrightness}
                  onChange={async (e) => {
                    const lvl = parseInt(e.target.value, 10);
                    setDeviceState((s) => ({ ...s, screenBrightness: lvl }));
                    await clientRef.current?.setScreenBrightness(lvl);
                  }}
                />
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  Wire encoding: <code className="inline">raw_byte = level + 1</code> (<code className="inline">0x02..0x0A</code>).
                </span>
              </div>

              {/* ESS ES9069Q Digital Filter */}
              <div className="ctrl-box" style={{ gridColumn: '1 / -1' }}>
                <div className="ctrl-head">
                  <span>ESS ES9069Q Digital Reconstruction Filter (0–7)</span>
                  <span className="ctrl-opcode">CMD 0x11</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                  {ES9069Q_FILTERS.map((flt) => (
                    <button
                      key={flt.value}
                      className={`seg-btn ${deviceState.dacFilter === flt.value ? 'active' : ''}`}
                      style={{ textAlign: 'left', padding: '9px 11px' }}
                      onClick={async () => {
                        setDeviceState((s) => ({ ...s, dacFilter: flt.value }));
                        await clientRef.current?.setDacFilter(flt.value);
                      }}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {flt.value}. {flt.name}
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.78, marginTop: 2 }}>{flt.characteristic}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Screen Auto-Off */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>OLED Auto-Sleep Timer</span>
                  <span className="ctrl-opcode">CMD 0x20</span>
                </div>
                <div className="seg-group">
                  {SCREEN_AUTO_OFF_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      className={`seg-btn ${deviceState.screenAutoOff === opt.value ? 'active' : ''}`}
                      style={{ minWidth: 52 }}
                      onClick={async () => {
                        setDeviceState((s) => ({ ...s, screenAutoOff: opt.value }));
                        await clientRef.current?.setScreenAutoOff(opt.value);
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Display Theme & UAC */}
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>OLED Theme &amp; USB Audio Class</span>
                  <span className="ctrl-opcode">CMD 0x24 / 0x1E</span>
                </div>
                <div className="seg-group">
                  <button
                    className={`seg-btn ${deviceState.theme === 0 ? 'active' : ''}`}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, theme: 0 }));
                      await clientRef.current?.setTheme(0);
                    }}
                  >
                    Theme 1
                  </button>
                  <button
                    className={`seg-btn ${deviceState.theme === 2 ? 'active' : ''}`}
                    onClick={async () => {
                      setDeviceState((s) => ({ ...s, theme: 2 }));
                      await clientRef.current?.setTheme(2);
                    }}
                  >
                    Theme 3
                  </button>
                  <button
                    className={`seg-btn ${deviceState.uacVersion === 0 ? 'active' : ''}`}
                    onClick={async () => {
                      if (
                        !deviceState.simulated &&
                        !window.confirm('Switching to UAC 1.0 (2d87:003a) will reboot USB and disconnect. Continue?')
                      ) {
                        return;
                      }
                      setDeviceState((s) => ({ ...s, uacVersion: 0 }));
                      await clientRef.current?.setUacVersion(0);
                    }}
                  >
                    UAC 1.0
                  </button>
                  <button
                    className={`seg-btn ${deviceState.uacVersion === 1 ? 'active' : ''}`}
                    onClick={async () => {
                      if (
                        !deviceState.simulated &&
                        deviceState.uacVersion !== 1 &&
                        !window.confirm('Switching to UAC 2.0 (2d87:003b) will reboot USB and disconnect. Continue?')
                      ) {
                        return;
                      }
                      setDeviceState((s) => ({ ...s, uacVersion: 1 }));
                      await clientRef.current?.setUacVersion(1);
                    }}
                  >
                    UAC 2.0
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: LIVE HID PACKET SNIFFER */}
      {tab === 'sniffer' && (
        <>
          <section className="card">
            <div className="card-header">
              <div>
                <div className="card-title">
                  <Terminal size={16} color="var(--accent)" />
                  Raw HID Report 0x4B Command Workbench
                </div>
                <div className="card-subtitle">
                  Craft and send custom 64-byte vendor HID frames (<code className="inline">[0x4B, rw, opcode, len, ...body]</code>)
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <select
                value={rawRw}
                onChange={(e) => setRawRw(e.target.value as 'read' | 'write')}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12.5,
                }}
              >
                <option value="read">READ (0x80)</option>
                <option value="write">WRITE (0x01)</option>
              </select>

              <select
                value={rawOpcode}
                onChange={(e) => setRawOpcode(Number(e.target.value))}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12.5,
                }}
              >
                {Object.entries(OPCODE_NAMES).map(([code, name]) => (
                  <option key={code} value={Number(code)}>
                    0x{Number(code).toString(16).padStart(2, '0').toUpperCase()} — {name}
                  </option>
                ))}
              </select>

              <input
                type="text"
                placeholder="Optional hex payload (e.g. 09 00)"
                value={rawHexBody}
                onChange={(e) => setRawHexBody(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: 220,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12.5,
                }}
              />

              <button className="btn btn-primary" onClick={handleSendRaw}>
                Send Frame
              </button>
            </div>

            {rawResult && (
              <pre className="code-block" style={{ marginTop: 12 }}>
                {rawResult}
              </pre>
            )}
          </section>

          <section className="card">
            <div className="card-header">
              <div className="card-title">Live Wire Frame Dissector ({packets.length} captured)</div>
              <button className="btn btn-sm" onClick={() => setPackets([])}>
                Clear Log
              </button>
            </div>

            <div className="sniffer-log">
              {packets.length === 0 ? (
                <div style={{ padding: 24, color: 'var(--text-muted)', textAlign: 'center' }}>
                  No HID frames recorded yet. Interact with any PEQ or hardware control to inspect wire traffic.
                </div>
              ) : (
                packets.map((p) => (
                  <div key={p.id} className="pkt-row">
                    <span style={{ color: 'var(--text-muted)' }}>{p.timestamp}</span>
                    <span className={`pkt-dir ${p.direction}`}>{p.direction}</span>
                    <span style={{ color: '#fdba74' }}>{p.opcodeHex}</span>
                    <div>
                      <div style={{ color: 'var(--text-primary)' }}>{p.summary}</div>
                      <div className="pkt-hex">{p.hexPreview}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </>
      )}

      {/* TAB 4: REVERSE-ENGINEERED PROTOCOL SPEC */}
      {tab === 'protocol' && (
        <>
          <section className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Cayin RU3 USB HID Protocol Architecture (2d87:003b / 2d87:003a)</div>
                <div className="card-subtitle">
                  Hardware-verified against physical Cayin RU3 (Firmware <code className="inline">V1.0.3</code>, ESS
                  ES9069Q + SPV5068 RISC-V bridge)
                </div>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, marginBottom: 18 }}>
              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>1. Critical Finding: CMD 0x03 vs Byte-34 Preamp</span>
                </div>
                <p style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Generic Walkplay DACs use <code className="inline">CMD 0x03</code> for global preamp. On Cayin RU3,{' '}
                  <code className="inline">CMD 0x03</code> is wired to the <strong>Low / High Analog Gain</strong>{' '}
                  stage! Instead, RU3 stores a signed 8-bit integer <strong>per-slot preamp</strong> directly in{' '}
                  <code className="inline">payload[34]</code> of every <code className="inline">0x09</code> filter packet
                  (mirrored in RAM table <code className="inline">Slot 10</code>).
                </p>
              </div>

              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>2. Critical Finding: Q30 Negated Biquads</span>
                </div>
                <p style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  SPV5068 hardware DSP uses signed little-endian <strong>Q30</strong> (<code className="inline">2^30 = 0x40000000</code>)
                  at <strong>96 kHz</strong> with negated denominator feedback:{' '}
                  <code className="inline">[b0/a0, b1/a0, b2/a0, -a1/a0, -a2/a0]</code>. Official{' '}
                  <code className="inline">control.cayin.cn</code> mistakenly multiplies by <code className="inline">2^31 - 1</code>{' '}
                  without negating <code className="inline">a1, a2</code>, overflowing signed int32 on low-frequency
                  filters! This studio emits exact signed Q30 coefficients.
                </p>
              </div>

              <div className="ctrl-box">
                <div className="ctrl-head">
                  <span>3. 10-Slot EQ Memory Map &amp; Mode 0x1A</span>
                </div>
                <p style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  Slots <code className="inline">0..6</code> store factory presets (Jazz, Pop, Rock, Dance, R&amp;B,
                  Classical, Hip-Hop), <code className="inline">Slot 8</code> stores 10-band Custom GEQ, and{' '}
                  <code className="inline">Slot 9</code> stores 10-band Custom PEQ. Writing PEQ stages bands to{' '}
                  <code className="inline">Slot 9</code>, commits via <code className="inline">0x0A [09 00 00 00]</code>,
                  activates via <code className="inline">0x1A [09]</code>, and persists via <code className="inline">0x01</code>.
                </p>
              </div>
            </div>

            <h3 style={{ fontSize: 13.5, marginBottom: 8 }}>Interactive Q30 Wire Frame Encoder</h3>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <select
                value={calcBand.filterType}
                onChange={(e) => setCalcBand((b) => ({ ...b, filterType: e.target.value as FilterTypeName }))}
                style={{ background: 'var(--bg-input)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '6px 10px', fontFamily: 'var(--font-mono)', fontSize: 12 }}
              >
                {FILTER_TYPES.filter((f) => f.name !== 'BYPASS').map((f) => (
                  <option key={f.name} value={f.name}>{f.name}</option>
                ))}
              </select>
              <input
                type="number"
                value={calcBand.freq}
                onChange={(e) => setCalcBand((b) => ({ ...b, freq: Number(e.target.value) || 1000 }))}
                style={{ width: 100, background: 'var(--bg-input)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '6px 10px', fontFamily: 'var(--font-mono)', fontSize: 12 }}
                title="Frequency Hz"
              />
              <input
                type="number"
                step={0.1}
                value={calcBand.gain}
                onChange={(e) => setCalcBand((b) => ({ ...b, gain: Number(e.target.value) || 0 }))}
                style={{ width: 90, background: 'var(--bg-input)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '6px 10px', fontFamily: 'var(--font-mono)', fontSize: 12 }}
                title="Gain dB"
              />
              <input
                type="number"
                step={0.05}
                value={calcBand.q}
                onChange={(e) => setCalcBand((b) => ({ ...b, q: Number(e.target.value) || 0.71 }))}
                style={{ width: 90, background: 'var(--bg-input)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '6px 10px', fontFamily: 'var(--font-mono)', fontSize: 12 }}
                title="Q"
              />
              <input
                type="number"
                step={1}
                min={-16}
                max={16}
                value={calcPreamp}
                onChange={(e) => setCalcPreamp(Number(e.target.value) || 0)}
                style={{ width: 90, background: 'var(--bg-input)', border: '1px solid var(--border-subtle)', borderRadius: 6, padding: '6px 10px', fontFamily: 'var(--font-mono)', fontSize: 12 }}
                title="Preamp dB"
              />
            </div>
            <pre className="code-block" style={{ marginBottom: 18 }}>
              {`# 37-byte active prefix of 64-byte HID Output Report (0x4B):\n${calcWirePacket}`}
            </pre>

            <div style={{ overflowX: 'auto' }}>
              <table className="proto-table">
                <thead>
                  <tr>
                    <th>Opcode</th>
                    <th>Name</th>
                    <th>R/W</th>
                    <th>Payload / Wire Format</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><code>0x01</code></td>
                    <td>SAVE_EQ_TO_FLASH</td>
                    <td>W</td>
                    <td><code>4b 01 01 00</code> — Commits staged DSP EQ/settings to internal flash (~250ms settle)</td>
                  </tr>
                  <tr>
                    <td><code>0x03</code></td>
                    <td>GAIN_LEVEL</td>
                    <td>R/W</td>
                    <td><code>0</code> = Low Gain, <code>1</code> = High Gain (Analog gain switch, NOT preamp!)</td>
                  </tr>
                  <tr>
                    <td><code>0x09</code></td>
                    <td>PEQ_BAND</td>
                    <td>R/W</td>
                    <td>33B body: <code>[slot, band, 0, 0, b0..a2 (20B Q30 LE), freq_u16, q_u8_8, gain_i8_8, type_u8, preamp_i8, 0]</code></td>
                  </tr>
                  <tr>
                    <td><code>0x0A</code></td>
                    <td>APPLY_EQ_SLOT</td>
                    <td>W</td>
                    <td><code>4b 01 0a 04 &lt;slot&gt; 00 00 00</code> — Loads slot (e.g. <code>0x09</code>) into active DSP registers</td>
                  </tr>
                  <tr>
                    <td><code>0x0C</code></td>
                    <td>FIRMWARE_VERSION</td>
                    <td>R</td>
                    <td>ASCII string at offset 4 of HID report, e.g. <code>"V1.0.3"</code></td>
                  </tr>
                  <tr>
                    <td><code>0x11</code></td>
                    <td>DAC_FILTER</td>
                    <td>R/W</td>
                    <td>ESS ES9069Q digital filter <code>0..7</code> (MinPH, LinPH_Apo_FR, LinPH_FR, ...)</td>
                  </tr>
                  <tr>
                    <td><code>0x16</code></td>
                    <td>CHANNEL_BALANCE</td>
                    <td>R/W</td>
                    <td><code>0..10</code> = Center..R10 (1B); <code>L1..L10</code> = <code>[256-N, ff, ff, ff]</code> (4B int32 LE)</td>
                  </tr>
                  <tr>
                    <td><code>0x17</code></td>
                    <td>RESTORE_FACTORY</td>
                    <td>W</td>
                    <td><code>4b 01 17 00</code> — Resets filter, amp mode, and channel balance</td>
                  </tr>
                  <tr>
                    <td><code>0x1A</code></td>
                    <td>EQ_MODE</td>
                    <td>R/W</td>
                    <td><code>0</code>=OFF, <code>1..7</code>=Jazz..Hip-Hop, <code>8</code>=Custom GEQ, <code>9</code>=Custom PEQ</td>
                  </tr>
                  <tr>
                    <td><code>0x1D</code></td>
                    <td>AMP_WORK_MODE</td>
                    <td>W</td>
                    <td><code>0</code> = STD (Standard), <code>1</code> = HYP (Hyper Mode 560mW @ 32Ω)</td>
                  </tr>
                  <tr>
                    <td><code>0x1E</code></td>
                    <td>UAC_VERSION</td>
                    <td>R/W</td>
                    <td><code>0</code> = UAC 1.0 (<code>2d87:003a</code>), <code>1</code> = UAC 2.0 (<code>2d87:003b</code>)</td>
                  </tr>
                  <tr>
                    <td><code>0x1F</code></td>
                    <td>SCREEN_BRIGHTNESS</td>
                    <td>R/W</td>
                    <td><code>wire = level + 1</code> (UI <code>1..9</code> maps to wire <code>0x02..0x0A</code>)</td>
                  </tr>
                  <tr>
                    <td><code>0x20</code></td>
                    <td>SCREEN_AUTO_OFF</td>
                    <td>R/W</td>
                    <td><code>0..5</code> = 10s..60s, <code>6</code> = Never</td>
                  </tr>
                  <tr>
                    <td><code>0x22</code></td>
                    <td>OUTPUT_MODE</td>
                    <td>R/W</td>
                    <td><code>0</code> = PO (Phone Out), <code>1</code> = LO (Line Out)</td>
                  </tr>
                  <tr>
                    <td><code>0x23</code></td>
                    <td>VOLUME</td>
                    <td>R/W</td>
                    <td><code>0..100</code> hardware digital volume steps</td>
                  </tr>
                  <tr>
                    <td><code>0x24</code></td>
                    <td>THEME</td>
                    <td>R/W</td>
                    <td><code>0</code> = Theme 1, <code>2</code> = Theme 3</td>
                  </tr>
                  <tr>
                    <td><code>0xFF</code></td>
                    <td>ENTER_DFU_MODE</td>
                    <td>W</td>
                    <td>Reboots into <code>0666:0888</code> USB20 bootloader (512B frames, magic <code>55 AA 55 AA</code>)</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <div className="card-header">
              <div className="card-title">Linux CLI &amp; udev Permissions</div>
            </div>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>
              On Linux, install the included <code className="inline">udev/69-cayin-ru3.rules</code> file so Chromium
              WebHID and non-root <code className="inline">hidraw</code> tools can communicate with{' '}
              <code className="inline">2d87:003b</code> / <code className="inline">2d87:003a</code>:
            </p>
            <pre className="code-block" style={{ marginBottom: 14 }}>{UDEV_RULE_SNIPPET}</pre>

            <h3 style={{ fontSize: 13.5, marginBottom: 8 }}>Terminal CLI Usage</h3>
            <pre className="code-block">
              {`python3 tools/cayin_ru3_cli.py status
python3 tools/cayin_ru3_cli.py pull --slot 9
python3 tools/cayin_ru3_cli.py push profile.txt --ram-only
python3 tools/cayin_ru3_cli.py push profile.txt`}
            </pre>
          </section>
        </>
      )}

      {/* Import / Export Modal */}
      {ioModalOpen && (
        <div className="modal-backdrop" onClick={() => setIoModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 0 }}>
              <div className="card-title">Import / Export Profile (Equalizer APO / AutoEQ / Squiglink .txt / .cyeq)</div>
              <button className="btn btn-sm" onClick={() => setIoModalOpen(false)}>
                Close
              </button>
            </div>
            <textarea
              className="modal-textarea"
              value={ioText}
              onChange={(e) => setIoText(e.target.value)}
              placeholder="Paste Preamp / Filter lines (Equalizer APO / AutoEQ / Squiglink) or Cayin .cyeq JSON..."
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                Load From File (.txt / .cyeq)
                <input
                  type="file"
                  accept=".txt,.cyeq,.json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    file.text().then((t) => setIoText(t));
                  }}
                />
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(ioText);
                    setStatusMsg('Copied Equalizer APO / AutoEQ profile text to clipboard.');
                  }}
                >
                  Copy Text
                </button>
                <button className="btn btn-primary btn-sm" onClick={handleApplyImportedText}>
                  Load Into Editor
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
