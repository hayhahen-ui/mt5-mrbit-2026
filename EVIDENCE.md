# Bằng chứng triển khai MT5

Thời điểm theo giờ Việt Nam (UTC+7). Các số Pass của Wave 1 đến D do Muse và ML AI chạy lại trên commit và đối chiếu theo brief Wave E. Những số GPT từng báo trong phần trả lời mà không có kết quả tái lập không được dùng làm bằng chứng.

| Wave | Thời điểm VN | Commit code | PR# | Lệnh test + số file | Pass | Hash build local | Hash live | Cách xác minh hash live | Người kiểm chứng | Not verified |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 · gross/net | 11/12/2026 ~14:25 | `d7a4054` | #12 | T × 6 file | 103/103 | `BB9EgXTz` | `BLCGTfx0` | Render + curl bundle, đối chiếu `nexuspilot-fee-preset-v1` | Muse + ML AI | — |
| A · kho dữ liệu | 11/12/2026 14:49 | `28aca7e` | #16 | T × 7 file | 113/113 | `CSCFctIp` | `DRbVMBNq` | Render + curl bundle, đối chiếu `floorAt` | Muse + ML AI | — |
| B · phạm vi | 11/12/2026 15:12 | `ecadc5e` | #18 | T × 8 file | 125/125 | `8HEUrilF` | `DFzzSjlk` | Render + curl bundle, đối chiếu `XAGUSD` trong danh sách mã | Muse + ML AI | — |
| C · cổng RR | 11/12/2026 15:48 | `d755669` | #20 code, #21 merge data (`e2520a0`) | T × 11 file | 137/137 | `BzzR5rrC` | `FdrAckyW` | Render + curl bundle, đối chiếu `RR và FOMO` | Muse + ML AI | — |
| D · mark_R | 11/12/2026 16:03 | `264da71` | #23 gộp code GPT và kiểm chứng Muse, không có PR code riêng | T × 12 file | 153/153 | `BF7M1pR_` | `DLBt1KF8` | Render + curl bundle, đối chiếu `nexuspilot-verify-v1` | Muse + ML AI | — |
| E · ledger, preset phí, dọn mock | | | | T | | | | Render + curl bundle, đối chiếu `fee-preset-changed` | | chờ kiểm chứng sau merge |
| F · archive Neural lên Drive | | | | T | | | | Render + bundle và kiểm chứng Drive sau triển khai | | chờ kiểm chứng sau merge |

**T** là lệnh `node --loader ./ts-resolve-loader.mjs "$f"`, chạy ở gốc repo cho từng file test của commit. Để tái lập toàn bộ bộ test của một wave:

```sh
for f in test-*.ts; do
  node --loader ./ts-resolve-loader.mjs "$f" || exit 1
done
```

Hash trong bảng là phần nhận diện bundle trong tên asset Vite. Render chạy `npm install` khi build từ `web/`, không dùng `npm ci`. Môi trường build có thể cho hash local và live khác nhau. Để kiểm chứng live, đối chiếu commit của lần Manual Deploy trong Render Deploy list, dùng `curl -fsSL` lấy HTML đang phục vụ, rồi tải đúng bundle JS mà HTML trỏ tới. Đối chiếu nhãn hash trong tên file và tìm chuỗi đặc trưng của wave trong nội dung bundle. Nhãn live nhận diện artifact. Bằng chứng cho kết quả của code là chạy lại test trên commit tương ứng.

## npm audit ngày 11/12/2026

Theo kết quả chạy được ghi trong brief, `web/` có 1 moderate ở Vite 6.4.4 (GHSA-8g5g-mxqh-grgj, dev server). Gốc repo có 2 moderate. Đây là số liệu của lần audit ngày 11/12/2026.

## Wave E · kiểm tra tham chiếu mock

Tại gốc repo sau khi áp patch, lệnh sau trả 0 dòng, mã thoát 1 (không khớp) trên cả hai cây mã nguồn.

```sh
git grep -nE 'SCORE_XAUUSD|SCORE_EURUSD|INITIAL_SIGNALS' -- src/ web/src/
```
