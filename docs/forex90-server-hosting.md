# Forex90 — vận hành bộ quét thử trên một máy chủ

**Chưa chuyển hệ thống thật.** Mục tiêu đợt này là kiểm tra vòng quét và bảng
đối chiếu chỉ đọc. `status: "blocked"` cùng `signals: []` là chủ đích, **kể cả
khi có giá thật**. Không có đường gửi Telegram, thao tác MT5 hay đồng bộ tài
khoản trong quy trình này. Giữ nguyên site đợt 1, CSP ngoại tuyến, tên miền
chính và API cũ. Không dùng Blueprint `render.yaml` đang trỏ `main`.

## Chạy thử không gọi nhà cung cấp

Ở **gốc** repo dùng Node 24 và dependencies từ lockfile gốc. Loader cần
TypeScript nên không bỏ devDependencies. Ví dụ cho shell POSIX:

```sh
npm ci --include=dev --ignore-scripts --no-audit --no-fund
FOREX90_MODE=fixture FOREX90_WEB_DIR=forex90-dashboard PORT=8080 \
  node --loader ./ts-resolve-loader.mjs forex90-server/main.mjs
```

Với máy cục bộ không đặt `RENDER`, mở `http://127.0.0.1:8080/`. Không dùng
Vite hoặc `web/dist`. Kiểm tra từ cửa sổ khác:

```sh
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8080/api/forex90/snapshot
```

- Sau vòng đầu: `mode=fixture`, nhãn thử, XAUUSD và XAGUSD mô phỏng, không
  có tín hiệu. Đóng mọi tab; sau hơn 30 giây kiểm tra lại: cùng `instanceId`,
  `sequence` tăng, `generatedAt` mới hơn. Nhiều lượt GET không phải nhiều vòng quét.
- HTTP 200 của `/healthz` chỉ là sức khỏe dịch vụ. Xem thêm `status`,
  `reasons`, `trace`, mã đủ/thiếu, `sourceAt` và `receivedAt`; kiểm riêng
  trường hợp nguồn im lặng. Đối chiếu log `forex90.cycle` theo
  `instanceId` và `sequence`; các log này không đủ để tái hiện mọi đầu vào. Không suy ra thành công từ HTTP 200 hoặc trang tải được.
- Dừng bằng SIGTERM/Ctrl-C. Thử khởi động lại trong chế độ mô phỏng;
  `instanceId` đổi là một khoảng gián đoạn, không nối số thứ tự hai lần chạy.

## Chọn nơi chạy

1. Ưu tiên **máy luôn bật sẵn có, được chủ máy cho phép**, tài khoản riêng
   quyền tối thiểu, đồng hồ chuẩn, một tiến trình. Chỉ dùng loopback khi
   chạy cục bộ. Muốn xem từ xa cần lớp truy cập riêng được duyệt. Không
   coi máy thử tạm thời hoặc một tab trình duyệt là cam kết chạy suốt phiên.
