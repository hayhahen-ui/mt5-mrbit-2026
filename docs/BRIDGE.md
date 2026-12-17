# Bridge 0–3 | MT5 SignalViewer

Mục đích là đối chiếu tín hiệu web với hai biểu đồ của MT5. Viewer không tính lại hướng, không mở, sửa hoặc đóng vị thế. Không dùng khóa của Exness, Telegram hay tài khoản 1349.

## 0. Kiểm tra máy

- Dùng máy được phép chạy EA và truy cập HTTPS. Đối chiếu **đầy đủ login và server** trong terminal trước khi gắn. Viewer chỉ kiểm tra đuôi 0350, không xác thực chủ tài khoản.
- Đăng nhập bằng mật khẩu chỉ đọc. Giữ Algo Trading và DLL imports tắt. Dùng hai chart riêng XAUUSDm và XAGUSDm, khung M15.
- Trong Tools → Options → Expert Advisors, cho phép WebRequest tới đúng `https://mt5-mrbit-2026-api.onrender.com`. Không mở cổng đến máy. Kiểm tra HTTP trên terminal, không dựa vào Strategy Tester.
- Nếu chưa cho phép kết nối, không có token, nhận HTML, hết hạn, mất kết nối hoặc lệch đồng hồ quá 30 giây, Viewer báo STALE và xóa các mức giá của nó.

## 1. API và Supabase

1. Kiểm tra migration `supabase/migrations/005_signal_feed.sql` trên Supabase thử nghiệm rồi áp dụng một lần trước khi chạy API mới. Không mở quyền cho anon hoặc authenticated. Hàm RPC ghi current, heartbeat và sự kiện trong cùng giao dịch.
2. Giữ SUPABASE_URL và SUPABASE_SERVICE_KEY ở Render Web Service. Cấu hình riêng SIGNAL_WRITE_KEY và SIGNAL_READ_TOKEN bằng hai giá trị ngẫu nhiên khác nhau. Dùng 32–256 ký tự chữ số ASCII hoặc dấu chấm, gạch nối, gạch dưới, dấu ngã. Có thể chạy `openssl rand -hex 32` hai lần trong môi trường tin cậy. Không lưu vào Git hay biến Vite.
3. SIGNAL_ORIGIN phải khớp chính xác origin web, mặc định `https://mt5-mrbit-2026-v2.onrender.com`. Client MT5 không gửi Origin. Mọi truy cập nghiệp vụ dùng Authorization Bearer qua HTTPS. CORS không thay thế xác thực.
4. Đường dẫn gốc là `/api/v1/signals`. POST gốc dùng khóa ghi. GET `/latest`, `/events?after=0&limit=100` và `/health` chỉ dùng token đọc. Latest và events có thể lọc `symbol=XAUUSD` hoặc `symbol=XAGUSD`. Cursor next của events là ID toàn cục, không dùng revision thay thế. Limit tối đa 200. Health trả tình trạng heartbeat của cả hai mã, kể cả khi chưa có dữ liệu. Kiểm tra stale từng mã, không chỉ HTTP 200.
5. Mỗi tiến trình áp hạn mức theo cửa sổ một phút với 60 lượt ghi, 120 lượt đọc và 300 yêu cầu trên mỗi địa chỉ kết nối trực tiếp. Proxy có thể dùng chung địa chỉ. Nếu tăng số instance, đặt thêm hạn mức chung ở gateway. HTTP 401 khi sai quyền, 409 khi xung đột hoặc quá cũ, 429 khi vượt hạn mức. Không ghi header xác thực vào log.
6. Nếu tắt Bridge, gỡ Viewer, xóa tệp token trên máy, tắt publisher và thu hồi hai khóa tại server. Các tuyến còn lại độc lập. Không cần xóa lịch sử SQL.

## 2. Cockpit

Trong SIG mở MT5 SignalViewer. Nhập khóa ghi và phí Exness từng mã, rồi chọn Lưu và phát. Khóa dạng rõ trong localStorage của máy này có thể bị script cùng origin đọc. Chỉ dùng thiết bị tin cậy. Không lưu khóa giao dịch ở đây. Chọn Tắt và xóa khóa để gỡ cấu hình. Khi dừng phát, trạng thái cuối tự hết hạn.

Giữ một cockpit chạy trên một thiết bị. Web Locks chọn một tab phát trong cùng hồ sơ trình duyệt nếu có hỗ trợ. Nếu tab bị treo, đóng hoặc trình duyệt hạn chế timer, heartbeat có thể ngừng. Không có tiến trình tạo tín hiệu trên server. Mất ACK thì publisher thử lại, ưu tiên trạng thái mới nhất. Không bảo đảm phát lại mọi biến động trong thời gian offline.

