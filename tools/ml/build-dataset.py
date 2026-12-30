#!/usr/bin/env python3
"""
build-dataset.py — P2 Phase B (16/10/2026): dataset builder cho retrain NN tu journal THAT.

Nguon: shared journal tren nhanh `data` (shared/<group>/log.jsonl) — su kien position
dong that (type='trade', outcome TP/SL/TIME/MANUAL, rMultiple that), khong phai proxy 4h.

Quy trinh:
  1. Tai 3 log shared tu GitHub (nhanh data).
  2. Dedup theo signalId, tier va lan mo; log cu dung khoa gia + ts.
  3. Nhan: win = rMultiple > 0 (R theo gia, chua tru phi).
  4. Features tai thoi diem vao lenh (khong lookahead):
       symbol, direction, session (Sydney/Tokyo/London/NewYork theo dung dinh nghia
       app — gio dia phuong cua tung san), hour_vn, dow_vn, entry.
  5. CONG 100 MAU (thiet ke vong Kaizen): duoi 100 -> KHONG train, chi bao cao.

Ghi chu trung thuc:
  - Cac feature gia (EMA20/ROC10/RSI14...) can nen lich su tai thoi diem vao lenh,
    hien chua co nguon lich su intraday cho XAUUSD/forex -> de trong, KHONG bia.
  - Khi du 100+ mau: danh gia out-of-sample theo thoi gian truoc khi de xuat train.

Chay: python3 tools/ml/build-dataset.py [--out dataset.json]
"""
import argparse
import csv
import json
import math
import re
import subprocess
import sys
import urllib.request
from collections import Counter
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo

REPO = "hayhahen-ui/mt5-mrbit-2026"
GROUPS = ["NX-COM7C", "NX-DEPK0", "NX-WSAPH"]
MIN_SAMPLES = 100  # cong toi thieu theo thiet ke Phase B
SYMBOLS = set("XAUUSD XAGUSD EURUSD GBPUSD USDJPY AUDUSD NZDUSD USDCAD USDCHF EURJPY GBPJPY EURGBP".split())
FIELDS = ["ts", "entry_utc", "close_utc", "symbol", "direction", "entry", "exit", "lot",
          "outcome", "r_multiple", "label_win", "session", "hour_vn", "dow_vn"]

# Dinh nghia phien — mirror src/lib/sessions.ts
SESSIONS = [
    ("Sydney", "Australia/Sydney", 9, 17),
    ("Tokyo", "Asia/Tokyo", 9, 18),
    ("London", "Europe/London", 8, 17),
    ("New York", "America/New_York", 8, 17),
]
VN = timezone(timedelta(hours=7))


def sessions_at(ts_ms: int) -> list:
    dt_utc = datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc)
    ny = dt_utc.astimezone(ZoneInfo("America/New_York"))
    if (ny.weekday() == 4 and ny.hour >= 17) or ny.weekday() == 5 or (ny.weekday() == 6 and ny.hour < 17):
        return []
    out = []
    for label, tz, open_h, close_h in SESSIONS:
        local = dt_utc.astimezone(ZoneInfo(tz))
        h = local.hour + local.minute / 60
        if local.weekday() < 5 and open_h <= h < close_h:
            out.append(label)
    return out


def fetch_log(group: str, ref=None) -> list:
    path = f"shared/{group}/log.jsonl"
    if ref:
        data = subprocess.check_output(["git", "show", f"{ref}:{path}"], stderr=subprocess.DEVNULL)
    else:
        data = fetch_remote(group)
    return [json.loads(line) for line in data.decode("utf-8-sig").splitlines() if line.strip()]


