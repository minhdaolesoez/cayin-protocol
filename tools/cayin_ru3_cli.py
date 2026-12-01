#!/usr/bin/env python3
"""
Zero-dependency Linux hidraw CLI for the Cayin RU3 (2d87:003b UAC 2.0 / 2d87:003a UAC 1.0).
Supports standard AutoEQ / Equalizer APO .txt profiles.

Usage:
  python3 tools/cayin_ru3_cli.py status
  python3 tools/cayin_ru3_cli.py pull [--slot 9]
  python3 tools/cayin_ru3_cli.py push profile.txt [--ram-only]
  python3 tools/cayin_ru3_cli.py set --volume 45 --filter 2 --gain low --mode hyp --eq 9
"""

import argparse
import glob
import math
import os
import re
import select
import struct
import sys
import time

VID_CAYIN = "00002D87"
PIDS_RU3 = ("0000003A", "0000003B")
REPORT_ID = 0x4B
Q30 = 1 << 30
FS = 96000.0
DEFAULT_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]

EQ_MODES = {
    0: "OFF", 1: "Jazz", 2: "Pop", 3: "Rock", 4: "Dance",
    5: "R&B", 6: "Classical", 7: "Hip-Hop", 8: "Custom GEQ", 9: "Custom PEQ",
}
ES9069Q_FILTERS = {
    0: "Minimum Phase (MinPH)",
    1: "Linear Phase Apodizing Fast (LinPH_Apo_FR)",
    2: "Linear Phase Fast Roll-Off (LinPH_FR)",
    3: "Linear Phase Fast Low-Ripple (LinPH_FR_LR)",
    4: "Linear Phase Slow Roll-Off (LinPH_SR)",
    5: "Minimum Phase Fast Roll-Off (MinPH_FR)",
    6: "Minimum Phase Slow Roll-Off (MinPH_SR)",
    7: "Minimum Phase Low Dispersion (MinPH_SR_LD)",
}
TYPE_TO_APO = {0: "PK", 1: "LSC", 2: "PK", 3: "HSC", 4: "LPQ", 5: "HPQ"}


def find_ru3_hidraw() -> str:
    for uevent_path in sorted(glob.glob("/sys/class/hidraw/hidraw*/device/uevent")):
        try:
            txt = open(uevent_path).read().upper()
        except OSError:
            continue
        if any(f"{VID_CAYIN}:{pid}" in txt for pid in PIDS_RU3):
            dev_name = uevent_path.split("/")[4]
            return f"/dev/{dev_name}"
    raise RuntimeError("Cayin RU3 (2d87:003b / 2d87:003a) not found on /dev/hidraw*")


def compute_q30_biquad(ftype: int, freq: float, gain_db: float, q: float) -> bytes:
    if ftype == 0:
        return struct.pack("<5i", Q30, 0, 0, 0, 0)
    f = min(max(freq, 1.0), FS * 0.4995)
    q = max(0.05, q)
    w0 = 2.0 * math.pi * f / FS
    cw = math.cos(w0)
    sw = math.sin(w0)
    alpha = sw / (2.0 * q)
    A = 10.0 ** (gain_db / 40.0)
    tsaa = 2.0 * math.sqrt(A) * alpha

    if ftype == 2:  # PK
        b0, b1, b2 = 1 + alpha * A, -2 * cw, 1 - alpha * A
        a0, a1, a2 = 1 + alpha / A, -2 * cw, 1 - alpha / A
    elif ftype == 1:  # LSC
        b0 = A * ((A + 1) - (A - 1) * cw + tsaa)
        b1 = 2 * A * ((A - 1) - (A + 1) * cw)
        b2 = A * ((A + 1) - (A - 1) * cw - tsaa)
        a0 = (A + 1) + (A - 1) * cw + tsaa
        a1 = -2 * ((A - 1) + (A + 1) * cw)
        a2 = (A + 1) + (A - 1) * cw - tsaa
    elif ftype == 3:  # HSC
        b0 = A * ((A + 1) + (A - 1) * cw + tsaa)
        b1 = -2 * A * ((A - 1) + (A + 1) * cw)
        b2 = A * ((A + 1) + (A - 1) * cw - tsaa)
        a0 = (A + 1) - (A - 1) * cw + tsaa
        a1 = 2 * ((A - 1) - (A + 1) * cw)
        a2 = (A + 1) - (A - 1) * cw - tsaa
    elif ftype == 4:  # LPQ
        b0, b1, b2 = (1 - cw) / 2, 1 - cw, (1 - cw) / 2
        a0, a1, a2 = 1 + alpha, -2 * cw, 1 - alpha
    elif ftype == 5:  # HPQ
        b0, b1, b2 = (1 + cw) / 2, -(1 + cw), (1 + cw) / 2
        a0, a1, a2 = 1 + alpha, -2 * cw, 1 - alpha
    else:
        return struct.pack("<5i", Q30, 0, 0, 0, 0)

    vals = [b0 / a0, b1 / a0, b2 / a0, -a1 / a0, -a2 / a0]
    words = [int(round(v * Q30)) for v in vals]
    return struct.pack("<5i", *words)


