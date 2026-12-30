# Bằng chứng triển khai MT5

## 30/12/2026 · Kaizen PAPER · code df99142 trên main e59dac1

Đối chiếu trước triển khai. Xem [audit và quy trình đo](docs/KAIZEN-PAPER.md) để biết giới hạn và tiêu chí duyệt. Giữ gate 65/1.6. Chỉ thử khớp PAPER cục bộ, không giao dịch thật, không đổi credential, không restart dịch vụ, không merge hay triển khai.

### Live chỉ đọc

- GET trang Render trả 200. `assets/index-3yYd23AM.js` có khóa lưu trữ bot giấy và MR2, SHA-256 `22356d32490d6fea047b0d2fbe85551a1b0f6b0c8466a3ba072ea8740fbb2c49`. Build web main cục bộ ra `index-DJCMsDXu.js`, nhánh sửa ra `index-DyfQcQHn.js`. Khác artifact có thể do biến build. Chưa ánh xạ được SHA Git live.
- GET healthz API Render trả 429 rồi 200. **Not verified** gồm cấu hình hiệu lực, độ tươi từng mã, log lỗi gần đây, request 202 gốc, queue broker, terminal, tài khoản demo Exness và MQL5/Strategy Tester. Chưa có xác nhận khớp XAG. Không gọi API đặt lệnh.

### Dữ liệu thực đọc từ data df222d4

- Journal ngày 10–22/10/2026 UTC theo giờ đóng. 441 sự kiện gồm 249 trade, loại 137 bản lặp còn 112 có R. Trước sửa có thể vượt ngưỡng 100 bằng giờ đóng. Sau sửa cả 112 thiếu entryTs, CSV chỉ có header, mã thoát 2 đúng dự kiến. Không train. USDJPY 7/18 R dương, tổng −4,11R theo giá, chưa tính chi phí. Không thể gán phiên vào. Có 37 bản ghi coin cũ ngoài phạm vi. Không ghép journal với tín hiệu mô phỏng.
- Replay 1.061 snapshot từ 10/10 07h31 đến 30/12 00h42 UTC năm 2026. Chọn quan sát đầu mỗi mã/M15 trong giờ mở, bỏ 17 quan sát lặp cùng ô giờ của USDJPY, reset khi khoảng trống trên 60 phút. Chạy engine với thời gian tại snapshot, thiếu macro và lịch tin chi tiết. Chỉ dùng giá tiếp theo sau 15–30 phút để đánh giá hướng, bỏ cặp chạm biên 15 phút trước 01/12 UTC. IS trước mốc, OOS từ mốc. Không tối ưu trên OOS.

| Mẫu | Mã × ô M15 | Có hướng | Điểm ≥65 | Qua cả gate | Đúng hướng / đủ cặp | Cùng hướng heat 15 và 60 phút | Vượt phí mô hình |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| IS | 3.511 | 357 | 102 | 0 | 124/307 | 65/150 | 107/307 |
| OOS | 1.086 | 112 | 63 | 0 | 51/95 | 29/49 | 44/95 |
| USDJPY IS Tokyo hoặc Sydney | 257 | 13 | 0 | 0 | 6/13 | 1/3 | 5/13 |
| USDJPY IS còn lại | 36 | 6 | 0 | 0 | 0/2 | 0/1 | 0/2 |
| USDJPY OOS Tokyo hoặc Sydney | 56 | 0 | 0 | 0 | — | — | — |
| USDJPY OOS còn lại | 5 | 0 | 0 | 0 | — | — | — |

Biến động tuyệt đối trung bình USDJPY IS Tokyo/Sydney là 1,20 bp trên 13 cặp. 241/257 ô có newsHigh dương, chỉ là số tin trong danh sách. Thiếu thời điểm công bố, bid/ask, nguồn tick và OHLC chuẩn. Snapshot có thể gồm tỷ giá ngày và giá lặp. Heat là thay đổi lùi, không xác nhận nến H1 đóng. Giữ cả 12 mã kể cả EURGBP thiếu warmup, báo riêng cặp thiếu thay vì nội suy. Thiên lệch do tab hoạt động, bộ mã hiện tại, dữ liệu thiếu và các cặp chồng lấn vẫn còn. Đây là chẩn đoán hướng trên mọi điểm có hướng, không phải win rate sau gate. Không có lệnh đủ gate để ước tính lợi nhuận, DD hay tác động bộ lọc. Chưa đề xuất đổi phiên, mã hoặc ngưỡng.

### Kiểm chứng và tái lập

