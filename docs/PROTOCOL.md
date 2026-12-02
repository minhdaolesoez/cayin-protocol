# Cayin RU3 (`2d87:003b` / `2d87:003a`) USB HID Protocol Specification

Complete wire-level specification reverse-engineered from live **Cayin RU3** hardware (`Firmware V1.0.3`, **ESS ES9069Q** DAC + **SPV5068** dual-core RISC-V USB audio bridge) and cross-verified against USB HID descriptors and official Cayin Control (`control.cayin.cn`).

---

## 1. USB Enumeration & HID Descriptors

| Mode | Vendor ID | Product ID | Product String | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **UAC 2.0 (Default)** | `0x2D87` | `0x003B` | `Cayin RU3 (U2)` | High-Speed USB 2.0, PCM up to 384/768 kHz, DSD256/512 |
| **UAC 1.0 (Legacy/Console)** | `0x2D87` | `0x003A` | `Cayin RU3 (U1)` | Driverless console/legacy mode, PCM up to 96 kHz |
| **DFU / Bootloader** | `0x0666` | `0x0888` | `USB20` | Entered via opcode `0xFF`; uses 512-byte HID reports |

### Interface 0 — HID Control Endpoint
- **Endpoints**: `EP 6 IN (0x86)` Interrupt (64 bytes, `bInterval = 8`), `EP 5 OUT (0x05)` Interrupt (64 bytes, `bInterval = 8`)
- **74-Byte HID Report Descriptor**:
  - `Report ID 0x03` (Usage Page `0x000C` Consumer): Media & hardware volume keys
  - **`Report ID 0x4B` (`75`, `'K'`, Usage Page `0xFF01` Vendor Defined)**:
    - Input Report: `63` bytes (`Usage 0x01`) + `1` byte Report ID = `64` bytes
    - Output Report: `63` bytes (`Usage 0x02`) + `1` byte Report ID = `64` bytes
  - `Report ID 0x01` (Usage Page `0xFF01`): Secondary 63-byte vendor report (unused in normal RU3 runtime)

---

## 2. Command Frame Layout (`Report ID 0x4B`)

Every command is transmitted as a 64-byte HID Output Report (`0x4B` + 63 zero-padded payload bytes). Note that in browser WebHID (`device.sendReport(0x4B, payload)` and `inputreport` `event.data`), the `0x4B` Report ID is passed separately, so `payload[0]` corresponds to `hidraw[1]`.

| `hidraw` Byte | `WebHID` Byte | Field | Description |
| :---: | :---: | :--- | :--- |
| `0` | *(reportId)* | `report_id` | Always `0x4B` (`75`) |
| `1` | `0` | `direction` | `0x80` = **READ**, `0x01` = **WRITE** |
| `2` | `1` | `opcode` | Command code (`0x00`..`0x24`, `0xFF`) |
| `3` | `2` | `length / nonce` | Payload length on WRITE (`0..60`); echoed correlation nonce on `0x09` READ |
| `4..63` | `3..62` | `body` | Command parameters or response payload (`PAYLOAD_OFFSET = 3` in WebHID) |

### Timing Constraints
- **Inter-packet pacing**: `16 ms` (`1` HID polling interval) between consecutive writes.
- **Flash commit settle (`0x01`)**: `250 ms` quiet window required after `SAVE_EQ_TO_FLASH` (`4b 01 01 00`); commands sent earlier may be dropped while SPI flash erases/writes.

---

## 3. Complete Opcode Reference

