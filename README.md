# FoodRescue Campus API — BTL_API

Project microservices độc lập theo đề Word ở thư mục cha. Không cần chạy hoặc cài đặt app/backend/website cũ.

**Hiện đã triển khai phần Hưng (G1):** nền TypeScript, Identity, Gateway/JWT, ba database riêng, Docker và bộ kiểm thử. Catalog và Order mới là skeleton có health thật, route guard và hợp đồng; nghiệp vụ của Lâm/Hiếu/Dương trả `501 NOT_IMPLEMENTED`.

## Hướng dẫn chạy project và mở Swagger

**Link thử API: [Mở Swagger — http://localhost:8080/docs/](http://localhost:8080/docs/).** Link dùng được khi Docker và project đang chạy.

### Lần đầu chạy project

1. Mở **Docker Desktop**, chờ Linux Engine khởi động xong.
2. Mở PowerShell và chạy:

```powershell
Set-Location -LiteralPath 'C:\Users\AppProject\FoodRescueCampus-app\BTL_API'
docker compose up --build -d --wait
```

3. Khi lệnh hoàn tất, mở **[Swagger](http://localhost:8080/docs/)** để xem và thử API.

Lần đầu cần Internet để tải image/dependencies. Startup tự migration và tạo tài khoản demo; không cần cài Node/PostgreSQL trực tiếp trên máy để chạy Docker. `-d` để chạy nền, `--wait` chờ các container sẵn sàng.

### Những lần chạy tiếp theo

Nếu Docker và project vẫn đang chạy, chỉ cần mở **[Swagger](http://localhost:8080/docs/)**.

Sau khi tắt máy hoặc dừng project, mở Docker Desktop trước, rồi chạy trong thư mục BTL_API:

```powershell
Set-Location -LiteralPath 'C:\Users\AppProject\FoodRescueCampus-app\BTL_API'
docker compose up -d --wait
```

Sau đó mở lại link Swagger. Mở link không tự khởi động các container.

### Khi có thay đổi code

Trong thư mục BTL_API, build và cập nhật container bằng:

```powershell
docker compose up --build -d --wait
```

Lâm, Hiếu và Dương bổ sung code vào các service đã có; theo kế hoạch vẫn có **7 container chạy thường xuyên**: 3 service, 3 database và 1 Gateway. Ba database test chỉ dùng khi kiểm thử, không cần bật để mở Swagger.

### Dừng project và kiểm tra trạng thái

```powershell
docker compose stop
```

Lệnh trên dừng project và giữ dữ liệu. Xem trạng thái bằng `docker compose ps`; xem log bằng `docker compose logs --tail 100 identity-service gateway`.

`docker compose down` xóa containers/network của project nhưng giữ ba volume dữ liệu; lần sau chạy lại bằng `docker compose up -d --wait`. Không cần reset dữ liệu để chạy hoặc kiểm thử.

### Các đường dẫn truy cập

- Gateway: <http://localhost:8080>
- Health Gateway: <http://localhost:8080/health>
- Swagger UI: [http://localhost:8080/docs/](http://localhost:8080/docs/)
- Ba specs: `/openapi/identity.yaml`, `/openapi/catalog.yaml`, `/openapi/order.yaml`.
- Chỉ Gateway mở `127.0.0.1:8080`. Services/DB không publish cổng.

## Tài khoản demo local

Mật khẩu mặc định cho cả bốn tài khoản: **`DemoPass123!`**. Đây là thông tin demo công khai, không dùng cho tài khoản thật.

| Email | Quyền | UUID cố định |
| --- | --- | --- |
| buyer.a@example.net | BUYER | 11111111-1111-4111-8111-111111111111 |
| buyer.b@example.net | BUYER | 22222222-2222-4222-8222-222222222222 |
| merchant.a@example.net | BUYER, MERCHANT | 33333333-3333-4333-8333-333333333333 |
| merchant.b@example.net | BUYER, MERCHANT | 44444444-4444-4444-8444-444444444444 |

Seed chỉ thêm tài khoản chưa có. Khởi động lại không đổi mật khẩu/hồ sơ đã tồn tại. `DEMO_PASSWORD` chỉ đặt mật khẩu khi seed mới; đổi environment không reset password tài khoản cũ.

Compose có defaults local để chạy một lệnh. Có thể copy `.env.example` thành `.env` và override trước lần khởi tạo đầu. Không commit `.env`, token hoặc secret thật. Password database chứa ký tự đặc biệt cần URL-encode tương ứng DATABASE_URL hoặc cấu hình riêng trước khi triển khai ngoài local.

## API Identity đã chạy

| Method / path | Quyền | Kết quả |
| --- | --- | --- |
| POST `/api/v1/auth/register` | Public | 201; email trim/lowercase và unique tại PostgreSQL; trùng 409 |
| POST `/api/v1/auth/login` | Public | 200; JWT 3600 giây; sai credentials 401 |
| GET `/api/v1/users/me` | JWT | Hồ sơ của sub |
| PATCH `/api/v1/users/me` | JWT | Chỉ cập nhật displayName; field ngoài hợp đồng 400 |

Đăng ký dùng `{email,password,displayName,accountType}`; accountType BUYER hoặc MERCHANT. MERCHANT nhận cả BUYER. Password ít nhất 8 ký tự và tối đa 72 byte UTF-8 do giới hạn bcrypt; không lưu/trả/log password/hash.

Ví dụ PowerShell (lưu token vào biến, không ghi vào Git):

```powershell
$loginBody = @{ email = 'buyer.a@example.net'; password = 'DemoPass123!' } | ConvertTo-Json
$login = Invoke-RestMethod -Method Post -Uri 'http://localhost:8080/api/v1/auth/login' -ContentType 'application/json' -Body $loginBody
$headers = @{ Authorization = "Bearer $($login.data.accessToken)" }
Invoke-RestMethod -Uri 'http://localhost:8080/api/v1/users/me' -Headers $headers
$patchBody = @{ displayName = 'Buyer A updated' } | ConvertTo-Json
Invoke-RestMethod -Method Patch -Uri 'http://localhost:8080/api/v1/users/me' -Headers $headers -ContentType 'application/json' -Body $patchBody
```

Không giới hạn email trường. Không có email/sinh viên verification, admin, refresh/logout hoặc account suspension trong phạm vi đã chốt.

## Envelope và chính sách Gateway

```json
{ "data": {}, "meta": { "requestId": "UUID" } }
```

```json
{ "error": { "code": "EMAIL_ALREADY_EXISTS", "message": "Email is already registered." }, "meta": { "requestId": "UUID" } }
```

Gateway truyền nguyên prefix `/api/v1`, request ID, Bearer và Idempotency-Key. Gateway và service cùng kiểm JWT. Header giả danh actor/roles/service token từ public client không được forward. Internal routes không nằm trong allowlist.

- Public write: timeout 6 giây, không tự retry.
- GET: tối đa hai attempts, mỗi attempt 2 giây, cách nhau 200 ms, tổng không quá 6 giây.
- Kết nối upstream hỏng: 503; timeout: 504; lỗi nghiệp vụ hợp lệ được giữ nguyên.
- Common HTTP client giữ timeout tới khi đọc xong body, không chỉ chờ headers; internal allocation/release sẽ dùng policy riêng theo PLAN.
- Log JSON không ghi query string, body, Authorization, mật khẩu hoặc service token.
- Gateway từ chối absolute-form/dot-path làm thay đổi route, giữ upstream origin từ cấu hình và kiểm envelope/requestId trước khi chuyển response về client.
- Khi startup lỗi, log có phase và mã/lý do an toàn; không ghi raw connection string hoặc thông điệp tùy ý có thể chứa password.

## Cài Node để phát triển và kiểm thử

Dùng Node 22.16.0 trở lên trong nhánh 22.x và npm. Dependencies cố định bằng package-lock; toàn project ESM/NodeNext.

```powershell
npm ci
npm run typecheck
npm run lint
npm run build
npm run test:unit
npm run openapi:check
npm run test:integration
npm run test:smoke
```

- `typecheck` kiểm cả production và tests bằng strict TypeScript.
- `test:unit` không cần DB thật; fake UserRepository chỉ ở tests, không được production server dùng.
- `test:integration` tự build test-runner và ba PostgreSQL test qua Compose profile `test`; các DB dùng tên `_test`, không sửa DB demo. DB test dùng tmpfs và có thể còn chạy sau tests; dừng bằng `docker compose --profile test stop identity-test-db catalog-test-db order-test-db`.
- `test:smoke` cần hệ thống đã chạy ở `localhost:8080`, kiểm HTTP thật qua Gateway, tạo một buyer thử với email UUID. `BASE_URL` có thể override.
- Evidence smoke ở `tests/evidence/hung-g1/`, đã gitignore. Không lưu JWT/password.
- Sau `test:smoke`, có thể `docker compose restart identity-service` rồi `node scripts/smoke.mjs --verify-persistence` để kiểm dữ liệu/password/hồ sơ còn sau restart. Chờ service healthy trước khi gọi.
- OpenAPI validation kiểm đúng 3.0.3 và số operation public 4/5/5. Integration còn đối chiếu User response thật với schema OpenAPI.

Kiểm tra trọn gói phần Hưng: `npm run verify:hung`. Lệnh này cài lại từ lockfile, chạy checks/build/tests, build và khởi động Docker, smoke qua Gateway rồi restart Identity để kiểm persistence. Log và summary JSON ở `tests/evidence/hung-g1/`; cuối lượt kiểm tra chỉ dừng ba DB test, giữ bảy containers demo đang chạy. Lệnh không thay thế nghiệm thu nghiệp vụ của các owner tiếp theo.

Workspace scripts có thể chạy riêng, ví dụ `npm run test:unit --workspace @frc/identity`. Test integration riêng cần khai báo các biến TEST_DATABASE_URL tương ứng; cách mặc định an toàn là root `npm run test:integration` qua profile test.

Dev server native: build common trước, export DATABASE_URL/JWT_SECRET/PORT và các URL service theo nhu cầu rồi chạy `npm run dev --workspace @frc/identity` (hoặc workspace khác). Không cần expose DB Compose ra host; nếu muốn dev native phải cấp PostgreSQL riêng hoặc cấu hình override cổng local rõ ràng. Luồng hỗ trợ chính của G1 là Docker.

Clock có thể inject ở tests bằng object theo interface, ví dụ `const clock: Clock = { now: () => new Date('2026-11-23T10:00:00.000Z') }`; runtime dùng `systemClock`. Không cần thay clock hệ thống hoặc thêm API chỉnh thời gian.

## Migrations, seed và ranh giới dữ liệu

- `services/<name>/migrations/*.sql`, theo tên tăng dần; runner dùng một client/transaction, advisory lock và checksum. Không sửa file migration đã áp dụng; thêm file mới.
- Identity đã có migration users. Catalog/Order chưa có bảng nghiệp vụ; owner tương ứng bổ sung theo plan.
- Mỗi server chỉ đọc DATABASE_URL của chính mình. Không dùng schema.prisma hoặc migration của project cũ.
- Identity seed lấy UUID từ fixtures/demo-accounts.json. Catalog sau này chỉ dùng UUID tham chiếu, không query DB Identity.

Nếu cần **xóa toàn bộ dữ liệu demo BTL_API**, tự chạy `docker compose down --volumes` từ thư mục này rồi `docker compose up --build`. Lệnh này xóa cả ba volume của project `frc-btl-api`; không phải bước kiểm thử hoặc khởi động thông thường.

## Bàn giao cho Lâm, Hiếu và Dương

Đọc AGENTS.md → PLAN.md → đúng plan trong `Phân chia/` trước khi sửa.

- Lâm nhận `services/catalog/`: thay 501 bằng offer/allocation/release thật, migration/seed/tests tương ứng.
- Hiếu nhận Order foundation/placement/queries/worker/client/schema/OpenAPI chính. Contracts đã có tại `services/order/src/contracts.ts`.
- Dương tạo `services/order/src/modules/lifecycle/` và tests/lifecycle; cung cấp createLifecycleRouter/reconcileCancellations đúng contracts để Hiếu nối vào app/dispatcher.
- Hưng giữ common/Gateway/root configs. Không đổi contracts/response/error âm thầm khi tích hợp.
- `compose.fault-delay.yml` mới là hook cho G4; G1 **chưa** có allocation/post-commit delay/worker. Không coi file này là thí nghiệm lỗi đã hoàn tất.
- Postman >=20 requests, hai fault experiments, E2E đặt/hủy/nhận và nghiệm thu tám BR chờ các phần tiếp theo. Không tạo script giả pass cho việc chưa triển khai.

Theo dõi kết quả phần Hưng tại `docs/HUNG-HANDOFF.md`; không suy ra toàn bộ bài đã hoàn thành từ việc G1 chạy được.
