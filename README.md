# Cayin RU3 Protocol Studio (`2d87:003b` / `2d87:003a`)

Reverse-engineered USB HID / WebHID protocol specification, TypeScript SDK, interactive browser demo studio, and zero-dependency Linux CLI for the **Cayin RU3** portable DAC/Amp (**ESS ES9069Q** + **SPV5068** dual-core RISC-V USB audio bridge).

- **Live Demo Website (WebHID + Hardware Simulator)**: `https://minhdaolesoez.github.io/cayin-protocol/`
- **Full Wire Specification**: [`docs/PROTOCOL.md`](./docs/PROTOCOL.md)
- **TypeScript Protocol SDK**: [`src/protocol/`](./src/protocol/)
- **Linux `hidraw` Terminal CLI**: [`tools/cayin_ru3_cli.py`](./tools/cayin_ru3_cli.py)

---

## Features

- **10-Band Parametric EQ Studio (`Slot 9` / `PEQ_CUSTOM`)**:
  - Interactive draggable SVG frequency response curve (`20 Hz – 20 kHz` at `96 kHz` DSP rate).
  - True signed **Q30** fixed-point biquad encoding (`2^30`, negated feedback `-a1/a0, -a2/a0`) matching SPV5068 silicon bit-for-bit.
  - Hardware per-slot integer **Preamp (`-16..+16 dB`)** via byte `34` of `0x09` frames + automatic clipping headroom calculator.
  - Supports `Peak (PK)`, `LowShelf (LSC)`, `HighShelf (HSC)`, `LowPass (LPQ)`, `HighPass (HPQ)`, and `Bypass`, plus switching across all 10 hardware EQ modes (`OFF`, `Jazz`, `Pop`, `Rock`, `Dance`, `R&B`, `Classical`, `Hip-Hop`, `Custom GEQ`, `Custom PEQ`).
  - Bidirectional **Equalizer APO / AutoEQ / Squiglink `.txt`** and **Cayin `.cyeq`** import & export.
- **Full Hardware & DAC Register Control**:
  - Master 100-step hardware volume (`0x23`), `STD` / `HYP` (560 mW @ 32Ω) amplifier mode (`0x1D`), `PO` / `LO` output stage (`0x22`), `Low` / `High` analog gain (`0x03`), all 8 **ESS ES9069Q** digital filters (`0x11`), `L10..R10` channel balance (`0x16`), OLED brightness (`0x1F`), auto-off timer (`0x20`), theme (`0x24`), and `UAC 1.0 / 2.0` (`0x1E`).
- **Live HID `0x4B` Packet Sniffer & Raw Workbench**:
  - Real-time 64-byte USB HID interrupt frame dissector + custom `READ (0x80)` / `WRITE (0x01)` raw command sender.
  - Includes a cycle-accurate **Cayin RU3 `V1.0.3` Simulator** when opened without physical hardware attached.

---

## Key Reverse-Engineering Findings

1. **`CMD 0x03` is Analog Gain (`Low`/`High`), NOT Global Preamp**:
   - Generic Walkplay SPV5068 DACs use opcode `0x03` for digital preamp. On Cayin RU3, `0x03` switches the analog Low/High gain stage (`0` = Low, `1` = High).
   - Instead, RU3 stores a signed `i8` **per-slot integer preamp** in `payload[34]` of each `0x09` filter packet (mirrored in an adjacent firmware table at `Slot 10`), enabling full hardware preamp control without disturbing analog gain.
2. **True Q30 Negated Biquad Format vs Official Web App Overflow**:
   - Factory biquads on RU3 (`0x40000000 == 1.0`) use signed Q30 (`2^30`) at `96 kHz` with negated `a1, a2`. Official `control.cayin.cn` scales by `2^31 - 1` without negating feedback terms, overflowing signed `int32` on low-frequency filters. Both this SDK and CLI emit exact signed Q30 coefficients.

---

## Quick Start

### 1. Run the WebHID Demo Studio Locally

```bash
npm install
npm test
npm run dev
```

Open in **Chrome**, **Edge**, **Brave**, or **Chromium** (or Firefox with the WebHID extension) over `localhost` or HTTPS and click **Connect Cayin RU3 (WebHID)**.

### 2. Linux `udev` Permissions (WebHID & `hidraw`)

```bash
sudo cp udev/69-cayin-ru3.rules /etc/udev/rules.d/69-cayin-ru3.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=hidraw --action=change
```

### 3. Standalone Linux `hidraw` CLI

```bash
python3 tools/cayin_ru3_cli.py status
python3 tools/cayin_ru3_cli.py pull
python3 tools/cayin_ru3_cli.py push profile.txt
```