- XAG mock HTTP trên main trả ACK cho 202 có payload trùng ID. Nhánh sửa qua chuỗi 202 → timeout → sai revision → 200 duplicate trong cửa sổ retry, bốn lần cùng ID và revision. PostgreSQL 16 dùng một lần, tạo các vai trò Supabase, chạy migrations 005/006 và `tests/check-signal-rpc.sql` với ON_ERROR_STOP, qua kiểm tra RLS/RPC và kết thúc ROLLBACK.
- PAPER giả lập BUY và SELL độc lập ngày 23/12/2026 01h01 UTC, giá vào 40, lot 0,01, phí Standard 1,05 USD. Sau 20 giây, biến động thuận 0,10 hoặc ngược 0,042 cho +5,00/−2,10 USD gross và +3,95/−3,15 net. Đây là bốn tình huống biên độc lập. Kiểm tra RR khi giá chạy, STOP, ghi lỗi, mất mạng, reload, khóa liên tab và fuzzer 20.000 bước. Không dùng các ca này làm P&L thực tế.
- Node 24.22.3, 29 file TypeScript qua 336 kiểm tra (233 node:test cộng 103 kiểm tra riêng), MJS 22/22, Python 4/4. Hai typecheck và hai Vite build qua, API build kiểm tra cú pháp. Vite cảnh báo import tĩnh/động trùng và bundle chính hơn 500 kB. Repo không khai báo lệnh lint. Loader không kiểm tra kiểu các file ngoài src.
- Chromium 156, Playwright, web loopback cổng 4222. Giá XAG giả lập 15/12/2026 14h00–14h08m20 UTC, đóng băng nguồn ở 14h07. 59 giây LIVE/BUY, 60 giây STALE, ẩn hướng và RR, phục hồi khi có giá mới. Chặn mạng ngoài. Test sync trước sửa đọc nhầm localStorage sau migration. Đọc lại IndexedDB, xác nhận khóa cũ đã gỡ và giữ nguyên số lượng kỳ vọng. Hai hồ sơ khớp 296 snapshot, 2.636 M5, outbox về 0 qua offline và mở lại, khôi phục R2. Dùng Wrangler 4 cục bộ, D1/R2 trống, hai migration, worker cổng 8787, VITE_SYNC_URL trỏ loopback, khóa thử dùng một lần qua môi trường.

```sh
npm ci --no-audit --no-fund
npm --prefix web ci --no-audit --no-fund
for f in tests/test-*.ts; do node --loader ./ts-resolve-loader.mjs "$f" || exit 1; done
node --test tests/*.mjs sync-worker/test/*.test.mjs
python3 tests/test-phase-b.py
./node_modules/.bin/tsc --noEmit
./web/node_modules/.bin/tsc --noEmit -p web/tsconfig.json
npm run build
npm --prefix web run build
npm --prefix api-server run build
python3 tools/ml/build-dataset.py --ref df222d4 --csv /tmp/mt5-phase.csv
node --loader ./ts-resolve-loader.mjs tools/ml/replay.ts df222d4
python3 sync-worker/test/browser.py
python3 tests/stale-browser.py
```

## Lịch sử kiểm chứng

Giờ Việt Nam (UTC+7). Wave 1 đến D giữ mốc kiểm chứng đã ghi. Từ E đến 1.4, các mốc ghi **merge** lấy từ lịch sử Git và chỉ cho biết thời điểm nhập PR vào `main`.

**Wave 1 · gross/net** là thay đổi P&L trong PR #12. **Chuỗi 1.0–1.4** bắt đầu từ M5 shadow trong PR #31. Riêng Wave D, PR #23 gộp cả code GPT và kiểm chứng Muse. Bảng giữ thêm SHA code của đợt này để đối chiếu với sổ cũ.

Muse và ML AI đối chiếu kết quả test. Muse kiểm chứng hash live và dữ liệu Drive ở các đợt có bằng chứng tương ứng. Ô “không ghi” cho biết sổ không lưu giá trị đó.