| Trường | Nghĩa |
|---|---|
| schemaVersion, symbol, timeframe, basis, cadenceSec | v1, XAUUSD hoặc XAGUSD, M15 là khung hiển thị, tick-poll 20 giây. Engine vẫn có thể seed bằng nến M5. |
| signalId, revision | ID gốc khi có hướng. Trạng thái không có hướng dùng ID ổn định theo mã. Mỗi bản gửi mới tăng revision theo mili giây, gửi lại bản cũ giữ nguyên cặp ID. |
| generatedAt, quoteAt, expiresAt | UTC ms lúc tạo bản gửi, lúc nguồn báo giá, hạn của dữ liệu. Tuổi tối đa 60 giây tính từ báo giá, hoặc từ lúc phát nếu CLOSED/NO_DATA. Heartbeat không làm mới báo giá cũ. |
| direction, engine, baseScore, macroAdj, finalScore | Hướng và engine gốc, điểm kỹ thuật, hiệu chỉnh vĩ mô, tổng chặn trong [0,100]. |
| quoteSource, price, ema20, roc10, atrProxy | Giá tham chiếu Gold-API, chỉ báo gốc và ATR-proxy theo đơn vị giá đóng băng tại entry. |
| entry, sl, tp1, tp2, tp3, rrPlanned, rrLive, fomo | Kế hoạch engine, RR gộp tại entry và tại giá tham chiếu mới nhất. FOMO theo cổng gốc. |
| feeBasis, feeUsdPerOz, rrNet | Ước lượng phí khứ hồi Exness USD/oz đã gồm spread và commission quy đổi. RR net bằng (khoảng lợi nhuận TP1 còn lại trừ phí) chia (khoảng lỗ đến SL cộng phí). Để trống nếu chưa đo. RR net khi đó là null. Không lấy phí Vantage hay giả định giá khớp thực tế. |
| status, marketClosed, blockedReasons | ACTIVE/BLOCKED chỉ mô tả tín hiệu. Các mã cản là SCORE_LOW (điểm cuối dưới 65), NEWS_HIGH, FOMO, INVALID_PLAN, RR_LOW. FLAT, CLOSED và NO_DATA xóa kế hoạch, lần lượt dùng mã FLAT, MARKET_CLOSED và NO_DATA. |

Các cờ này không cấp quyền vào lệnh. RR net chỉ để đối chiếu, không thay cổng gross hay quy tắc RADAR. Phát ngay khi đổi kế hoạch, trạng thái, điểm, phí hay cờ. Giá, EMA, ROC và RR biến thiên được cập nhật muộn nhất ở heartbeat mục tiêu 20 giây khi tab và mạng hoạt động. Heartbeat cùng kế hoạch không tạo sự kiện mới. Phiên bản cũ không ghi đè current hoặc gia hạn tín hiệu.

## 3. Cài và kiểm chứng Viewer

- Chép `NexusPilot/MRBIT_SignalViewer.mq5` vào MQL5/Experts của terminal. Biên dịch bằng MetaEditor. Xác nhận không có lỗi biên dịch trước khi gắn EA. Chỉ dùng tệp này, không gắn EA NexusPilot cũ lên chart quan sát.
- Tại File → Open Data Folder, tạo `MQL5/Files/MRBIT-reader.txt` chứa duy nhất dòng token đọc ASCII, không BOM. Không nhập khóa ghi. Chỉ cấp quyền đọc tệp cho tài khoản máy cần dùng.
- Gắn một Viewer cho từng chart. Mỗi EA gọi GET `/latest?format=viewer&symbol=XAUUSD` hoặc XAGUSD mỗi 5 giây, timeout 3 giây. Định dạng MR1 là một dòng ASCII có 19 trường phân tách bằng dấu |, theo chú thích hàm Display. Dấu gạch nối biểu thị trường trống. RR net ước tính hiển thị N/A khi thiếu phí hoặc giá vượt kế hoạch.
- Đối chiếu hai hướng, điểm, FOMO, giá Entry/SL/TP, trạng thái dưới 65 và giá trị RR với SIG cùng thời điểm. Không đòi giá web trùng Bid/Ask của broker. Xác nhận FLAT/CLOSED/NO_DATA xóa các đường giá. Thử token sai, mất mạng, dừng tab quá 60 giây, đổi mã và đổi khung, kiểm tra không có yêu cầu giao dịch từ Viewer.
- Kiểm tra cục bộ từ gốc repo sau khi cài Node dependencies. Chạy `node --loader ./ts-resolve-loader.mjs tests/test-signal-api.ts` và `node --loader ./ts-resolve-loader.mjs tests/test-signal-feed.ts`. Chạy `tests/check-signal-rpc.sql` sau 005 trên database thử nghiệm trống có role Supabase. Không chạy bài kiểm tra SQL trên kho thật.
