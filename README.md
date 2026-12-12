# NexusPilot · MT5-MRBIT-2026

NexusPilot giúp theo dõi thị trường, kiểm tra tín hiệu và đối chiếu kết quả từng lệnh với chi phí giao dịch. [Mở cockpit trên Render](https://mt5-mrbit-2026-v2.onrender.com) để xem giá, quản lý lệnh mô phỏng và tra cứu nhật ký. Muse đã kiểm tra địa chỉ này bằng `curl`.

**Cockpit web chạy paper trading.** Expert Advisor (EA) NexusPilot chạy độc lập trong MetaTrader 5. Lệnh tiền thật chỉ đi qua terminal MT5.

[AGENTS.md](AGENTS.md) là nguồn sự thật của dự án về kiến trúc, quy tắc giao dịch và quy trình thay đổi. [EVIDENCE.md](EVIDENCE.md) ghi số test, commit, PR và bằng chứng triển khai theo từng wave.

## Thị trường và giao diện

Cockpit theo dõi **12 mã** gồm vàng `XAUUSD`, bạc `XAGUSD` và 10 cặp forex `EURUSD`, `GBPUSD`, `USDJPY`, `AUDUSD`, `NZDUSD`, `USDCAD`, `USDCHF`, `EURJPY`, `GBPJPY`, `EURGBP`.

Cockpit có 11 tab. Để xem một tín hiệu, chọn mã trong **RADAR** để mở **FLIGHT**, rồi sang **SIG** để xem cách tính điểm.

| Tab | Chức năng |
| --- | --- |
| FLIGHT | Xem tín hiệu, giá vào, mục tiêu và vị thế của mã đang chọn |
| CTX | Xem bối cảnh thị trường, heatmap và quản lý kho dữ liệu |
| SIG | Xem điểm tín hiệu và so sánh với M5 shadow |
| RADAR | So sánh các mã, nguồn giá và điều kiện vào lệnh |
| RESEARCH | Theo dõi dữ liệu nghiên cứu và các yếu tố vĩ mô |
| NEWS | Xem lịch sự kiện kinh tế |
| CHART | Đối chiếu biểu đồ với giao dịch và tin tức |
| JOURNAL | Theo dõi vị thế và thiết lập cách đóng lệnh |
| LOG | Kiểm tra kết quả sau phí, thống kê và phân tích Kaizen |
| FLOW | Kiểm tra trạng thái các nguồn dữ liệu và đồng bộ |
| HELP | Xem hướng dẫn, cấu hình dịch vụ, phí và lưu trữ |

## Chạy từ gốc repo

Các lệnh dưới đây dùng Node.js, npm và shell tương thích POSIX. Cài phụ thuộc ở gốc cho bộ test và ở `web/` cho cockpit mà Render triển khai.

```sh
npm install
npm --prefix web install
npm --prefix web run dev
```

Vite mặc định mở [localhost:3000](http://localhost:3000). Nếu chạy frontend với API riêng, cấu hình `VITE_API_URL` và `VITE_POSITIONS_API_URL` cho Vite theo [render.yaml](render.yaml) và [cấu hình API](web/src/lib/apiHealth.ts). Các biến `VITE_*` chỉ nên chứa thông tin công khai như địa chỉ API. Giữ khóa dịch vụ và thông tin xác thực ngoài Git.

### Chạy test

Chạy từng file trong một tiến trình Node riêng. Vòng lặp dừng tại file đầu tiên trả mã lỗi.

```sh
for f in tests/test-*.ts; do node --loader ./ts-resolve-loader.mjs "$f" || exit 1; done
```

[Loader](ts-resolve-loader.mjs) phân giải đường dẫn và chuyển TypeScript sang JavaScript để chạy test. Bước này không kiểm tra kiểu. Hai cấu hình TypeScript chỉ bao gồm cây `src/` tương ứng, nên `tests/` nằm ngoài phạm vi của `tsc`.

### Kiểm tra kiểu và build web

```sh
./node_modules/.bin/tsc --noEmit
./web/node_modules/.bin/tsc --noEmit -p web/tsconfig.json
npm --prefix web run build
```

Vite ghi bản build tĩnh vào `web/dist/`.

## Kiến trúc thư mục

| Đường dẫn | Vai trò |
| --- | --- |
| [web/src/](web/src/) và [src/](src/) | Cockpit React và TypeScript. Render build từ `web/`. Khi sửa, giữ hai bản giống nhau từng byte, trừ ngoại lệ `DashboardStrip.tsx` trong AGENTS.md |
| [api-server/](api-server/) | Dịch vụ Express trên Render cho vị thế và đồng bộ với Supabase |
| [api/](api/) và [web/api/](web/api/) | Các hàm API cho dữ liệu thị trường, lịch kinh tế, nghiên cứu và dịch vụ phụ |
| [supabase/migrations/](supabase/migrations/) | Các bản cập nhật cấu trúc cơ sở dữ liệu |
| [NexusPilot/](NexusPilot/) | EA, thư viện MQL5, chỉ báo và [hướng dẫn MT5](NexusPilot/docs/USER_MANUAL_VI.md) |
| [research/](research/), [tools/ml/](tools/ml/) và [docs/](docs/) | Dữ liệu nghiên cứu, công cụ dựng tập dữ liệu và tài liệu kỹ thuật |
| [tests/](tests/) | Test logic cockpit, lưu trữ và API, chạy từ gốc repo |

## Quy trình thay đổi

1. Muse soạn đặc tả. **ML AI** rà soát trước khi triển khai.
2. **GPT Astra 6.3 chuyên sâu** viết code và trả unified diff. GPT không tự push hay merge.
3. **Muse** kiểm chứng trên clone sạch, đối chiếu SHA, chạy test và build rồi đẩy nhánh để mở PR.
4. **Người dùng** merge PR trên GitHub. Sau khi Manual Deploy trên Render, Muse kiểm tra bundle đang phục vụ và ghi bằng chứng vào [EVIDENCE.md](EVIDENCE.md).

Giữ nhánh dữ liệu `data` tách khỏi `main`. Cockpit đọc lịch sử trực tiếp từ nhánh này.
