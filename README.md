# FoodRescue Campus API

## Giới thiệu dự án

FoodRescue Campus API giúp cửa hàng quanh khuôn viên trường bán các suất ăn còn lại với giá ưu đãi. Người bán công bố suất ăn và số lượng còn, còn người mua đặt trước để đến lấy trong khung giờ quy định.

Dự án là hệ thống REST API theo kiến trúc microservices, sử dụng Express, TypeScript, PostgreSQL và Docker Compose. Swagger UI cung cấp giao diện xem tài liệu và thử API.

## Cài đặt

1. Cài và mở Docker Desktop, chờ Docker Engine sẵn sàng.
2. Tải hoặc clone dự án, rồi mở PowerShell trong thư mục chứa `docker-compose.yml`.
3. Cấu hình demo local có sẵn. Nếu cần tùy chỉnh, sao chép `.env.example` thành `.env` trước khi khởi tạo dữ liệu.

Docker chạy cả ứng dụng Node.js và PostgreSQL trong container. Lần chạy đầu cần kết nối mạng để tải image và thư viện.

## Chạy dự án

### Khởi động bằng Docker Compose

Lệnh dưới đây build và khởi động toàn bộ hệ thống từ thư mục gốc dự án.

```powershell
docker compose up --build -d --wait
```

Các service tự chạy migration và chuẩn bị dữ liệu demo khi khởi động. Dùng `docker compose ps` để kiểm tra bảy container demo đã ở trạng thái `healthy`. Sau đó mở [Swagger UI](http://localhost:8080/docs/) hoặc kiểm tra [health của Gateway](http://localhost:8080/health).

- Khởi động lại bằng các image đã có với `docker compose up -d --wait`.
- Dùng lệnh khởi động có `--build` khi cần cập nhật image sau khi sửa mã nguồn.
- Dừng hệ thống và giữ dữ liệu bằng `docker compose stop`.

### Thử luồng đặt món trên Swagger

1. Chọn **Identity** và gọi `POST /auth/login` bằng tài khoản demo `merchant.a@example.net` với mật khẩu `DemoPass123!`. Tài khoản này có cả quyền `MERCHANT` và `BUYER`. Tài khoản `buyer.a@example.net` dùng cùng mật khẩu demo và chỉ có quyền `BUYER`.
2. Sao chép `data.accessToken`. Trong tài liệu **Catalog**, dùng **Authorize** để nhập chuỗi token. Gọi `POST /offers` để tạo ưu đãi, lấy `data.id` làm `offerId` và gọi `PUT /offers/{id}/publication` để công bố. Để đặt ngay, chọn giờ mở đặt ở quá khứ và giờ bắt đầu nhận ở tương lai. Giờ kết thúc nhận phải sau giờ bắt đầu nhận.
3. Chuyển sang **Order**, Authorize nếu cần, rồi gọi `POST /orders`. Nhập một giá trị mới vào ô `Idempotency-Key` và gửi body sau với ID ưu đãi vừa công bố.

   ```json
   {
     "offerId": "UUID-cua-uu-dai",
     "quantity": 1
   }
   ```

4. Sau khi nhận `201 CONFIRMED`, lấy `data.id` làm mã đơn để gọi `GET /orders/{id}`. Gửi lại cùng khóa và body với cùng tài khoản sẽ trả `200` và cùng mã đơn. Chủ đơn có thể hủy trước giờ nhận bằng `PUT /orders/{id}/cancellation` hoặc xác nhận nhận món trong khung giờ bằng `PUT /orders/{id}/pickup`.

### Chạy kiểm thử local

Các lệnh kiểm thử dùng Node.js 22 từ bản 22.16.0 trở lên. Chạy `npm.cmd ci` một lần trong PowerShell để cài thư viện kiểm thử. Chọn một trong các lệnh dưới đây khi hệ thống Docker đã sẵn sàng.

| Lệnh | Nội dung |
| --- | --- |
| `npm.cmd run test:smoke` | Kiểm tra nhanh Gateway, Swagger và các service nghiệp vụ. |
| `npm.cmd run test:e2e` | Kiểm tra toàn luồng qua Gateway, gồm đặt, hủy và nhận món. |
| `npm.cmd run test:postman` | Chạy bộ 27 request của Postman bằng Newman. |
| `npm.cmd run fault:down` | Tắt Catalog, kiểm tra đơn vào trạng thái chờ, rồi bật lại và kiểm tra phục hồi. |
| `npm.cmd run fault:delay` | Làm chậm phản hồi của Catalog sau khi cấp suất và kiểm tra tồn chỉ giảm một lần. |

Chạy từng kịch bản lỗi riêng khi hệ thống đang hoạt động bình thường. Kết quả thí nghiệm được lưu trong `tests/evidence/`. Để chạy Postman thủ công, nhập [collection](postman/FoodRescue-Campus.postman_collection.json) và [environment local](postman/FoodRescue-Campus.postman_environment.json).

## Mô tả hệ thống

| Thành phần | Vai trò | Tài liệu API |
| --- | --- | --- |
| Identity | Đăng ký, đăng nhập, cấp JWT và quản lý hồ sơ cá nhân. | [OpenAPI Identity](services/identity/openapi.yaml) |
| Catalog | Quản lý ưu đãi và số suất. Cấp hoặc hoàn suất theo yêu cầu từ Order. | [OpenAPI Catalog](services/catalog/openapi.yaml) |
| Order | Tạo, tra cứu, hủy và nhận đơn. Xử lý lại các đơn đang chờ khi Catalog sẵn sàng. | [OpenAPI Order](services/order/openapi.yaml) |
| Gateway | Nhận yêu cầu tại `http://localhost:8080`, xác thực và chuyển tiếp đến service tương ứng. | [Swagger UI local](http://localhost:8080/docs/) |

Identity, Catalog và Order mỗi service dùng một cơ sở dữ liệu PostgreSQL riêng. API nghiệp vụ công khai đi qua Gateway với tiền tố `/api/v1`. Order gọi Catalog qua HTTP nội bộ để giữ hoặc hoàn suất.

Khi Catalog tạm thời chưa trả kết quả cấp suất, Order trả `202 PENDING` để người mua tra cứu tiếp. Tiến trình được lưu trong PostgreSQL. Bộ xử lý nền tiếp tục đối soát sau khi Catalog hoạt động lại.
