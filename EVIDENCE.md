# Bằng chứng triển khai MT5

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
