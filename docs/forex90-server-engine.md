# Forex90: bộ quét trên server, giai đoạn đối chiếu

**Chưa phát tín hiệu.** Server chạy độc lập với tab trình duyệt. Một tiến trình Node giữ lịch sử trong RAM, lấy giá, gọi engine gốc và tạo ảnh chụp kết quả. Trình duyệt không tính tín hiệu và không thể kích hoạt thêm lượt quét. Không có đường ghi tài khoản, lệnh, Telegram, DB hoặc khóa API. API xem không có xác thực: chỉ dùng dữ liệu công khai hoặc giả lập, không đưa dữ liệu khách hàng vào.

## Chạy thử từ thư mục gốc

Node 24, cài theo lockfile gốc bằng `npm ci --include=dev` vì loader dùng TypeScript lúc chạy. Không cần Vite hoặc build cockpit cũ.

```sh
node --loader ./ts-resolve-loader.mjs --test forex90-server/scanner.test.mjs
FOREX90_WEB_DIR=forex90-dashboard node --loader ./ts-resolve-loader.mjs forex90-server/main.mjs
```

Mặc định: http://127.0.0.1:8080/, `FOREX90_MODE=fixture` không truy vấn mạng bên ngoài. Bỏ `FOREX90_WEB_DIR` để chỉ phục vụ API. `PORT` phải từ 1 đến 65535. Môi trường Render (`RENDER=true`) lắng nghe trên 0.0.0.0. Chỉ dùng thư mục giao diện chỉ đọc chuyên biệt, không dùng repo hay bản dựng dashboard cũ.

Chỉ sau khi xác nhận quyền sử dụng và phân phối dữ liệu, đặt **đồng thời** `FOREX90_MODE=live` và `FOREX90_APPROVED_SOURCE=gold-api-metals`. Đây là chế độ **đọc giá**, không mở quyền phát tín hiệu. Mỗi chu kỳ gọi GET cố định hai đường dẫn /price/XAU và /price/XAG của api.gold-api.com, không chuyển hướng, tối đa 10 giây, 16 KiB mỗi phản hồi. Khoảng chờ là 30 giây **sau khi** hoàn tất lượt trước, kể cả khi không có người xem. Có thể gần 5.760 yêu cầu/ngày cho một tiến trình. Không tự đổi sang nguồn khác, giá ngày hoặc giá giả khi mất dữ liệu.

## Điều kiện vận hành

- Một replica duy nhất; không chạy cron song song. Không có khóa phân tán: khi thay phiên bản cần dừng bản cũ trước nếu không được phép quét trùng. Restart mất lịch sử, bộ lọc trùng và thiết lập trước; instanceId đổi và sequence bắt đầu lại từ 1. Không có đảm bảo 24/7 nếu host ngủ hoặc tự tắt.
- `GET /healthz`: liveness vòng quét (ok), số giá hợp lệ (quoteCount), ready luôn false, **không** chứng nhận dữ liệu hoặc quyền phát. `GET /api/forex90/snapshot`: snapshot mới nhất gồm mode, instanceId, sequence, generatedAt, status, reasons, quotes, signals, trace; thời gian epoch mili giây. Trước vòng đầu trả 503; sau lỗi không tái dùng giá cũ. Server và UI không giữ snapshot quá 45 giây; mỗi báo giá còn bị giới hạn riêng 120 giây theo giờ nguồn. Mỗi chu kỳ ghi một dòng JSON forex90.cycle ra stdout với số lượng, mốc nguồn/nhận của giá hợp lệ và lý do chặn; không ghi giá hay phản hồi thô. Xem cả QUOTES_INCOMPLETE và trace từng mã, không chỉ HTTP 200.
- Chỉ chấp nhận thời gian nguồn có múi giờ, không sau giờ nhận và tuổi dưới 120 giây. Chặn thời gian trùng/lùi và bước nhảy bất thường theo ngưỡng của quoteGuard: vượt 2% cần ba mốc mới liên tiếp cùng vùng lệch dưới 0,5%; ngắt đồng thuận khi mất nguồn, trùng, lùi, lỗi hoặc cách nhau từ 120 giây. Trạng thái xác nhận tách theo mã và tiến trình. Sau gián đoạn từ 120 giây giữa hai mốc nguồn, làm nóng lại lịch sử. Trace đếm số mẫu giá được PriceHistory giữ, **không** phải số nến đã đóng.
- Dùng trực tiếp PriceHistory, evaluateSignal (không ghi Kaizen), assessSignalSafety trong src/lib. Cần 20 mẫu để đạt warmup. Spread chưa biết, lịch chưa xác nhận, luật chưa sẵn sàng; chỉ đối chiếu logic, không dùng giá trị giả định để quyết định giao dịch. Fixture hoàn toàn tách khỏi dữ liệu thật.
- Trạng thái luôn blocked và signals luôn rỗng. Chưa có nguồn FX intraday, nến đã đóng và lịch sử tương đương, spread thật, lịch tin xác minh, tập luật server, thiết lập engine và đối chiếu kết quả khi khởi động lại. Không có biến môi trường nào bỏ qua được các điều kiện này. Không thay dịch vụ đang vận hành bằng bản này.
