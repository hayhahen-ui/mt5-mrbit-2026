# Kế hoạch thực hiện BRIEF-GPT-R2 · 15/12/2026

Người dùng đã giao toàn bộ phạm vi trong brief. ZIP có hai cây giống nhau, hàng đợi IndexedDB v5 và đường ghi D1 theo loại, tối đa 32 dòng mỗi lô. Theo brief, 19 bản/phút × 1.440 × khoảng 5 dòng D1/bản vượt 100.000 dòng ghi mỗi ngày.

1. Thêm manifest và khóa ghi có hạn vào D1, giữ bảng cũ. Worker chỉ nhận ghi nhẹ theo dòng. Gói gzip gồm Neural, Kaizen và M5 dùng SHA-256, có kiểm tra khi tải lại và xử lý thử lại khi thiếu manifest.
2. Giữ nguyên outbox và mốc D1. Đọc song song lịch sử D1 và gói R2, so phiên bản theo loại và ID. Mỗi hồ sơ đợi tối đa khoảng 10 phút trong điều kiện bình thường để hai máy cùng có dữ liệu riêng vẫn đạt mục tiêu khoảng 288 gói/ngày. Đẩy sớm khi lô đầy, người dùng bấm nút, gộp hoặc khôi phục hàng chờ cũ.
3. Hiện tiến độ và lỗi, khóa chỉ ở RAM, Drive tùy chọn. Kiểm tra giới hạn cache Neural, không tự xóa lịch sử gốc.
4. Chạy test từng tệp, SQLite/R2 giả lập, Wrangler cục bộ, hai hồ sơ Chromium, kiểm tra kiểu và build cả hai cây. Đối chiếu patch, checksum, các tệp giao dịch và relay. Không push hoặc deploy.

Phạm vi tệp gồm hai bản của lib/sync/{client,model,store,queue,pack}.ts, components/{CloudSyncBar,NeuralArchiveSettings,KaizenArchiveSettings}.tsx, lib/archive/controller.ts, sync-worker/{wrangler.toml,migrations/0002_archive.sql,src/{index,archive}.mjs,test/{sqlite.mjs,api.test.mjs,archive.test.mjs,browser.py}}, tests/{test-cloud-sync,test-r2}.ts, AGENTS.md, EVIDENCE.md và tài liệu bàn giao. Không đổi engine, chính sách giao dịch hoặc cấu hình relay.

Kiểm tra thêm hai vite.config.ts vì chuỗi kiểm thử trong biến khóa đồng bộ từng xuất hiện ở bundle qua truy cập import.meta.env của module khác. Giới hạn các tiền tố Vite ở đúng các biến đang dùng. Kiểm tra bằng bản build có chuỗi giả, giữ cấu hình relay. Khi chạm ngưỡng cảnh báo Neural, cho phép người dùng bật thu gọn bản đệm đã xác minh trên R2.

Bổ sung web/package-lock.json để tái lập build sau khi npm ci báo thiếu các gói CSS đã khai báo. Dùng các phiên bản đã khóa ở gốc, loại gói chỉ phục vụ test tại gốc. Không thêm dependency hay đổi phiên bản gói đã khóa của web.
