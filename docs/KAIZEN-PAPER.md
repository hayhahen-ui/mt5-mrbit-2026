# Kiểm tra MT5-MRBIT và vòng đo PAPER · 30/12/2026

Nguồn đối chiếu là main `e59dac1`, nhánh `devin/1798615723-mt5-kaizen` và dữ liệu đọc từ `df222d4`. Giữ riêng nhánh data. GitHub ghi [#30](https://github.com/hayhahen-ui/mt5-mrbit-2026/pull/30) đang mở từ data sang main, mô tả trống, không có sự kiện đóng trong lịch sử đã đọc. Theo AGENTS, nhập data làm lẫn lịch sử giá vào main và có thể kích hoạt build. Chỉ đọc PR này.

## Phát hiện theo mức độ

| Mức | Quan sát và ảnh hưởng | Xử lý |
| --- | --- | --- |
| Cao | Publisher chấp nhận mọi HTTP 2xx có JSON khớp ID và revision. XAG có thể báo ACK khi việc ghi còn chờ. | Kiểm tra HTTP 200, ok, ID, revision và kết quả RPC. Chỉ hiển thị ACK tín hiệu. |
| Cao | Giờ nhận trên trình duyệt từng làm mới giá nguồn cũ. Poll lặp có thể xác nhận nhầm gap, giữ tín hiệu và định giá vị thế. | Dùng thời gian nguồn, chặn giờ tương lai, loại tick kim loại trùng hoặc đi lùi trước guard. Ngừng hiển thị tín hiệu khi hết hạn, kể cả khi poll lỗi. |
| Cao | STOP mất kết nối, JSON hỏng hoặc hết quota có thể làm sai trạng thái sổ PAPER. | Giữ yêu cầu đóng qua reconnect. Báo lỗi và khóa mở khi lỗi lưu trữ. Nếu cả hai ghi STOP đều lỗi, khóa bộ nhớ chỉ bảo vệ tab hiện tại. Kiểm tra lại từng tab và kho trước khi mở lại. |
| Cao, cần duyệt riêng | Trong EA NexusPilot, Analyze có thể trả về sớm khi bị khóa mà vẫn giữ kế hoạch cũ. Handler 1-Click đọc GetLatestSignal và kiểm tra hướng. Các lần PositionOpen theo tầng dùng bool, chưa đối soát ResultRetcode/deal từng tầng. | Nguy cơ kế hoạch cũ, khớp một phần hoặc lặp khi thử lại. Cần kiểm tra chốt ngay trước lệnh và đối soát từng tầng trên tester riêng. Chưa chạy hoặc sửa EA. |
| Cao, cần duyệt riêng | Trong handler positions, kiểm tra agentAuth áp cho bản ghi do agent tạo. Chưa thấy xác thực tương đương cho đọc và ghi từ browser tại handler. Khóa ghi MR2 ở localStorage, biến VITE được đóng gói phía client. | Cần xác minh lớp kiểm soát phía trước API, phân quyền theo người dùng và phạm vi khóa. Chưa kiểm thử quyền trên live. |
| Trung bình | Phase B từng thay giờ vào thiếu bằng giờ đóng. Lọc theo phiên có thể học từ tương lai. | Từ chối mẫu thiếu giờ, dùng UTC và lịch phiên địa phương. Ghi số loại trước khi train. |
| Trung bình | Tab ngủ, hết credit, lỗi API, nhiều máy hoặc lệch đồng hồ có thể ngắt dữ liệu hoặc tạo sổ khác nhau. | Theo dõi heartbeat từng mã, outbox, độ tuổi giá, lỗi lưu và version cấu hình. Web Locks/lease chỉ điều phối cùng origin trên cùng hồ sơ trình duyệt. |

## Đường đi của XAG và giới hạn xác minh

- Cockpit React build từ `web/`. Bot PAPER XAUUSD/XAGUSD ghi sổ riêng trong trình duyệt. Sổ 1-Click có mirror positions, hàng đợi sửa/đóng theo ID. Outbox D1/R2 phục vụ đồng bộ dữ liệu. Chưa tìm thấy consumer đổi các bản ghi này thành lệnh Exness.
- MR2 gửi quan sát qua POST `/api/v1/signals` đến API Render và RPC Supabase. Khóa theo mã và đầu nến M15 UTC, một kế hoạch có hướng, revision theo lần cập nhật. Chu kỳ kiểm tra 5 giây, heartbeat 20 giây, timeout 8 giây. Mất ACK thì giữ ID và revision khi nội dung còn như cũ trong cửa sổ retry. Đổi nội dung, hết hạn, 409 hoặc tới heartbeat có thể tạo revision mới. HTTP 200 kèm event/heartbeat/duplicate chỉ xác nhận ghi. HTTP 202 còn chờ. Không suy ra khớp lệnh từ ACK.
- MRBIT_SignalViewer chỉ GET latest mỗi 5 giây, timeout 3 giây. Kiểm tra điều kiện đăng nhập cục bộ, quyền WebRequest, mã chart XAGUSDm ánh xạ XAGUSD, M15, giá 5–300 USD/oz, trạng thái thị trường, source time và HTTP 410. Viewer hiển thị, không gọi hàm giao dịch. Xem [hợp đồng MR2](BRIDGE.md). MR2 giữ hợp đồng RR gross và trường RR net theo chi phí cấu hình riêng. Bot PAPER kiểm tra cả RR kế hoạch và RR tại giá mới **net ≥1.6**.
- Để kết luận sự cố cũ, cần ghép mốc UTC và mã tương quan đã che giữa request, hàng đợi thực thi ngoài repo nếu có, consumer, Experts/Journal, retcode và lịch sử deal. Đối chiếu hướng BUY/SELL, hậu tố mã, phiên và trạng thái hết hạn. Chỉ đọc bằng chứng đã ẩn danh. Không phát lại request giao dịch. Hiện thiếu log hai đầu, chưa xác định được nơi trả 202 hoặc trạng thái deal.
- NexusPilot chạy độc lập trong terminal, dùng _Symbol và _Period, SMC/Trend/MeanRev, timer 300 ms và quét 5 giây. Rủi ro mặc định 1% vốn nhỏ hơn giữa equity và balance, khóa DD ngày 4%, spread trên 2,5 lần trung bình và cửa sổ tin trong Analyze. Deviation 10 points, có chia tầng TP và quản lý BE. Cần xác minh baseline DD sau restart và giờ server. Không quy các mặc định này cho broker hoặc PAPER.

## Dữ liệu và tín hiệu

- XAUUSD, XAGUSD lấy Gold-API 20 giây. Forex gồm EURUSD, GBPUSD, USDJPY, AUDUSD, NZDUSD, USDCAD, USDCHF, EURJPY, GBPJPY, EURGBP. TwelveData M5 cho 9 cặp, EURGBP từ hai nến chung EURUSD/GBPUSD. Tuổi giá M5 tính từ mốc sớm hơn giữa giờ đóng và giờ yêu cầu, với EURGBP dùng nguồn cũ hơn. Đây là giới hạn thời gian từ nến, thiếu timestamp tick riêng. Cache có thể chứa nến tới 35 phút sau đóng. LIVE chỉ hợp lệ dưới 15 phút cho forex và dưới 60 giây cho kim loại. ER-API DAILY chỉ tham khảo H1. Chu kỳ TwelveData 30 phút có khoảng trống LIVE.
- M15 là khung khóa, có mẫu từ tick và M5. EMA20 tối đa 20 điểm, ROC10 tối đa 20 và phiên tối đa 5, chuẩn hóa trên 45 rồi điều chỉnh macro từ −12 đến +8. Phiên Tokyo/Sydney 3 điểm, London/New York 5. Gate PAPER 65 và RR net 1.6, chặn HIGH, knowledge, FOMO trên 0,5 ATR. SL 1,5 ATR-proxy, TP1 2,5 ATR, TP2/TP3 2R/3R cho kế hoạch nhiều tầng. Với giá vào đúng kế hoạch chưa làm tròn, cần ATR ít nhất 26 lần chi phí theo giá để đạt RR net. Giữ gate. Lịch chung từ Chủ nhật 17h đến thứ Sáu 17h New York, DST theo IANA. Lịch kim loại riêng, ngày nghỉ và giờ bảo trì broker chưa được mô hình hóa đầy đủ.
- Bot mặc định tắt, chỉ PAPER, 0,01 lot, biên 0,01–0,10, một vị thế mỗi mã, cooldown 15 phút, tối đa 2.000 dòng mở và đóng. Kiểm tra lại RR, FOMO và SL/TP theo giá mới, từ chối requote bất lợi. Gap qua SL khớp tại giá quan sát, TP cứng giới hạn ở TP. STOP giữ chờ giá mới khi thị trường đóng hoặc nguồn mất. Chưa mô phỏng độ sâu, trượt giá trong lúc mất tick, retcode broker hay DD toàn tài khoản. Sàn mềm bằng hai lần phí khứ hồi, ngưỡng +5/−2 USD gross, sổ net trừ phí và cộng swap có dấu.
- Poll và bot cần tab hoạt động. Cron GitHub theo UTC chạy FRED hàng ngày 00h30, digest 01h, lịch Forex Factory Chủ nhật 00h, gold flows ngày 5 lúc 01h. Telegram relay tùy cấu hình có ngưỡng mặc định 80 và khử trùng 30 phút. Cần kiểm tra tuổi lịch tin và trạng thái chuyển phát riêng khi lỗi mạng. Phần cảnh báo mới dùng UI và sự kiện cục bộ OPEN/CLOSE/lỗi kho, không gửi thông báo ra ngoài.

## Đo mỗi ngày và mỗi tuần

Xuất CSV Bot PAPER trước khi xóa lịch sử. Giữ bản gốc riêng theo hồ sơ, cấu hình và phiên bản. Chạy tại gốc repo, dùng Python 3.11+ và Node 24. Các đường dẫn CSV bên dưới là ví dụ đầu vào cục bộ.

```sh
python3 tools/ml/paper-report.py --period day paper.csv
python3 tools/ml/paper-report.py --period week paper.csv
python3 tools/ml/build-dataset.py --ref df222d4 --csv /tmp/phase-b.csv --out /tmp/phase-b.json
node --loader ./ts-resolve-loader.mjs tools/ml/replay.ts df222d4
```

1. Sau 00h UTC mỗi ngày, kiểm tra số lệnh mở, STOP chờ, lần mất dữ liệu và lỗi ghi. Đọc báo cáo theo ngày đóng UTC và tuần ISO, gồm tổng và nhóm mã, M15, phiên vào, engine, cấu hình và ATR/giá vào dưới hoặc từ 10 bp. Mốc này chỉ phân nhóm biến động. Đếm mọi lệnh đóng kể cả tay và STOP. Hit = net USD dương, RR là RR net lúc vào, R thực hiện = net USD chia rủi ro cộng phí. DD từ đỉnh tổng R đã đóng trong từng nhóm và kỳ. Không suy DD equity hay lỗ thả nổi từ CSV.
2. CSV UTF-8 có thể có BOM, ISO có múi giờ. Nhập nhiều tệp cùng hồ sơ để loại trùng theo signalId. Bản ghi xung đột, sai chế độ, thiếu trường bắt buộc, lệch M15, giá trị phi hữu hạn hoặc sai phép tính net làm dừng báo cáo. CSV cũ thiếu mode/timeframe chỉ dùng khi biết nguồn là Bot PAPER M15. Thiếu phiên/engine/ATR ghi unknown. Không trộn với CSV Phase B. Báo cáo rỗng nghĩa là chưa có mẫu.
3. Cờ alert khi DD đã đóng ≥3R, hoặc từ 20 lệnh và tổng R ≤0. Mỗi thứ Hai so với 4 tuần trước cùng nhóm. Rà soát nếu hit giảm ≥10 điểm phần trăm hoặc R trung bình giảm ≥0,2R khi mỗi phía đủ 20 mẫu. Thiếu log, duplicate xung đột hoặc quote quá hạn thì kiểm tra dữ liệu trước. Cờ chỉ cảnh báo.
4. Chốt trước giả thuyết, cửa sổ, bộ mã và tiêu chí. So sánh shadow với đối chứng cùng thời gian, tính cả mã thiếu dữ liệu. Giữ ứng viên để xin duyệt nếu ≥100 kết quả độc lập mỗi nhánh, R net trung bình ngoài mẫu cao hơn, DD không tăng và hiệu ứng lặp ở hai tuần ngoài mẫu. Loại nếu suy giảm ở cả hai tuần. Chưa đủ mẫu thì tiếp tục đo. Mọi thay đổi gate, chiến lược, lọc phiên/mã hay triển khai đều cần người phụ trách duyệt riêng.
5. Phase B dùng journal chia sẻ. Mã thoát 1 khi thiếu nguồn, 2 nếu dưới 100 mẫu và 0 nếu đạt số lượng. Dùng signalId, tầng và giờ vào, khóa dự phòng cho log cũ. Các tầng của cùng tín hiệu phải nằm cùng tập và chỉ tính một cơ hội độc lập. Loại dòng thiếu entryTs, R hoặc sai phạm vi. Nhãn R theo giá chưa trừ phí. Cấm dùng exit, close_utc, outcome hoặc nhãn làm đặc trưng. Nếu đủ dữ liệu, chia 60/20/20 theo giờ vào, purge ít nhất 15 phút và loại nhãn đóng sau biên tập. Chỉ đề xuất sau khi AUC >0,55 và profit factor >1,2. Xem [quy trình Phase B](../tools/ml/README.md).