2. Nếu dùng Render, ứng dụng vừa quét vừa phục vụ HTTP nên chọn **một Web
   Service riêng** trong Staging, không phải Static Site hay Background Worker.
   [Worker](https://render.com/docs/background-workers) không nhận kết nối
   vào. [Web Free](https://render.com/docs/free) ngủ sau 15 phút không có
   traffic vào và chia sẻ 750 giờ/tháng toàn workspace; vòng quét ra ngoài
   không chống ngủ. Chỉ phù hợp kiểm giao diện ngắn. Không dùng ping giả.
3. Chỉ sau duyệt chi phí và phạm vi truy cập mới tạo
   [Web Service trả phí](https://render.com/docs/compute-plans) riêng:
   chọn nhánh `forex90/staging-server` và kiểm SHA đã duyệt, tắt tự triển khai,
   một instance, không scale,
   thư mục gốc repo, build bằng lệnh cài trên, start bằng lệnh Node trên.
   Render cung cấp `PORT`; đặt `FOREX90_MODE=fixture`,
   `FOREX90_WEB_DIR=forex90-dashboard`, health check `/healthz`.
   Không cấp nhóm biến Production, PAT, token, khóa giao dịch hoặc quyền ghi DB.
   [Web Service](https://render.com/docs/web-services) có địa chỉ công khai:
   mặc định không coi dashboard này là riêng tư. Chỉ cho xem dữ liệu được
   phép công bố; dữ liệu nội bộ phải nằm sau cơ chế kiểm soát truy cập.
4. Không phát hành bản mới giữa phiên. [Deploy](https://render.com/docs/deploys)
   có thể làm hai tiến trình chồng nhau. Muốn vận hành dài hạn phải có khóa
   độc quyền, checkpoint và lưu nhật ký bền, chống trùng theo mã/giờ nguồn,
   thử restart và phát lại. [Đĩa Render](https://render.com/docs/disks) chỉ
   có cho dịch vụ trả phí phù hợp; gắn đĩa không tự biến RAM thành checkpoint.
   Khi chưa có các kiểm soát này, mất mẫu hoặc restart phải ghi là phiên
   không trọn vẹn. Hoàn tác bằng dừng **riêng** tiến trình thử, không thay
   đổi luồng cũ và không dùng bản thử làm dự phòng cho lệnh.

## Nguồn và điều kiện nghiệm thu

- **Hai kim loại**: chỉ sau khi được phép dùng nguồn, chọn
  `FOREX90_MODE=live` cùng `FOREX90_APPROVED_SOURCE=gold-api-metals`.
  [Gold API](https://gold-api.com/faqs) mô tả `/price` không cần khóa,
  cập nhật 30 giây, `updatedAt` là lúc họ lấy giá, không phải giờ khớp
  của broker. [Điều khoản](https://gold-api.com/terms) không bảo đảm độ chính xác.
  Đây là kiểm tra đường đi của giá kim loại, không phải chạy đủ 12 mã.
  Không sử dụng endpoint lịch sử hoặc các khóa tài khoản để bù mẫu.
- **Không tốn thêm credit Twelve Data**: dùng bản sao chỉ đọc, riêng tư của
  đúng dòng dữ liệu mà một collector đã được phép thu. Nếu chỉ có file thì
  [phát lại](../tools/forex90-shadow-replay.md) bằng CLI JSONL, **không phải**
  nạp vào server như feed live. Nếu cần thử đồng thời phải có adapter tách
  cùng mẫu cho hai bên, không chạy hai poller. Chưa có adapter đầy đủ thì
  chưa thể xác nhận thử trực tuyến đủ 12 mã. Không lấy khóa trong trình duyệt.
- `src/lib/twelvedata.ts` khai báo 10 mã tải nến; 48 vòng/ngày trong
  `useMarketData.ts` tương đương khoảng 480 credit nếu mỗi mã tốn 1 credit,
  chưa tính mở lại, gọi tay và retry. Nhân đôi là khoảng 960, vượt
  [Basic 800/ngày, 8/phút](https://twelvedata.com/pricing). Phải xác nhận
  [quyền xử lý và chia sẻ](https://twelvedata.com/terms) của gói đang dùng.
  Chu kỳ 30 phút không tự bảo đảm giá mới dưới 15 phút. Ghi khoảng trống,
  không đổi giờ nguồn và không nới ngưỡng. ER-API DAILY chỉ để tham khảo.
- **Không dùng thay thế**: `forexJournal.ts:buildSnap` lưu thời điểm chụp,
  giá một số mã và tóm tắt tin. Tệp `data:forex/*.jsonl` hoặc bản xuất
  `m5Shadow.ts:ShadowRow` riêng lẻ không chứng minh có đủ giờ nguồn/nhận,
  spread, lịch và bộ luật đúng thời điểm. Không đổi tên trường để giả LIVE.
- **Một phiên trọn vẹn**: dùng `src/lib/sessions.ts` (08:00–17:00 giờ
  Europe/London hoặc America/New_York, theo ngày và DST). Thu đủ lịch sử
  làm nóng **trước** giờ mở; đối chiếu 12 mã theo dữ liệu thực sẵn có,
  gồm EURGBP từ hai nến cùng mốc, giờ nguồn/nhận/đánh giá, nến đã đóng,
  spread, lịch tin kèm giờ đọc, bộ luật có phiên bản, tham số engine và
  quyết định tham chiếu đã bỏ thông tin riêng. Đếm theo mã các mẫu mới,
  trùng, thiếu, trễ, lý do chặn và chênh với luồng cũ; báo cả khoảng
  không có dữ liệu. Chạy lại cùng đầu vào, so khớp kết quả; không suy
  diễn từ fixture. [Quy trình chuyển đổi](forex90-signal-rollout.md)
  còn yêu cầu xác nhận riêng trước khi đổi nguồn hoặc bật gửi.