| Opcode | Name | Dir | Request Body (`payload[3..]`) | Response Body (`payload[3..]`) & Semantics |
| :---: | :--- | :---: | :--- | :--- |
| `0x01` | `SAVE_EQ_TO_FLASH` | W | *(empty)* | Commits staged DSP EQ & control state to non-volatile flash. |
| `0x02` | `ADC_GAIN_OFFSET` | R | *(empty)* | Returns `0x00` on RU3 (no microphone ADC). |
| `0x03` | `GAIN_LEVEL` | R/W | `u8`: `0`=Low, `1`=High | **Analog Gain Stage** (`0` = Low Gain, `1` = High Gain). *Warning: NOT preamp!* |
| `0x09` | `PEQ_BAND` | R/W | 33-byte band struct (or `[slot, band, 0]` on short read) | Reads/writes 1 of 10 bands in `slot` (`0..9`), including Q30 biquad & slot preamp. |
| `0x0A` | `APPLY_EQ_SLOT` | W | `[slot, 0x00, 0x00, 0x00]` | Loads staged 10-band coefficients of `slot` into active SPV5068 DSP registers. |
| `0x0C` | `FIRMWARE_VERSION` | R | *(empty)* | Null-terminated ASCII string, e.g. `"V1.0.3"` (`56 31 2e 30 2e 33 00`). |
| `0x11` | `DAC_FILTER` | R/W | `u8`: `0..7` | ESS ES9069Q digital reconstruction filter (`0..7`, see Section 5). |
| `0x14` | `DEVICE_NAME` | R/W | `[len, ...ascii]` | Custom USB product string (returns `len=0` when factory default). |
| `0x16` | `CHANNEL_BALANCE` | R/W | `0..10` (`[val]`) or `-10..-1` (`[256+val, 0xff, 0xff, 0xff]`) | Left/Right attenuation balance (`L10`..`Center(0)`..`R10`). Read returns 1 byte (`0..10` or `246..255`). |
| `0x17` | `RESTORE_FACTORY` | W | *(empty)* | Restores DAC filter, amp mode, and channel balance to factory defaults. |
| `0x1A` | `EQ_MODE` | R/W | `u8`: `0..9` | Active EQ mode (`0`=OFF, `1..7`=Factory Presets, `8`=Custom GEQ, `9`=Custom PEQ). |
| `0x1D` | `AMP_WORK_MODE` | W | `u8`: `0`=STD, `1`=HYP | Amplifier rail drive (`0` = Standard, `1` = Hyper Mode 560 mW @ 32Ω). Write-only on `V1.0.3`. |
| `0x1E` | `UAC_VERSION` | R/W | `u8`: `0`=UAC1, `1`=UAC2 | Switches between UAC 1.0 (`2d87:003a`) and UAC 2.0 (`2d87:003b`); triggers USB re-enumeration. |
| `0x1F` | `SCREEN_BRIGHTNESS`| R/W | `u8`: `2..10` (`level + 1`) | IPS screen brightness UI level `1..9` (`wire = level + 1`). Note: factory fresh may read `0x01` -> clamp `max(1, raw-1)`. |
| `0x20` | `SCREEN_AUTO_OFF` | R/W | `u8`: `0..6` | IPS screen timeout: `0`=10s, `1`=20s, `2`=30s, `3`=40s, `4`=50s, `5`=60s, `6`=Never. |
| `0x22` | `OUTPUT_MODE` | R/W | `u8`: `0`=PO, `1`=LO | `0` = Phone Out (variable volume), `1` = Line Out (fixed full-scale output). |
| `0x23` | `VOLUME` | R/W | `u8`: `0..100` | Master 100-step hardware volume (`0`..`100`). |
| `0x24` | `THEME` | R/W | `u8`: `0` or `2` | On-device IPS screen UI theme (`0` = Theme 1, `2` = Theme 2). |
| `0xFF` | `ENTER_UPDATE_MODE`| W | *(empty)* | Reboots SPV5068 into `0666:0888` DFU bootloader mode. |

---

## 4. Parametric EQ Memory Map & `0x09` Packet Format

### 4.1 Ten-Slot EQ Bank Architecture

| `EQ_MODE` (`0x1A`) | Mode Name | `0x09` Flash `slot` | Factory Preamp (`payload[34]`) | Band Gains (`32, 64, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz`) |
| :---: | :--- | :---: | :---: | :--- |
| `0` | **OFF (Bypass)** | — | — | Bit-perfect hardware EQ bypass |
| `1` | **Jazz** | `0` | `-4 dB` (`0xFC`) | `[0, 0, 0, +4, +4, +4, 0, +2, +3, +4]` |
| `2` | **Pop** | `1` | `-1 dB` (`0xFF`) | `[+3, +1, 0, -2, -4, -4, -2, 0, +1, +2]` |
| `3` | **Rock** | `2` | `-3 dB` (`0xFD`) | `[-2, 0, +2, +4, -2, -2, 0, 0, +4, +4]` |
| `4` | **Dance** | `3` | `-3 dB` (`0xFD`) | `[-2, +3, +4, +1, -2, -2, 0, 0, +4, +4]` |
| `5` | **R&B** | `4` | `-3 dB` (`0xFD`) | `[+2, +2, +1, 0, +1, +2, +1, 0, -1, -2]` |
| `6` | **Classical** | `5` | `-8 dB` (`0xF8`) | `[0, +8, +8, +4, 0, 0, 0, 0, +2, +2]` |
| `7` | **Hip-Hop** | `6` | `-5 dB` (`0xFB`) | `[+4, +3, +2, 0, +1, +2, 0, +1, +2, +1]` |
| `8` | **Custom GEQ** | `8` | `0 dB` (user) | Editable 10-band Graphic EQ (`Q = 1.4`) |
| `9` | **Custom PEQ** | `9` | `i8` dB (user) | Editable 10-band Parametric EQ |

### 4.2 `0x09` Band Frame Layout (36 Active Payload Bytes)

