"""Offline summary of the cockpit's PAPER CSV exports. No execution or tuning."""
import argparse
import csv
import json
import math
from collections import defaultdict
from datetime import datetime, timezone

REQUIRED = {
    "signalId", "symbol", "direction", "lot", "openedAtIso", "closedAtIso", "configHash",
    "netR", "rrLiveNet", "netPnlUsd", "grossPnlUsd", "feeUsdRt", "swapUsd", "finalScore",
}


def utc(value):
    ts = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if ts.tzinfo is None:
        raise ValueError("Timezone required")
    return ts.astimezone(timezone.utc)


def load(paths):
    seen = {}
    duplicates = 0
    for path in paths:
        with open(path, encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream, strict=True)
            names = reader.fieldnames or []
            if len(set(names)) != len(names) or not REQUIRED.issubset(names):
                raise ValueError("Invalid paper CSV header")
            for row in reader:
                if None in row or None in row.values() or any(not row[k] for k in REQUIRED):
                    raise ValueError("Incomplete row")
                if row.get("mode", "PAPER") != "PAPER" or row.get("timeframe", "M15") != "M15":
                    raise ValueError("Expected PAPER M15")
                opened, closed = utc(row["openedAtIso"]), utc(row["closedAtIso"])
                bar = int(opened.timestamp()) // 900 * 900000
                symbol = row["symbol"]
                if closed < opened or symbol not in ("XAUUSD", "XAGUSD") or row["direction"] not in ("BUY", "SELL"):
                    raise ValueError("Invalid times or instrument")
                key = row["signalId"]
                if key != f"sig-{symbol}-{bar}":
                    raise ValueError("Mismatched M15 ID")
                for field in ("lot", "netR", "rrLiveNet", "netPnlUsd", "grossPnlUsd", "feeUsdRt", "swapUsd", "finalScore"):
                    row[field] = float(row[field])
                    if not math.isfinite(row[field]):
                        raise ValueError("Non-finite value")
                if (not 0.01 <= row["lot"] <= 0.10 or round(row["lot"], 2) != row["lot"]
                        or row["feeUsdRt"] < 0 or not 0 <= row["finalScore"] <= 100):
                    raise ValueError("Invalid sizing, fee or score")
                net = row["grossPnlUsd"] - row["feeUsdRt"] + row["swapUsd"]
                if abs(net - row["netPnlUsd"]) > 0.005:
                    raise ValueError("Gross/net mismatch")
                row["regime"] = "unknown"
                if row.get("atrAtEntry"):
                    atr, entry = float(row["atrAtEntry"]), float(row.get("entryPrice", ""))
                    if not all(math.isfinite(x) and x > 0 for x in (atr, entry)):
                        raise ValueError("Invalid volatility data")
                    row["regime"] = "ATR>=10bp" if atr / entry >= 0.001 else "ATR<10bp"
                if key in seen:
                    if seen[key] != row:
                        raise ValueError("Conflicting duplicate, reconcile before analysis")
                    duplicates += 1
                seen[key] = row
    return list(seen.values()), duplicates


def metrics(rows):
    ordered = sorted(rows, key=lambda r: utc(r["closedAtIso"]))
    equity = peak = drawdown = 0
    for r in ordered:
        equity += r["netR"]
        peak = max(peak, equity)
        drawdown = max(drawdown, peak - equity)
    n = len(rows)
    wins = sum(r["netPnlUsd"] > 0 for r in rows)
    return dict(n=n, hit_pct=round(100 * wins / n, 2), net_R=round(equity, 2),
                mean_R=round(equity / n, 3), max_closed_DD_R=round(drawdown, 2),
                mean_entry_RR=round(sum(r["rrLiveNet"] for r in rows) / n, 3),
                net_usd=round(sum(r["netPnlUsd"] for r in rows), 2),
                alert=drawdown >= 3 or (n >= 20 and equity <= 0))


def report(rows, period):
    buckets = defaultdict(list)
    fmt = "%Y-%m-%d" if period == "day" else "%G-W%V"
    for r in rows:
        date = utc(r["closedAtIso"]).strftime(fmt)
        buckets[date, "ALL", "ALL", "ALL", "ALL", "ALL"].append(r)
        buckets[date, r["symbol"], r.get("session") or "unknown",
                r.get("engine") or "unknown", r["regime"], r["configHash"]].append(r)
    for (date, symbol, session, engine, regime, config), group in sorted(buckets.items()):
        yield dict(period_utc=date, symbol=symbol, timeframe="M15", session=session, engine=engine,
                   regime=regime, config=config, **metrics(group))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("csv", nargs="+")
    parser.add_argument("--period", choices=["day", "week"], default="day")
    args = parser.parse_args()
    try:
        rows, duplicates = load(args.csv)
        print(json.dumps(dict(mode="PAPER", unique=len(rows), duplicates=duplicates,
                              groups=list(report(rows, args.period))), ensure_ascii=False, indent=2))
    except (ValueError, csv.Error, OSError):
        parser.error("Invalid or incomplete PAPER CSV. Check schema, timestamps, accounting and duplicate IDs.")
