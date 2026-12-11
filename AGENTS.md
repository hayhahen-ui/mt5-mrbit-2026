# AGENTS.md — MT5-MRBIT-2026 NexusPilot

> Nguồn sự thật duy nhất của dự án. Trí nhớ của Muse chỉ là bản sao + chỉ mục.
> Cập nhật khi kiến trúc/luật đổi; mỗi thay đổi kèm bằng chứng (test/commit).

## Phạm vi (user chốt 11/12/2026)

- Chỉ giao dịch: **XAUUSD (vàng) + XAGUSD (bạc) + 10 cặp forex**
  (EURUSD GBPUSD USDJPY AUDUSD NZDUSD USDCAD USDCHF EURJPY GBPJPY EURGBP).
- Không coin, không chỉ số giá giả: BTC/ETH + US30 SIM gỡ ở Wave B
  (user chốt gỡ hẳn 11/12/2026; dữ liệu coin cũ trong journal giữ nguyên).
- Bạc XAGUSD thêm ở Wave B: nguồn Gold-API `/price/XAG` đã kiểm chứng live
  11/12 ($42.98, không key), poll 20s như vàng.
- Mục tiêu: đầu tư vàng/bạc/forex có kỷ luật — tín hiệu chấm điểm, bot paper
  TP1/2/3, Kaizen học từ sổ thật. Tiền thật chỉ qua MT5 terminal (EA NexusPilot),
  cockpit web là paper + giám sát.

## Kiến trúc

- **Cockpit React** (`web/src/`, Render static `mt5-mrbit-2026-v2`): 11 tab
  FLIGHT/CTX/SIG/RADAR/RESEARCH/NEWS/CHART/JOURNAL/LOG/FLOW/HELP.
  ⚠️ Repo có 2 cây trùng `src/` + `web/src/` — sửa một cây phải sửa cây kia
  y hệt (chỉ DashboardStrip.tsx được phép khác). Render build từ `web/`.
- **API positions** (`api-server/`, Render free): 8 endpoint + /healthz,
  Supabase (positions/account_state/flags/agent_actions/benchmarks/
  kaizen_findings/knowledge, migrations 001–004).
- Dual-write: local là chính cho lệnh browser, server là mirror + là chính cho lệnh agent; đóng/sửa được xếp hàng localStorage theo id và gửi lại khi server sẵn sàng, browser không đọc lại vị thế từ server.
- **API phụ** (Vercel `mt5-mrbit-2026-web`): fred, twelvedata proxy,
  ff-calendar, ai-proxy (13 provider), gold-flows, myfxbook-outlook.
- **MQL5 EA** (`NexusPilot/`, ~2.927 dòng): 3 engine SMC/Trend/MeanRev,
  RiskManager risk 1%/lệnh, max daily loss 4%, chia 3 lệnh TP1 50/TP2 30/TP3 20
  + auto BE. EA chạy riêng trong terminal, không nối cockpit.

## Dòng dữ liệu