class Ru3Hid:
    def __init__(self, path: str):
        self.path = path
        self.fd = os.open(path, os.O_RDWR | os.O_NONBLOCK)

    def close(self):
        os.close(self.fd)

    def drain(self):
        while select.select([self.fd], [], [], 0.005)[0]:
            os.read(self.fd, 64)

    def tx(self, payload: list[int] | bytes):
        self.drain()
        raw = bytes([REPORT_ID]) + bytes(payload) + bytes(63 - len(payload))
        os.write(self.fd, raw)

    def query(self, payload: list[int] | bytes, timeout=0.15) -> bytes:
        self.tx(payload)
        if select.select([self.fd], [], [], timeout)[0]:
            return os.read(self.fd, 64)
        raise TimeoutError(f"Timeout waiting for RU3 reply to {bytes(payload[:4]).hex(' ')}")

    def read_reg(self, opcode: int) -> int:
        rx = self.query([0x80, opcode, 0x00])
        return rx[4]

    def write_byte(self, opcode: int, val: int):
        self.tx([0x01, opcode, 0x01, val & 0xFF])
        time.sleep(0.02)


def cmd_status(dev: Ru3Hid):
    rx_ver = dev.query([0x80, 0x0C, 0x00])
    fw = rx_ver[4:].split(b"\x00", 1)[0].decode("ascii", "replace")
    eq_mode = dev.read_reg(0x1A)
    uac = dev.read_reg(0x1E)
    flt = dev.read_reg(0x11)
    gain = dev.read_reg(0x03)
    vol = dev.read_reg(0x23)
    bright = max(1, min(9, dev.read_reg(0x1F) - 1))
    auto_off = dev.read_reg(0x20)
    out_mode = dev.read_reg(0x22)
    bal_raw = dev.read_reg(0x16)
    bal = bal_raw if bal_raw <= 10 else -(256 - bal_raw) if bal_raw >= 246 else 0

    print(f"Device Path      : {dev.path}")
    print(f"Firmware Version : {fw}")
    print(f"USB Audio Class  : {'UAC 2.0 (2d87:003b)' if uac == 1 else 'UAC 1.0 (2d87:003a)'}")
    print(f"Hardware Volume  : {vol} / 100")
    print(f"Output Mode      : {'LO (Line Out)' if out_mode == 1 else 'PO (Phone Out)'}")
    print(f"Analog Gain      : {'High (1)' if gain == 1 else 'Low (0)'}")
    print(f"Active EQ Mode   : {eq_mode} ({EQ_MODES.get(eq_mode, 'Unknown')})")
    print(f"ES9069Q Filter   : {flt} ({ES9069Q_FILTERS.get(flt, 'Unknown')})")
    print(f"Channel Balance  : {'Center (0)' if bal == 0 else f'L{-bal}' if bal < 0 else f'R{bal}'}")
    print(f"OLED Brightness  : {bright} / 9")
    print(f"OLED Auto-Off    : {['10s','20s','30s','40s','50s','60s','Never'][min(6, auto_off)]}")


def cmd_pull(dev: Ru3Hid, slot: int):
    preamp = 0
    lines = []
    for b in range(10):
        nonce = (b + 1) & 0xFF
        rx = dev.query([0x80, 0x09, nonce, slot, b, 0x00])
        if b == 0:
            preamp = struct.unpack_from("<b", rx, 35)[0]
        freq = struct.unpack_from("<H", rx, 28)[0]
        q = round(struct.unpack_from("<H", rx, 30)[0] / 256.0, 2)
        gain = round(struct.unpack_from("<h", rx, 32)[0] / 256.0, 2)
        ftype = rx[34]
        state = "OFF" if ftype == 0 else "ON"
        token = TYPE_TO_APO.get(ftype, "PK")
        if ftype == 0:
            gain = 0.0
        lines.append(f"Filter {b + 1}: {state} {token} Fc {freq} Hz Gain {gain:g} dB Q {q:g}")
    print(f"Preamp: {preamp} dB")
    print("\n".join(lines))


