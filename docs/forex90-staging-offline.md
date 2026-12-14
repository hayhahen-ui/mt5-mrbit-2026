# Forex90 — bản thử giao diện ngoại tuyến

Chỉ dùng nhánh `forex90/staging-phase1`. Không merge cấu hình nhánh thử vào
`main` khi chưa rà soát lại. Không chạy Blueprint `render.yaml`, không dùng
Preview của ứng dụng Production và không sao chép biến môi trường của nó.

- Render → **Staging** → **Static Site** mới; chọn đúng nhánh thử, thư mục
  gốc `web`, lệnh build `npm install && npm run build -- --mode forex90-staging`,
  thư mục xuất `dist`; tắt tự deploy. Không thêm khóa, nhóm biến môi trường,
  tên miền thật hoặc kết nối backend. Dùng một origin riêng chưa từng dùng
  cho Production; không nhập tài khoản/khóa hoặc dữ liệu thật.
- Trước khi mở trình duyệt, kiểm tra HTML đã phát hành: meta CSP đầu tiên
  trong head, trước mọi script/link, chứa `connect-src 'none'`; sau đó
  kiểm tra nhãn STAGING và không có request tới server thật. Không đạt thì
  **dừng**. Khuyến nghị thêm cùng CSP dưới dạng HTTP header trên site thử,
  kèm `frame-ancestors 'none'` (chỉ header mới hỗ trợ chỉ thị này).
- Không có giá live, Telegram, nguồn tin trực tuyến hoặc đồng bộ từ xa.
  CSP chặn request của tài liệu; app có thể vẫn thử gọi và báo lỗi mạng,
  hiển thị dữ liệu mẫu hoặc ghi vào bộ nhớ cục bộ. Không dùng nút lệnh,
  AUTO hay liên kết dẫn ra ngoài. Đây không phải phiên shadow thị trường.
- Hai tệp `vercel.json` chỉ tắt tự triển khai Git của nhánh này; không dùng
  triển khai thủ công qua Vercel. Cấu hình Vite này **chỉ dành cho nhánh
  thử**: mọi build thiếu mode trên đều dừng, kể cả khi máy build không cấp
  tên nhánh. Không chạy dev server hay `vite preview`; chỉ phục vụ tĩnh
  `dist` đã xác minh. Tất cả biến `VITE_*` có giá trị (kể cả từ .env) đều
  khiến build dừng; không đặt khóa dưới tên khác.
- Khi tích hợp vào bản chạy thật, **loại bỏ phần cấu hình ngoại tuyến này**
  ở cả hai cây (Vite và Vercel); chỉ lấy thay đổi nghiệp vụ đã được duyệt,
  rồi kiểm thử lại. Không merge nguyên nhánh này.