- Giá: Gold-API → XAUUSD (poll 20s, không key; XAGUSD thêm Wave B cùng nguồn); ER-API → forex tỷ giá
  ngày; TwelveData nến 5m override forex (key localStorage user, free 800
  credit/ngày, chu kỳ 30' ≈ 480–530 credit/ngày — không tăng nhịp fetch tùy tiện).
- Masterdata: GitHub nhánh `data` (`forex/YYYY-MM-DD.jsonl`, snapshot 15').
  **KHÔNG merge nhánh `data` vào `main`** (PR từ `data` thì Close, không merge,
  không xóa nhánh `data`) — app đọc thẳng nhánh `data`; merge chỉ làm bẩn
  main + kích deploy thừa (đã lỡ merge PR #26 ngày 11/12/2026, dọn ngay sau).
  Local (localStorage/IndexedDB) là cache xoay vòng — chỉ xóa phần đã xác minh
  có trên GitHub. PAT fine-grained (Contents RW, chỉ repo này) nằm localStorage
  `nexuspilot-gh-pat-v1`; auto-sync chạy khi tab mở.
- Neural giữ 200 bản nóng, trần IDB 200.000. Khi kết nối Drive và có từ 150.000 bản lạnh,
  đóng gói 50.000 bản cũ nhất. HELP/CTX cho đóng gói tay và tải lên. Chỉ xóa theo ID
  sau khi xác minh size + MD5, ghi manifest và checkpoint. Token GIS chỉ ở RAM.
  Folder Drive là sổ cái, manifest theo thiết bị. HELP khôi phục từng đợt, dedup ID.
  Phân tích/train dùng loader nhận biết archive `loadNeuralRecordsAll` với phạm vi local
  hoặc stream `archivedRows` của đợt đã chọn. Không gọi trực tiếp `idbGetAll('neural')`.
- Loss-safe tuyệt đối: kho đầy → dừng ghi + báo user, KHÔNG tự xóa dữ liệu
  chưa xác minh backup. `MAX_SNAPS=672` là trần journal local.

## Luật giao dịch — không tự đổi khi chưa được user duyệt

- Engine 3 yếu tố max 45 → chuẩn hóa 0–100; verdict ≥80 MẠNH / 65–79 TRUNG
  BÌNH / 50–64 YẾU / <50 BỎ. Agent chỉ mở khi score ≥ 80 + qua cổng RADAR
  (knowledge block → chặn) + không có tin HIGH.
- SL 1,5×ATR-proxy, TP1 2,5×ATR-proxy, TP2/TP3 2R/3R. RR tối thiểu 1,6.
  Giá chạy quá 0,5×ATR từ giá vào gốc theo hướng tín hiệu thì bật FOMO.
  Cockpit yêu cầu xác nhận riêng để mở MANUAL khi vướng cổng. Risk mặc định 1%/lệnh.
- C1 (RSI) tách ra chờ quyết định riêng. Giữ quyết định chấm điểm ngày 16/10.
- **P&L: ngưỡng cắt $ so với GROSS, sổ/Balance ghi NET** (Wave 1 live
  11/12/2026, PR #12, bài học A1 Trade.2026). Tài khoản Vantage của user là
  **Standard** — preset phí mặc định Standard. Ngưỡng hiệu dụng ≥ 2× chi phí khứ hồi (`usdCutFloor`).
  Hằng số phí một chỗ duy nhất: `FEE_MODELS` trong `account.ts`
  (Standard: XAU spread $0.41/oz; Raw: $0.16/oz + $6/lot; XAG $0.021/oz ×
  5.000 oz, commission 0; swap XAU long −$12/lot/đêm ước lượng).
- Kaizen/NN chỉ shadow + đề xuất; không tự đổi gate/ngưỡng/luật.
  Phase B train chỉ khi dataset ≥100 mẫu sạch (dedup trước), cổng deploy
  AUC > 0,55 và profit factor > 1,2, chia 60/20/20 + purge 15'.

## Quy trình làm việc

Mỗi wave cập nhật [EVIDENCE.md](EVIDENCE.md) với commit, kết quả test và bằng chứng triển khai. Số liệu không tái lập được ghi vào cột **Not verified**.

0. **Relay 3 bên (user chốt 11/12/2026, áp cho MT5 như Trade.2026):**
   Muse soạn brief/spec → **ML AI Code soi spec** (Opus 5.5R Unlimited,
   Thinking High) → **GPT code** trong workspace ChatGPT (GPT-6.2 Astra,
   mức Cao), chỉ trả unified diff, không tự push/merge → **Muse kiểm
   chứng** trên clone sạch (git apply --check + test thật + đối chiếu SHA)
   → Muse push nhánh → user merge web UI → Manual Deploy → kiểm chứng live.

1. Việc lớn: plan .MD từ đo/đếm thật → user duyệt → mới sửa code.
2. Sửa đúng file đã khai trong plan; ngoài plan thì dừng và hỏi.
3. Definition of Done: tái hiện bằng bằng chứng thật → sửa + chạy test thật
   (ghi số pass) → push/patch → kiểm chứng live bằng hash bundle/chuỗi →
   báo bằng số + commit. "Chưa chạy" thì nói chưa chạy, không báo pass.
4. Muse push nhánh `muse/...` bằng credential riêng `custom.github-mt5`
   (PAT fine-grained Contents RW chỉ repo này, user cấp qua Secure Vault
   11/12/2026; không tạo được PR). User merge qua web UI. **Render
   auto-deploy đang TẮT** — merge xong phải bấm Manual Deploy → Deploy
   latest commit (hoặc bật Auto-Deploy trong Settings). Kiểm chứng live
   bằng bundle hash + chuỗi đặc trưng, không tin dashboard.
5. Test: `node --loader ./ts-resolve-loader.mjs test-*.ts` (cần package
   `typescript`); build: `cd web && npm install && npm run build`.
6. Không nhận key/token/mật khẩu qua chat; key nằm localStorage/Secure Vault.
   Không dán secret vào workspace nhóm (Dot/Hyperagent chỉ nhận tài liệu công khai).

## Bẫy đã trả giá — không lặp lại

- Giá mock/OFFLINE không được tính P&L (bug 10/10: XAU mock 2652.40 → P&L ảo
  +$462.96). Chỉ tính khi quote live tươi <15'.
- Công thức P&L XAUUSD inline từng đánh giá thấp 100 lần (bug 14/10, lệnh
  −$15.66 mới đóng) → luôn dùng `livePnlUsd`/`livePnlNetUsd` dùng chung.
- PAT dán thiếu/sai loại → auto-sync chết lặng 45 ngày (27/10–11/12).
  Heartbeat dữ liệu phải nhìn thấy được trên cockpit.
- Journal ghi trùng 2–3 lần/lệnh → dedup trước mọi thống kê/train.
- Neural IndexedDB phình 689 MB/173k bản ghi → trần bản ghi + xoay kho có backup.
- Khi registry chặn npm audit, ghi rõ chưa chạy được. Kết quả lần chạy ngày 11/12/2026 nằm trong EVIDENCE.md.
