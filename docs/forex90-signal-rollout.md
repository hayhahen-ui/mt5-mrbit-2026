# Forex90: quy trình thử bộ lọc tín hiệu trước khi chuyển bản chạy

**Phạm vi:** đổi cách kiểm tra dữ liệu/điều kiện tự động, không thay ngưỡng RR/FOMO hay mở/đóng vị thế thật. Không chuyển sổ local từ Render sang Forex90 trong đợt này. Kiểm thử bằng fixture không phải chứng cứ đã chạy một phiên live.

## Trước khi thử staging

1. Ghi lại SHA, bundle hiện tại của Forex90 và Render, trạng thái các vị thế paper còn AUTO trên trang cũ và cách hoàn tác. Chỉ ghi nhận, không reset hoặc thao tác lệnh. Không chép lệnh vào site mới.
2. Dùng một bản staging tách biệt; không dùng khóa Telegram, khóa giao dịch, DB có quyền ghi hoặc cấu hình tài khoản đang giao dịch. Không lấy lại khóa từ bundle hay gửi khóa qua chat. Không bật thêm tab quét liên tục trên cùng quota TwelveData. Nếu thử feed live, dùng một nguồn đã cấp quyền và ngân sách cho staging hoặc phát lại đúng mẫu lấy từ tiến trình đang chạy.
3. Tách rõ giờ nguồn cung cấp, giờ hệ thống nhận và giờ đánh giá. Giá không có giờ nguồn, DAILY hoặc quá cũ chỉ được hiển thị, không có quyền quyết định tự động. Không nới hạn độ tươi để che thiếu mẫu. Nếu nguồn forex hiện cho phép một vòng nến mỗi 30 phút và ngưỡng giá tươi 15 phút, cần kiểm tra độ phủ trước khi đổi hạ tầng hay quota.
4. Chạy thử đối chiếu một phiên London hoặc New York với cùng dữ liệu đầu vào: kênh cũ quan sát bình thường; kênh mới chỉ ghi lý do, không gửi Telegram, không quản lý lệnh.

## Điều kiện nghiệm thu trước khi mở quyền gửi

- Chấm lại cùng dữ liệu với cùng cấu hình ra cùng kết quả; khác biệt giải thích được bằng giờ nguồn, lịch tin, RR/FOMO hoặc rule cụ thể.
- Không phát khi nguồn mất/quá hạn, lịch không xác minh, sai mã, hoặc có tin HIGH trong cửa sổ lọc. Ghi số ứng viên, số chặn từng lý do, số thiếu dữ liệu và chênh thời gian nguồn → quyết định; không chỉ dùng nhãn FEED LIVE.
- Mỗi ứng viên có ID ổn định trước khi truyền; nguồn tới lại muộn/trùng không tạo thêm thông báo. Kiểm tra thử khôi phục sau một lần ngắt, và kiểm tra rollback về bản trước trong staging.
- Chỉ chuyển người vận hành sang Forex90 sau khi xác minh được SHA deploy của staging và kết quả phiên đối chiếu. Việc bật Telegram hoặc đổi vị thế/AUTO là bước riêng, không nằm trong kiểm thử và không được bật tự động.
