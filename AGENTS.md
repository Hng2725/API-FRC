# BTL_API — quy tắc cho coding agent

## 1. Đọc trước và giới hạn thay đổi

1. Đọc `PLAN.md`, sau đó đọc đúng file của người được giao việc trong `Phân chia/`.
2. Nguồn yêu cầu của bài này là `../bai-tap-lon-yeu-cau-gui-sinh-vien_1 (1).docx`. Chỉ đọc file nguồn, không sửa.
3. Đây là project **microservices API độc lập**, không phải bài website. Những chỉ dẫn về website, PDF, modular monolith, dữ liệu cũ và phân công trong `../reports/plans/` không áp dụng cho BTL_API theo yêu cầu trực tiếp mới của người dùng.
4. Chỉ tạo/sửa file bên trong BTL_API. Không sửa `../AGENTS.md`, `BackEndFRC`, `FRC_App`, `FRC_Website`, `reports` hoặc các project khác.
5. Không import mã, tái sử dụng database, network, volume hoặc dependency dạng đường dẫn trỏ tới project cũ. Có thể đọc chúng để hiểu ý tưởng; không coi tính năng của chúng là yêu cầu phải làm.
6. Các file kế hoạch mô tả việc **chưa triển khai**. Không suy diễn rằng một API đã tồn tại chỉ vì được nhắc trong plan.
7. Không thực hiện phần báo cáo học phần, slide hoặc video. README vận hành và bằng chứng kiểm thử lỗi vẫn bắt buộc.

## 2. Phạm vi đã chốt

- Express + TypeScript strict, PostgreSQL, HTTP REST, OpenAPI **3.0.3**.
- Ba service nghiệp vụ: Identity, Catalog, Order. Gateway là thành phần hạ tầng, không tính là service nghiệp vụ.
- Chính xác tám quy tắc BR01–BR08 trong PLAN.md. Không tự thêm duyệt cửa hàng, xác minh email/sinh viên, thanh toán, giỏ, subscription, review, hàng đợi hoặc service thứ tư.
- Mỗi tài khoản có BUYER; đăng ký merchant có thêm MERCHANT. Không có ADMIN trong phạm vi này.
- Hưng làm nền trước. Lâm làm Catalog. Hiếu làm đặt/xem đơn. Dương làm hủy/nhận đơn và kiểm thử lỗi. Hưng giữ Gateway và tích hợp cấu hình chung.

## 3. Cấu trúc và quyền sở hữu

- Hưng: cấu hình gốc, `gateway/`, `packages/common/`, `services/identity/`, fixtures tài khoản và hợp đồng G1.
- Lâm: `services/catalog/` sau khi nhận G1.
- Hiếu: nền Order, contracts, migrations, seed, app composition, placement, queries và worker dispatcher trong `services/order/` sau G1.
- Dương: `services/order/src/modules/lifecycle/`, tests tương ứng, integration/fault tests và Postman.
- Hiếu và Dương cùng một service nhưng **không cùng sở hữu một file**. Quyền sở hữu chi tiết ở hai plan cá nhân.
- Người khác đề xuất thay đổi file gốc/common/Gateway cho Hưng; đề xuất đổi schema/contracts/composition Order cho Hiếu. Chủ sở hữu thực hiện và xác minh thay đổi.
- Chỉ một người cập nhật PLAN.md/hợp đồng tại một thời điểm; xác định thay đổi trước khi sửa consumer.
- Sau G1, Hưng không tự sửa mã nghiệp vụ Catalog/Order khi người sở hữu đang triển khai.

## 4. Quy tắc mã và dữ liệu

