# BRIEF Wave F — Xoay kho Neural lên Google Drive (GPT code)

Repo hayhahen-ui/mt5-mrbit-2026, base main ba60ce9 (sau PR #27). Đọc AGENTS.md
trên main trước. Trả duy nhất 1 unified diff .patch áp sạch lên base, context
≥1 dòng mỗi đầu hunk, count header tính cả context. KHÔNG push, KHÔNG merge.
Repo 2 cây trùng src/ + web/src/ — sửa y hệt cả hai (api/ + web/api/ nếu chạm).
158 test hiện có phải xanh nguyên; thêm test mới.

## Bối cảnh

Neural IDB `nexuspilot-v1` store `neural` keyPath `id`, append-only, nóng 200
localStorage, trần 200.000/cảnh báo 160.000. Live: 174.798 bản ~697 MB,
+1.764/ngày. User chốt archive lạnh lên Google Drive (5 TB). Kaizen NGOÀI
phạm vi (module viết generic theo tên store, chỉ nối neural).
Loss-safe: chỉ xóa local phần đã xác minh backup; chưa xác minh thì dừng +
báo, không tự xóa. Token Drive chỉ trong bộ nhớ phiên, KHÔNG localStorage.

## Spec đã qua soi ML AI (5 điểm chặn đã sửa — làm đúng các điểm này)

1. **MD5 trong JS**: module MD5 thuần ~40 dòng, không dependency, test bằng
   vector RFC 1321. Xác minh = size + MD5 local khớp `md5Checksum` Drive trả.
   (User chốt 17:08 11/12.)
2. **Index thời gian**: DB_VERSION 1→2, index `snapshot.asOf` trên store
   neural; openDb thêm `onblocked` + `onversionchange` (tab cũ đóng DB,
   banner "đóng tab cũ để nâng cấp kho" khi blocked). Store mới
   `neuralArchive` (pending archives: id đợt, danh sách id, khoảng asOf,
   trạng thái pending/uploading/archived/deleted, fileId, size, md5).
3. **idbDeleteKeys** theo lô 1–2k key/transaction; sau xoay invalidate
   coldCount cache trong repository để neuralCapacity()/StorageMeter hết
   báo đầy. Web Locks `navigator.locks` ifAvailable chống 2 tab cùng xoay.
   Snapshot clearGeneration: user clear giữa chừng thì dừng vòng xóa.
   Thứ tự crash-safe idempotent: pending → upload → verify → archived →
   delete lô → deleted; crash giữa xóa chạy lại cùng danh sách id.
4. **Manifest**: tóm tắt đợt ở localStorage `nexuspilot-neural-archive-v1`
   (KHÔNG chứa danh sách id); sổ cái thật = listing folder Drive (tên file
   chứa khoảng); manifest Drive theo máy `manifest-<deviceId>.json`,
   union-merge khi đọc.
5. **Token ~1 giờ, không refresh**: tách freeze (local, không token) /
   upload (cần click kết nối). Không freeze khi chưa có token. GIS
   initTokenClient, scope drive.file, Client ID user dán ở HELP (localStorage
   như key TwelveData) + folder ID lưu kèm; cảnh báo cứng trong HELP: xóa/
   tạo lại OAuth client thì folder archive cũ thành vô hình. Revoke khi ngắt
   kết nối. Trạng thái dừng riêng cho 403 storageQuotaExceeded.
6. **Đóng gói**: lạnh ≥150.000 hoặc bấm tay CTX/HELP → 50.000 bản cũ nhất
   theo index asOf; Worker ghi từng bản vào CompressionStream gzip
   (KHÔNG JSON.stringify cả đợt); fallback jsonl thô, cờ nén trong tên file
   + manifest, có test fallback. Tên file
   `neural-YYYYMMDD-<fromAsOf>-<toAsOf>.jsonl[.gz]` trong folder
   `NexusPilot-Neural/`.
7. **Upload resumable**: init bằng XMLHttpRequest (header Location không đọc
   được qua fetch CORS); chunk không-cuối là bội số 256 KiB; session 404 →
   init lại, 5xx backoff, 401 re-auth rồi resume.
8. **Heartbeat** CTX/StorageMeter: nóng/lạnh/đã archive (đợt, tổng bản, lần
   đẩy cuối)/trạng thái Drive. Banner gần trần chỉ khi chưa kết nối hoặc
   archive lỗi.
9. **Khôi phục**: HELP tải manifest + 1 đợt từ Drive về IDB, dedup theo id;
   không tự tải toàn bộ. Luật ghi AGENTS.md: phân tích/train trên kho lạnh
   phải qua loader nhận biết archive, không idbGetAll('neural') trực tiếp.
10. **Test**: module thuần (chọn đợt, MD5, manifest merge, trạng thái đợt,
    fallback nén) mock fetch/Drive; test xóa theo lô + invalidate count;
    158 test cũ xanh nguyên. Báo số test thật đã chạy.

## Ngoài phạm vi

Engine/tín hiệu, journal masterdata GitHub, Kaizen archive, lưu token lâu dài,
merge nhánh data vào main.