def fetch_remote(group: str) -> bytes:
    url = f"https://raw.githubusercontent.com/{REPO}/data/shared/{group}/log.jsonl"
    req = urllib.request.Request(url, headers={"User-Agent": "mt5-mrbit-2026-p2"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def dedup_trades(trades: list) -> list:
    identified = {}
    legacy = {}
    known_tiers = {}
    for event in trades:
        old_key = tuple(event.get(k) for k in ("symbol", "direction", "entry", "exit", "ts"))
        tier = event.get("tier")
        if not tier:
            # Backfill cu ghi tier dau note ("[auto] TP2 ...").
            m = re.match(r"^(?:\[auto\]\s*)?(TP[123]|SINGLE)\b", event.get("note") or "")
            tier = m.group(1) if m else None
        if event.get("signalId"):
            key = (event["signalId"], tier, event.get("entryTs"))
            bucket = identified
            known_tiers.setdefault(old_key, set()).add(tier)
        else:
            bucket = legacy.setdefault(old_key, {})
            key = tier
        if key not in bucket or bucket[key].get("rMultiple") is None:
            bucket[key] = event

    rows = list(identified.values())
    for old_key, by_tier in legacy.items():
        known = known_tiers.get(old_key, set())
        for tier, event in by_tier.items():
            if tier in known or (tier is None and (known or len(by_tier) > 1)):
                continue
            rows.append(event)
    return rows


def reject_reason(e):
    start, end = e.get("entryTs"), e.get("ts")
    if type(start) is not int or type(end) is not int or not 10**12 <= start <= end < 10**13:
        return "missing_or_invalid_entry_close_ms"
    if e.get("symbol") not in SYMBOLS or e.get("direction") not in ("BUY", "SELL"):
        return "scope"
    if e.get("outcome") not in ("TP", "SL", "BE", "TIME", "MANUAL"):
        return "outcome"
    for field in ("entry", "exit", "lot", "rMultiple"):
        n = e.get(field)
        if type(n) not in (int, float) or not math.isfinite(n) or (field != "rMultiple" and n <= 0):
            return field
    return None


def utc_iso(ms):
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).isoformat(timespec="milliseconds")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out")
    parser.add_argument("--csv")
    parser.add_argument("--ref", help="Local git data commit, no network")
    args = parser.parse_args()
    ref = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options",
                                   args.ref + "^{commit}"], text=True).strip() if args.ref else None

    events = []
    for g in GROUPS:
        try:
            events.extend(fetch_log(g, ref))
        except (OSError, ValueError, subprocess.CalledProcessError):
            print("Incomplete shared journal, refusing partial dataset.", file=sys.stderr)
            return 1

    trades = [e for e in events if e.get("type") == "trade"]
    uniq = dedup_trades(trades)
    dups = len(trades) - len(uniq)

    samples = []
    excluded = Counter()
    for e in uniq:
        reason = reject_reason(e)
        if reason:
            excluded[reason] += 1
            continue
        r = e.get("rMultiple")
        ts = e["entryTs"]
        dt_vn = datetime.fromtimestamp(ts / 1000, tz=VN)
        sess = sessions_at(ts)
        samples.append({
            "ts": ts,
            "entry_utc": utc_iso(ts),
            "close_utc": utc_iso(e["ts"]),
            "symbol": e.get("symbol"),
            "direction": e.get("direction"),
            "entry": e.get("entry"),
            "exit": e.get("exit"),
            "lot": e.get("lot"),
            "outcome": e.get("outcome"),
            "r_multiple": r,
            "label_win": 1 if r > 0 else 0,
            # features tai thoi diem vao (khong lookahead)
            "session": "+".join(sess) if sess else "Nghi",
            "hour_vn": dt_vn.hour,
            "dow_vn": dt_vn.weekday(),  # 0=Mon
        })
    samples.sort(key=lambda s: s["ts"])

    n = len(samples)
    wins = sum(s["label_win"] for s in samples)
    print("=== P2 dataset builder — journal THAT (shared log, nhanh data) ===")
    print(f"events: {len(events)} | trade events: {len(trades)} | trung lap loai bo: {dups}")
    print(f"trade sau dedup: {len(uniq)}")
    print(f"excluded: {dict(excluded)}")
    for symbol in sorted(SYMBOLS):
        observed = [e["rMultiple"] for e in uniq if e.get("symbol") == symbol
                    and type(e.get("rMultiple")) in (float, int) and math.isfinite(e["rMultiple"])]
        if observed:
            print(f"descriptive only {symbol}: n={len(observed)} wins={sum(r > 0 for r in observed)} grossR={sum(observed):.2f}")
    print(f"mau hop le (co nhan rMultiple): {n}")
    if n:
        print(f"win rate (rMultiple>0): {100*wins/n:.1f}% ({wins}/{n})")
        print(f"symbol: {dict(Counter(s['symbol'] for s in samples))}")
        print(f"outcome: {dict(Counter(s['outcome'] for s in samples))}")
        print(f"session: {dict(Counter(s['session'] for s in samples))}")
        frm = datetime.fromtimestamp(samples[0]["ts"]/1000, tz=VN).strftime("%d/%m/%Y")
        to = datetime.fromtimestamp(samples[-1]["ts"]/1000, tz=VN).strftime("%d/%m/%Y")
        print(f"khoang thoi gian: {frm} -> {to}")

    if args.csv:
        with open(args.csv, "w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=FIELDS)
            writer.writeheader()
            writer.writerows(samples)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump({"min_samples_gate": MIN_SAMPLES, "n": n,
                       "samples": samples}, f, ensure_ascii=False)

    # CONG 100 MAU — duoi nguong thi DUNG, khong train
    if n < MIN_SAMPLES:
        print(f"\n[CONG] chi co {n} mau < {MIN_SAMPLES} -> KHONG train (theo thiet ke Phase B).")
        print("Can them journal: mo app, trade giay/tay hoac doi them du lieu that.")
        return 2
    print(f"\n[OK] du {n} mau >= {MIN_SAMPLES} -> can danh gia out-of-sample.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