| Wave | Thời điểm VN | Commit merge | PR# | Lệnh test + số file | Pass | Hash build local | Hash live | Cách xác minh | Người kiểm chứng | Not verified |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 · gross/net | 11/12/2026 ~14:25 | `d7a4054` | #12 | T × 6 file | 103/103 | `BB9EgXTz` | `BLCGTfx0` | Render + curl bundle, đối chiếu `nexuspilot-fee-preset-v1` | Muse + ML AI (test), Muse (hash) | — |
| A · kho dữ liệu | 11/12/2026 14:49 | `28aca7e` | #16 | T × 7 file | 113/113 | `CSCFctIp` | `DRbVMBNq` | Render + curl bundle, đối chiếu `floorAt` | Muse + ML AI (test), Muse (hash) | — |
| B · phạm vi | 11/12/2026 15:12 | `ecadc5e` | #18 | T × 8 file | 125/125 | `8HEUrilF` | `DFzzSjlk` | Render + curl bundle, đối chiếu `XAGUSD` trong danh sách mã | Muse + ML AI (test), Muse (hash) | — |
| C · cổng RR | 11/12/2026 15:48 | `d755669` | #20 code, #21 merge data (`e2520a0`) | T × 11 file | 137/137 | `BzzR5rrC` | `FdrAckyW` | Render + curl bundle, đối chiếu `RR và FOMO` | Muse + ML AI (test), Muse (hash) | — |
| D · mark_R | 11/12/2026 16:03 | `b3c1618` (code `264da71`) | #23 · ngoại lệ, gộp code GPT và kiểm chứng Muse trong cùng PR | T × 12 file | 153/153 | `BF7M1pR_` | `DLBt1KF8` | Render + curl bundle, đối chiếu `nexuspilot-verify-v1` | Muse + ML AI (test), Muse (hash) | — |
| E · sổ bằng chứng và preset phí | 11/12/2026 16:35 (merge) | `ce6e38b` | #25 | T × 13 file | 158/158 | không ghi | không ghi | Đối chiếu `fee-preset-changed` trong mã nguồn | Muse + ML AI (test) | Chưa ghi nhận hash live |
| F · archive Neural lên Drive | 11/12/2026 17:29 (merge) | `01e2def` | #29 | T × 14 file | 180/180 | không ghi | không ghi | Đối chiếu `NexusPilot-Neural` trong mã nguồn | Muse + ML AI (test) | Chưa ghi nhận hash live và kết quả Drive của Wave F |
| 1.0 · M5 shadow | 12/12/2026 09:08 (merge) | `51d1420` | #31 | T × 15 file | 196/196 | không ghi | `DrkUu7y7` | Tìm `m5ShadowLog` trong bundle live | Muse + ML AI (test), Muse (hash) | — |
| 1.1 · xuất log M5 và sửa lot gợi ý | 12/12/2026 09:34 (merge) | `b3b0b83` | #32 | T × 16 file | 202/202 | không ghi | `BW4kI-xo` | Tìm tiền tố `m5-shadow-` trong bundle live | Muse + ML AI (test), Muse (hash) | — |
| 1.2 · phí khi đóng vị thế | 12/12/2026 10:50 (merge) | `5b83ba9` | #33 | T × 16 file | 210/210 | không ghi | `D6-ynwwX` | Tìm `feeSnapshot` trong bundle live | Muse + ML AI (test), Muse (hash) | — |
| 1.3 · archive Kaizen lên Drive | 12/12/2026 13:22 (merge) | `1ebee24` | #34 | T × 17 file | 218/218 | không ghi | `M0HADAdW` | Tìm `NexusPilot-Kaizen` trong bundle live. Manifest và MD5 trên Drive khớp đợt 10.000 bản. Kho lạnh giảm từ 16.127 xuống 6.127 bản | Muse + ML AI (test), Muse (hash và Drive) | — |
| 1.4 · giá chéo EURGBP | 12/12/2026 13:54 (merge) | `b22ee6c` | #35 | T × 18 file | 226/226 | không ghi | `DvWqbkRn` | Tìm `TwelveData EURUSD/GBPUSD` trong bundle live. Cuối tuần quan sát được fallback `DAILY` | Muse + ML AI (test), Muse (hash) | Chưa xác minh giá chéo LIVE khi thị trường mở |

## Tái lập kết quả

**T** chạy một file bằng `node --loader ./ts-resolve-loader.mjs "$f"` từ gốc repo. Sau khi cài phụ thuộc, chạy toàn bộ bằng lệnh sau.

```sh
for f in tests/test-*.ts; do node --loader ./ts-resolve-loader.mjs "$f" || exit 1; done
```

Khi checkout một commit cũ còn đặt test ở gốc, đổi mẫu `tests/test-*.ts` thành `test-*.ts` trong vòng lặp. Cộng số ca từ báo cáo `node:test` và số ca do các script tự tổng kết. Loader chỉ chuyển mã, không kiểm tra kiểu của test.

