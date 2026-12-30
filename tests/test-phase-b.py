"""Offline regression tests for Phase B and PAPER reporting."""
import csv
import io
import runpy
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

builder = runpy.run_path("tools/ml/build-dataset.py")
paper = runpy.run_path("tools/ml/paper-report.py")


def ms(date):
    return int(datetime.fromisoformat(date + "+00:00").timestamp() * 1000)


class DatasetTest(unittest.TestCase):
    trade = dict(type="trade", entryTs=ms("2026-12-23T01:00"), ts=ms("2026-12-23T14:00"),
                 symbol="USDJPY", direction="BUY", entry=150, exit=151, lot=0.01,
                 outcome="TP", rMultiple=1.5, signalId="test", tier="TP1")

    def test_csv_uses_entry_time_and_blocks_training(self):
        main = builder["main"]
        rows = [self.trade, dict(self.trade, entryTs=None), dict(self.trade, tier="TP2")]
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "data.csv"
            with patch.dict(main.__globals__, fetch_log=lambda group, ref: rows), redirect_stdout(io.StringIO()), \
                    patch.object(sys, "argv", ["builder", "--csv", str(path)]):
                self.assertEqual(main(), 2)
            with path.open(encoding="utf-8", newline="") as stream:
                data = list(csv.DictReader(stream))
            self.assertEqual(len(data), 2)
            self.assertEqual(data[0]["entry_utc"], "2026-12-23T01:00:00.000+00:00")
            self.assertEqual(data[0]["session"], "Sydney+Tokyo")
            self.assertEqual(data[0]["hour_vn"], "8")

    def test_invalid_inputs(self):
        for fields in [dict(entryTs=None), dict(ts=1), dict(ts=self.trade["entryTs"] - 1),
                       dict(direction="FLAT"), dict(symbol="BTCUSD"), dict(rMultiple=float("nan")),
                       dict(lot=0), dict(entry=float("inf")), dict(outcome="OPEN")]:
            self.assertIsNotNone(builder["reject_reason"]({**self.trade, **fields}))

    def test_dst_and_weekends(self):
        sessions = builder["sessions_at"]
        self.assertIn("Sydney", sessions(ms("2026-12-22T22:30")))
        self.assertNotIn("Sydney", sessions(ms("2026-06-23T22:30")))
        self.assertEqual(sessions(ms("2026-12-26T01:00")), [])

    def test_closed_drawdown_uses_time_order(self):
        rows = [dict(closedAtIso=f"2026-12-23T0{i}:00:00Z", netR=r, rrLiveNet=1.6, netPnlUsd=r)
                for i, r in enumerate([1, -1, -2, 2])]
        result = paper["metrics"](rows[::-1])
        self.assertEqual(result["max_closed_DD_R"], 3)
        self.assertTrue(result["alert"])


if __name__ == "__main__":
    unittest.main()
