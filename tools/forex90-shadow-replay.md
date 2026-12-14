# Forex90: chạy đối chiếu offline trước khi chuyển luồng tín hiệu

Tiện ích JSONL chạy đúng `PriceHistory`, `evaluateSignal`, `assessSignalSafety` trong repo. Không poll mạng, ghi DB, gửi Telegram, xử lý tài khoản/vị thế hoặc đặt lệnh. Không phải tiến trình chạy thường trực; không cấp quyền hay sửa cấu hình Render/Vercel.

Từ gốc repo đã cài dependencies (`npm ci` nếu chưa cài):

```sh
node --loader ./ts-resolve-loader.mjs tools/forex90-shadow-replay.ts \
  < tools/fixtures/forex90-shadow-session.jsonl > shadow-forex90.jsonl
node --loader ./ts-resolve-loader.mjs --test tests/test-forex90-shadow-replay.ts
```

Fixture là giá mô phỏng, không phải dữ liệu thị trường. Để đối chiếu một phiên thật, chỉ truyền bản xuất **đã chuẩn hóa và bỏ thông tin nhạy cảm**; lệnh này không tự lấy dữ liệu. Mỗi dòng là một mã trong nhóm tài sản của repo:

- `at` (giờ đánh giá), `sourceAt` (giờ nguồn xác nhận hoặc `null` nếu thiếu), `receivedAt` (giờ nhận phía hệ thống), đều theo epoch **mili-giây**; các dòng theo thứ tự `at` không giảm. Dùng đúng giờ lịch sử, không thay bằng thời điểm xuất file.
- `symbol`, `price`, `source` (`LIVE`/`DAILY`/`OFFLINE`), `spread` (pips). `LIVE` là phân loại từ hệ thống xuất; tiện ích không xác minh nguồn độc lập.
- `calendarStatus` (thiếu → `unknown`), `calendarReadAt` là giờ hệ thống đã đọc lịch, `news` là snapshot lúc đó, với `eventAt` (epoch), `currency`, `impact` (`HIGH`/`MED`/`LOW`). Không gọi lại nguồn lịch ngày hôm nay để đánh giá lại phiên cũ. Lịch tự khai là `live` nhưng thiếu giờ đọc, giờ đọc ở tương lai hoặc không có sự kiện sẽ hạ xuống `unknown`; quá hạn thì hạ xuống `stale`.
- `knowledge` là mảng `KnowledgeEntry` đã xuất tại thời điểm đó (`[]` chỉ khi biết chắc snapshot rỗng); thiếu/`null` bị coi là chưa sẵn sàng. Luật sai cấu trúc hoặc chỉnh sửa sau giờ đánh giá làm dừng replay. Không chép thông tin tài khoản, token, API key hay dữ liệu riêng vào đây.

Output gồm ID `symbol:sourceAt`, các mốc giờ, lý do lọc, hướng, trạng thái và RR. Trùng/lùi giờ nguồn bị bỏ qua theo mã; chỉ mẫu giá LIVE đủ mới được làm nóng lịch sử. ID và trạng thái lặp lại khi phát lại đúng input, nhưng watermark không được lưu qua lần chạy khác. Input sai cấu trúc hoặc sai thứ tự dừng với exit code 1; các dòng stdout trước lỗi không phải một phiên đối chiếu hoàn chỉnh.

`eligible-local-rules` chỉ nói mẫu đó lọt qua luật với input đã cung cấp, **không phải tín hiệu gửi thật**. Không có dữ liệu vĩ mô, cấu hình cá nhân hay webhook; không được suy ra đã khớp 100% với web/production. Đối chiếu thêm giờ/mã/hướng và nhóm lý do bị chặn với log chỉ đọc trong một phiên có dữ liệu thật trước khi cân nhắc chuyển nguồn.