def parse_apo_file(path: str):
    txt = sys.stdin.read() if path == "-" else open(path).read()
    preamp = 0
    bands = []
    tok_map = {"PK": 2, "LSC": 1, "LS": 1, "LSQ": 1, "HSC": 3, "HS": 3, "HSQ": 3, "LPQ": 4, "LP": 4, "HPQ": 5, "HP": 5}
    for line in txt.splitlines():
        line = line.strip()
        m_pre = re.match(r"^Preamp:\s*([+-]?\d+(?:\.\d+)?)\s*dB", line, re.I)
        if m_pre:
            preamp = max(-16, min(16, int(round(float(m_pre.group(1))))))
            continue
        m_flt = re.match(
            r"^Filter\s+\d+:\s*(ON|OFF)\s+([A-Za-z]+)\s+Fc\s+(\d+(?:\.\d+)?)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB)?(?:\s+Q\s+(\d+(?:\.\d+)?))?",
            line,
            re.I,
        )
        if m_flt and len(bands) < 10:
            on = m_flt.group(1).upper() == "ON"
            tcode = tok_map.get(m_flt.group(2).upper(), 2)
            freq = max(20, min(20000, int(round(float(m_flt.group(3))))))
            gain = max(-16.0, min(16.0, float(m_flt.group(4) or 0.0)))
            q = max(0.1, min(10.0, float(m_flt.group(5) or 0.71)))
            bands.append((on, tcode, freq, gain, q))
    while len(bands) < 10:
        idx = len(bands)
        bands.append((True, 2, DEFAULT_FREQS[idx], 0.0, 0.71))
    return preamp, bands


def cmd_push(dev: Ru3Hid, path: str, ram_only: bool):
    preamp, bands = parse_apo_file(path)
    for idx, (on, tcode, freq, gain, q) in enumerate(bands):
        eff_type = tcode if on else (2 if tcode in (4, 5) else tcode)
        eff_gain = gain if (on and eff_type in (1, 2, 3)) else 0.0
        q30 = compute_q30_biquad(eff_type if on else 0, freq, eff_gain, q)
        body = bytearray(33)
        body[0] = 9  # Slot 9 = PEQ_CUSTOM
        body[1] = idx
        body[4:24] = q30
        struct.pack_into("<H", body, 24, freq)
        struct.pack_into("<H", body, 26, int(round(q * 256)) & 0xFFFF)
        struct.pack_into("<h", body, 28, int(round((gain if on else 0.0) * 256)))
        body[30] = eff_type if on else 0
        body[31] = preamp & 0xFF
        dev.tx([0x01, 0x09, 33] + list(body))
        time.sleep(0.02)

    dev.tx([0x01, 0x0A, 0x04, 0x09, 0x00, 0x00, 0x00])
    time.sleep(0.03)
    dev.tx([0x01, 0x1A, 0x01, 0x09])
    time.sleep(0.03)
    if not ram_only:
        dev.tx([0x01, 0x01, 0x00])
        time.sleep(0.25)
    print(f"{'Applied to RAM' if ram_only else 'Saved to Flash'} (Slot 9, Preamp {preamp:+d} dB).")


def main():
    ap = argparse.ArgumentParser(description="Cayin RU3 USB HID Control CLI")
    ap.add_argument("--hidraw", help="Explicit /dev/hidrawX path")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("status", help="Read all RU3 hardware registers")
    p_pull = sub.add_parser("pull", help="Read 10-band EQ slot in Equalizer APO / AutoEQ format")
    p_pull.add_argument("--slot", type=int, default=9, help="Slot index (9=Custom PEQ, 8=Custom GEQ, 0..6=Presets)")

    p_push = sub.add_parser("push", help="Write Equalizer APO / AutoEQ .txt profile to Slot 9")
    p_push.add_argument("file", help="Path to .txt profile or '-' for stdin")
    p_push.add_argument("--ram-only", action="store_true", help="Audition in DSP RAM without writing flash")

    p_set = sub.add_parser("set", help="Modify RU3 hardware settings")
    p_set.add_argument("--volume", type=int, choices=range(0, 101))
    p_set.add_argument("--filter", type=int, choices=range(0, 8))
    p_set.add_argument("--gain", choices=["low", "high"])
    p_set.add_argument("--mode", choices=["std", "hyp"])
    p_set.add_argument("--eq", type=int, choices=range(0, 10))
    p_set.add_argument("--brightness", type=int, choices=range(1, 10))

    args = ap.parse_args()
    dev = Ru3Hid(args.hidraw or find_ru3_hidraw())
    try:
        if args.cmd == "status":
            cmd_status(dev)
        elif args.cmd == "pull":
            cmd_pull(dev, args.slot)
        elif args.cmd == "push":
            cmd_push(dev, args.file, args.ram_only)
        elif args.cmd == "set":
            if args.volume is not None:
                dev.write_byte(0x23, args.volume)
            if args.filter is not None:
                dev.write_byte(0x11, args.filter)
            if args.gain is not None:
                dev.write_byte(0x03, 1 if args.gain == "high" else 0)
            if args.mode is not None:
                dev.write_byte(0x1D, 1 if args.mode == "hyp" else 0)
            if args.eq is not None:
                dev.write_byte(0x1A, args.eq)
            if args.brightness is not None:
                dev.write_byte(0x1F, args.brightness + 1)
            cmd_status(dev)
    finally:
        dev.close()


if __name__ == "__main__":
    main()