Hash trong bảng là phần nhận diện bundle trong tên asset Vite. Render chạy `npm install` khi build từ `web/`, không dùng `npm ci`. Môi trường build có thể cho hash local và live khác nhau. Để kiểm chứng live, đối chiếu commit của lần Manual Deploy trong Render Deploy list, dùng `curl -fsSL` lấy HTML đang phục vụ, rồi tải đúng bundle JS mà HTML trỏ tới. Đối chiếu nhãn hash trong tên file và tìm chuỗi đặc trưng của wave trong nội dung bundle. Nhãn live nhận diện artifact. Bằng chứng cho kết quả của code là chạy lại test trên commit tương ứng.

## npm audit ngày 11/12/2026

Theo kết quả audit đã ghi ngày 11/12/2026, `web/` có 1 moderate ở Vite 6.4.4 (GHSA-8g5g-mxqh-grgj, dev server). Gốc repo có 2 moderate.

## Wave E · kiểm tra tham chiếu mock

Tại commit Wave E, lệnh sau trả 0 dòng và mã thoát 1 trên cả hai cây mã nguồn. Kết quả chỉ áp dụng cho ba tên trong biểu thức tìm kiếm.

```sh
git grep -nE 'SCORE_XAUUSD|SCORE_EURUSD|INITIAL_SIGNALS' -- src/ web/src/
```

## Đồng bộ D1 · 15/12/2026 · bản vá cục bộ

Đầu vào là ZIP do người dùng cung cấp, chưa có SHA commit của bản vá, chưa push, merge hoặc triển khai.

| Phép kiểm tra | Kết quả | Phạm vi |
|---|---|---|
| T × 20 tệp | 249/249 | 236 ca hồi quy và 13 ca đồng bộ Cockpit |
| `node --test sync-worker/test/api.test.mjs` | 12/12 | Worker với SQLite trong bộ nhớ. Chạy lại 11 ca HTTP qua Wrangler và D1 cục bộ cũng đạt 11/11, không cộng trùng |
| `tsc --noEmit` và `npm run build` | Đạt ở gốc và web | Bundle không cấu hình đồng bộ `index-DZGxp2Lm.js` ở cả hai cây |
| `sync-worker/test/browser.py` | Đạt ở cả hai chế độ cấp khóa | Hai hồ sơ Chromium tách biệt, dữ liệu giả, D1 cục bộ. Sau gộp, mỗi hồ sơ có 296 snapshot và 2.636 M5. Đổi vốn khi mất mạng, đóng tab, mở lại và đồng bộ được 10.000 USD trên cả hai |
| Chưa xác minh | Cloudflare và Render production, CPU 10 ms, hạn mức tiêu thụ thực tế, Telegram live | Xem BAO-CAO-GPT-DONG-BO.md đi kèm ZIP |

## Cockpit R2 · 15/12/2026 · kiểm chứng cục bộ

Đầu vào là ZIP mang brief ghi mốc main `511da52`. Không có lịch sử Git để đối chiếu mốc này với GitHub. Không push, merge hoặc triển khai.

| Hạng mục | Kết quả đã chạy |
|---|---|
| Áp bản vá trên bản giải nén sạch, `npm ci --no-audit --no-fund` ở gốc và web | Đạt. Đã bổ sung các gói CSS thiếu trong lockfile web từ lockfile gốc, không đổi phiên bản đã khóa |
| T × 21 tệp | 261/261, gồm 13 ca test-cloud-sync và 12 ca test-r2 |
| `node --test sync-worker/test/*.test.mjs` | 20/20 với SQLite và R2 giả lập. Chạy lại 11 ca API qua Wrangler local đạt 11/11, không cộng trùng |
| Hai cây, `tsc --noEmit` và `npm run build` | Đạt. Bundle mặc định cùng tên `index-CX3n2Q5F.js`. Bản thử có URL loopback cùng tên `index-BmONx1D9.js`, không chứa chuỗi khóa đồng bộ giả |
| Chromium 158 với Worker, D1, R2 cục bộ | Hai hồ sơ cùng 296 snapshot, 2.636 M5, vốn 10.000 sau thử offline. Sau nạp hàng chờ v5, cả hai khớp Kaizen TP và hai ID Neural, cùng gói 30, hết hàng chờ |
| Mô phỏng | Khôi phục 601 bản chờ theo LWW, đọc 22.705 dòng D1 giả theo cơ cấu brief, thử 27.360 bản tạo 144 gói và không ghi thêm dòng nặng vào sync_records |
| Chưa xác minh | Dữ liệu, quota, CPU, chi phí và mức nén ở production. Relay chỉ thử POST vào máy chủ cục bộ. Không gửi Telegram thật |

Xem BAO-CAO-GPT-R2.md và thư mục kiem-chung kèm ZIP để tái lập.