- `type: module`, TypeScript NodeNext, `strict: true`; không chuyển sang CommonJS hoặc dùng `any` để né lỗi kiểu.
- Service có controller/router → service nghiệp vụ → repository. DTO/validation tách riêng. SQL chỉ ở repository/migration.
- Mỗi service có source, database, user DB, migration, seed, Dockerfile và OpenAPI riêng.
- Không JOIN, khóa ngoại, truy vấn database hoặc transaction xuyên service. Tham chiếu qua UUID và snapshot; giao tiếp HTTP nội bộ.
- Common chỉ chứa hạ tầng kỹ thuật. Không đặt Order model, Offer model, luật đặt/hủy/nhận hoặc truy cập database trong common.
- Gateway chỉ định tuyến và áp chính sách xác thực/timeout. Không tính giá, kiểm tồn, kiểm hạn hủy hay chuyển trạng thái đơn.
- Kiểm role và owner tại service xử lý; không chỉ dựa vào Gateway. Không tin `buyerId`, `merchantId`, roles hoặc giá do client tự khai.
- Validate body/query/path; trả status/envelope theo PLAN.md. Dùng `unknown` cho dữ liệu chưa kiểm tra và lỗi bắt được.
- Không hard-code địa chỉ service. UUID, thời gian UTC ISO 8601, tiền nguyên VND. Kiểm tra giới hạn số nguyên an toàn trước khi ghi/tính tổng.
- JWT và service token thật lấy từ environment; chỉ giá trị demo được ghi rõ là demo mới có trong cấu hình mẫu. Không commit secret thật hoặc log mật khẩu/token.

## 5. Độ tin cậy không được giản lược

- Mọi HTTP call có timeout và chính sách retry hữu hạn. Không retry lỗi nghiệp vụ; không tự retry public write tại Gateway.
- Cấp tồn phải nguyên tử với việc ghi reservation. Unique `orderId` phải bảo vệ cả hai request giống nhau chạy đồng thời.
- Order phải lưu PENDING trước HTTP call. Unique `(buyerId, idempotencyKey)` và fingerprint bảo vệ request trùng.
- Chưa biết kết quả thì giữ PENDING/CANCEL_PENDING. Không coi mọi 4xx nội bộ là lỗi nghiệp vụ cuối cùng: sai internal token/response sai schema là lỗi hạ tầng hoặc cấu hình.
- Retry reservation thành công phải trả snapshot cũ, kể cả đã qua giờ đóng đặt. Không chạy lại điều kiện thời gian trên một allocation đã thành công.
- Hoàn tồn đúng một lần. Không thêm TTL tự động giải phóng allocation khi chưa có thiết kế đồng bộ với Order.
- Không giữ transaction DB trong khi chờ HTTP. Dùng cập nhật trạng thái có điều kiện; worker không được ghi đè trạng thái đã chuyển.
- Worker nằm trong Order, đọc tiến trình từ DB, khôi phục sau restart. Không thay bằng trạng thái chỉ giữ trong RAM.
- API internal không được Gateway route công khai. Mọi internal call phải có service token.

## 6. Kiểm thử, bàn giao và Git

- Mỗi người kiểm thử API, luật và lỗi thuộc phần mình; Dương không viết thay toàn bộ tests của nhóm.
- Unit tests dùng dependency giả; integration cần PostgreSQL thật; E2E qua Gateway cần hệ thống Docker thật. Ghi rõ cấp kiểm thử, không đánh đồng.
- Đối chiếu runtime response với OpenAPI. `/health` không được tính vào bốn endpoint nghiệp vụ tối thiểu.
- Không áp dụng số lượng test FE, coverage FE hoặc Lighthouse từ bài website cũ.
- Hưng tạo Git root trong BTL_API khi bắt đầu code, không tạo Git root ở thư mục cha, không xóa metadata của app cũ. Commit theo tính năng và đúng tác giả, không giả danh thành viên khác.
- Không sửa plan thành “đã hoàn thành” nếu chưa có bằng chứng. Lưu lệnh, thời điểm, kết quả và hạn chế còn lại.
- Không xóa volume hoặc reset dữ liệu như một bước chạy/test ngầm. Lệnh reset demo phải được đặt tên rõ và chỉ tác động tài nguyên BTL_API.
- Không kết luận bài đã đủ sản phẩm nộp: phạm vi giao việc này chỉ gồm code API, tài liệu kỹ thuật và kiểm thử, không bao gồm báo cáo/slide.