| `WebHID` Offset | `hidraw` Offset | Type | Field | Description |
| :---: | :---: | :---: | :--- | :--- |
| `0` | `1` | `u8` | `rw` | `0x01` (WRITE) or `0x80` (READ) |
| `1` | `2` | `u8` | `opcode` | `0x09` (`PEQ_BAND`) |
| `2` | `3` | `u8` | `len / nonce` | `0x21` (`33`) on WRITE; echoed correlation `nonce` on READ |
| `3` | `4` | `u8` | `slot` | EQ bank index (`0x09` = `PEQ_CUSTOM`, `0x08` = `GEQ_CUSTOM`) |
| `4` | `5` | `u8` | `band_index` | Band index `0..9` |
| `5..6` | `6..7` | `u8[2]` | `reserved` | `0x00, 0x00` |
| `7..10` | `8..11` | `i32 LE` | `b0_q30` | `round((b0 / a0) * 2^30)` (`0x40000000 == +1.0`) |
| `11..14` | `12..15` | `i32 LE` | `b1_q30` | `round((b1 / a0) * 2^30)` |
| `15..18` | `16..19` | `i32 LE` | `b2_q30` | `round((b2 / a0) * 2^30)` |
| `19..22` | `20..23` | `i32 LE` | `neg_a1_q30` | `round((-a1 / a0) * 2^30)` *(negated feedback!)* |
| `23..26` | `24..27` | `i32 LE` | `neg_a2_q30` | `round((-a2 / a0) * 2^30)` *(negated feedback!)* |
| `27..28` | `28..29` | `u16 LE` | `freq_hz` | Center/corner frequency in Hz (`20..20000`) |
| `29..30` | `30..31` | `u16 LE` | `q_raw` | `round(Q * 256)` (unsigned U8.8 fixed-point) |
| `31..32` | `32..33` | `i16 LE` | `gain_raw` | `round(gain_dB * 256)` (signed Q8.8 fixed-point) |
| `33` | `34` | `u8` | `filter_type` | `0`=BYPASS, `1`=LowShelf, `2`=Peak, `3`=HighShelf, `4`=LowPass, `5`=HighPass |
| `34` | `35` | `i8` | `slot_preamp` | **Per-slot integer preamp in dB** (`-16..+16`, two's complement) |
| `35` | `36` | `u8` | `end` | `0x00` |

### 4.3 Two Hardware Findings & Official Web App Bugs

1. **Undocumented Hardware Per-Slot Preamp (`payload[34]`)**:
   - Official `control.cayin.cn` hides its global gain slider (`show-global-gain: false`) and always writes `0x00` at `payload[34]`.
   - Probing live RU3 silicon (`V1.0.3`) revealed an adjacent RAM array at `Slot 10` holding the 10 per-slot preamps (`[-4, -1, -3, -3, -8, -9, -5, 0, 0, 0]`). Writing a signed `i8` preamp (e.g. `0xFC = -4 dB`) into `payload[34]` of `Slot 9` updates both `Slot 9` readback and the `Slot 10` preamp table immediately—giving full hardware preamp support without touching `CMD 0x03` (Low/High analog gain)!
2. **Official Web App Q31 Signed Overflow Bug**:
   - Factory biquad coefficients in RU3 flash (`00 00 00 40 ...`) use **signed Q30** (`2^30 = 1,073,741,824`) at `Fs = 96,000 Hz` with negated `a1, a2` (`[b0/a0, b1/a0, b2/a0, -a1/a0, -a2/a0]`).
   - Official `control.cayin.cn` mistakenly scales coefficients by `2^31 - 1` (`2,147,483,647`) without negating `a1, a2`. Because `|b1/a0|` and `|a1/a0|` approach `2.0` at low frequencies, multiplying by `2^31` overflows 32-bit signed integers! This repository's SDK and CLI use true signed Q30 negated encoding.

---

## 5. ESS ES9069Q Digital Reconstruction Filters (`0x11`)

| Value | Code | Name |
| :---: | :--- | :--- |
| `0` | `MinPH` | Minimum Phase |
| `1` | `LinPH_Apo_FR` | Linear Phase Apodizing Fast Roll-Off |
| `2` | `LinPH_FR` | Linear Phase Fast Roll-Off |
| `3` | `LinPH_FR_LR` | Linear Phase Fast Roll-Off Low Ripple |
| `4` | `LinPH_SR` | Linear Phase Slow Roll-Off |
| `5` | `MinPH_FR` | Minimum Phase Fast Roll-Off |
| `6` | `MinPH_SR` | Minimum Phase Slow Roll-Off |
| `7` | `MinPH_SR_LD` | Minimum Phase Slow Roll-Off Low Dispersion |
