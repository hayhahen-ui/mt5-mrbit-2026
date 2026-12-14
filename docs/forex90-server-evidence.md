# Forex90 — bằng chứng thử bộ quét server

Base: `d613d00804b43c71eff836457dcbcf4631392568`. Mục tiêu: hệ thống
tự chạy một vòng quét ở server; trình duyệt không gọi nguồn thị trường,
không tính tín hiệu, không ghi tài khoản và không gửi cảnh báo.

## Đã kiểm chứng tại máy thử

- 14/14 bài `node:test` (7 server, 7 hợp đồng hiển thị). Test HTTP chạy
  entrypoint Node thật, gồm GET duy nhất, snapshot không cache, quote
  sai/cũ/trùng bị loại, đồng bộ lượt chồng nhau, trường hợp ngắt nguồn,
  UI không hiển thị tín hiệu từ phản hồi không đúng giao thức.
- Một tiến trình fixture tự tăng sequence 1→2 sau khoảng 30 giây
  không có browser request, cùng instanceId; 2 giá mẫu, 0 tín hiệu.
- Hai endpoint Gold API phản hồi trực tiếp có `updatedAt` và mã đúng.
  Một lần đo qua tiến trình adapter trên máy thử gặp timeout, giá
  bị bỏ và số tín hiệu vẫn là 0; đây chưa phải bằng chứng ingest live ổn định.

## Chưa kiểm chứng

- Vòng quét đầy đủ 12 mã, nguồn nến đóng trong phiên và kiểm tra giống
  bản cũ bằng cùng dữ liệu, lịch tin, bộ luật, spread và tham số chấm điểm.
- Chạy trọn một phiên London/New York và chống trùng bền qua restart/deploy.
- Không chuyển DNS hay cấu hình Production. Không bật Telegram hoặc quyền đặt lệnh.
- Bộ đọc này là màn hình so sánh thử, không phải thay thế đủ 11 tab cockpit.
  Xem [chạy thử](forex90-server-engine.md) và [vận hành](forex90-server-hosting.md).
