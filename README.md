# FoodRescue Campus API — BTL_API

Project microservices độc lập theo đề Word ở thư mục cha. Không cần chạy hoặc cài đặt app/backend/website cũ.

**Trạng thái sau merge Hiếu/Dương:** Identity, Catalog, Order và Gateway đã được nối đầy đủ. Luồng chính gồm đăng ký/đăng nhập, đăng offer, đặt/xem đơn, hủy/hoàn tồn và nhận món. Order lưu tiến trình PENDING/CANCEL_PENDING trong PostgreSQL và có worker đối soát qua HTTP với Catalog. Kết quả kiểm thử phải đọc theo timestamp của lượt verify hiện tại; đây không phải xác nhận phần báo cáo/slide đã hoàn thành.

## Hướng dẫn chạy project và mở Swagger

**Link thử API: [Mở Swagger — http://localhost:8080/docs/](http://localhost:8080/docs/).** Link dùng được khi Docker và project đang chạy.

### Lần đầu chạy project

1. Mở **Docker Desktop**, chờ Linux Engine khởi động xong.
2. Mở PowerShell trong thư mục BTL_API và chạy (đổi đường dẫn nếu bạn lưu project ở vị trí khác):

```powershell
Set-Location -LiteralPath 'C:\Users\BTL_API'
docker compose up --build -d --wait
```

3. Khi lệnh hoàn tất, mở **[Swagger](http://localhost:8080/docs/)** để xem và thử API.

Lần đầu cần Internet để tải image/dependencies. Startup tự migration và tạo tài khoản demo; không cần cài Node/PostgreSQL trực tiếp trên máy để chạy Docker. `-d` để chạy nền, `--wait` chờ các container sẵn sàng.

### Những lần chạy tiếp theo

Nếu Docker và project vẫn đang chạy, chỉ cần mở **[Swagger](http://localhost:8080/docs/)**.

Sau khi tắt máy hoặc dừng project, mở Docker Desktop trước, rồi chạy trong thư mục BTL_API:

```powershell
Set-Location -LiteralPath 'C:\Users\BTL_API'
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

## Đăng ký, đăng nhập và Authorize trên Swagger

### Chọn tài khoản để test

**Không bắt buộc dùng đúng `buyer.a@example.net` và `DemoPass123!`.** Đây chỉ là một tài khoản demo đã được tạo sẵn. Bạn có thể dùng bất kỳ tài khoản demo nào ở bảng trên hoặc email/mật khẩu của tài khoản tự đăng ký.

- Dùng tài khoản demo: đăng nhập ngay, không cần đăng ký.
- Chưa có tài khoản riêng: đăng ký một lần, sau đó đăng nhập.
- Đã đăng ký thành công: những lần test sau chỉ cần đăng nhập bằng tài khoản đó để lấy token; không đăng ký lại.
- Token hiện tại còn hạn và đã Authorize: dùng tiếp để gọi nhiều API, không cần đăng nhập trước mỗi request.

### Đăng ký tài khoản riêng một lần

1. Mở [Swagger](http://localhost:8080/docs/), chọn tài liệu **Identity** ở danh sách phía trên.
2. Mở `POST /auth/register` (URL thực tế `/api/v1/auth/register`), bấm **Try it out**.
3. Nhập JSON dưới đây, thay email/mật khẩu bằng thông tin bạn muốn dùng, rồi bấm **Execute**:

```json
{
  "email": "ban@example.net",
  "password": "MatKhauTest123!",
  "displayName": "Tai khoan test",
  "accountType": "BUYER"
}
```

`BUYER` dùng để test người mua. Nếu muốn test cả API dành cho merchant, đăng ký với `accountType` là `MERCHANT`; tài khoản sẽ có cả BUYER và MERCHANT. Email không cần thuộc trường; mật khẩu tối thiểu 8 ký tự, tối đa 72 byte UTF-8.

Kết quả `201` là đăng ký thành công. API đăng ký chưa trả access token; tiếp tục đăng nhập ở bước dưới. Nếu trả `409 EMAIL_ALREADY_EXISTS`, email đã có tài khoản; dùng thông tin đăng nhập của tài khoản đó thay vì đăng ký lại.

### Đăng nhập để lấy Value cho Authorize

1. Trong tài liệu Identity, mở `POST /auth/login` (URL thực tế `/api/v1/auth/login`) → **Try it out**.
2. Nhập đúng email và mật khẩu của **tài khoản đã tồn tại**. Ví dụ dùng demo:

```json
{
  "email": "buyer.a@example.net",
  "password": "DemoPass123!"
}
```

Nếu đã tự đăng ký theo ví dụ ở trên, thay bằng:

```json
{
  "email": "ban@example.net",
  "password": "MatKhauTest123!"
}
```

Chỉ gửi hai trường `email` và `password` khi đăng nhập; không gửi thêm `displayName`, `accountType` hoặc `roles`. Thông tin tài khoản phải đúng với dữ liệu đã đăng ký, không phải nhập email/mật khẩu tùy ý cho mỗi lần test.

3. Bấm **Execute**, tìm `data.accessToken` trong **Response body** của kết quả `200`.
4. Chép toàn bộ chuỗi token, bấm nút **Authorize** phía trên và dán vào ô **Value** của `BearerAuth`.
5. **Chỉ dán token, không thêm chữ `Bearer`, không kèm dấu ngoặc kép hoặc toàn bộ JSON response.** Swagger tự tạo header `Authorization: Bearer <token>`.
6. Bấm **Authorize** → **Close**, sau đó thử `GET /users/me` để kiểm tra hồ sơ của tài khoản vừa đăng nhập.

Token có hạn **1 giờ** (`expiresIn: 3600`). Hết hạn thì gọi login lại, lấy token mới và thay trong Authorize; không đăng ký lại. Nếu Swagger mất trạng thái Authorize sau khi tải lại trang hoặc đổi tài liệu, dán lại token còn hạn hoặc đăng nhập để lấy token mới.

Khi chuyển sang tài liệu Catalog/Order, kiểm tra đã Authorize và dùng tài khoản đúng vai trò. Tài khoản buyer không gọi được API quản lý offer của merchant (`403`). Catalog và Order đã xử lý nghiệp vụ. Buyer chỉ xem/hủy/nhận đơn của mình; đơn của người khác trả 404.

Dừng, khởi động lại hoặc build lại container thông thường vẫn giữ tài khoản. Nếu chủ động xóa volume database, tài khoản tự đăng ký sẽ mất và cần đăng ký lại; tài khoản demo được seed lại theo cấu hình.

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

## API Catalog đã chạy và cách thử example

Chọn **Catalog — offers and inventory** trong Swagger. Dùng `merchant.a@example.net` hoặc tài khoản tự đăng ký loại MERCHANT để thử các API ghi.

| Method / path | Quyền | Kết quả chính |
| --- | --- | --- |
| GET `/api/v1/offers` | Public | 200, danh sách PUBLISHED có phân trang |
| GET `/api/v1/offers/{id}` | Public | 200 khi PUBLISHED; draft/không có là 404 |
| POST `/api/v1/offers` | MERCHANT | 201, tạo offer DRAFT thuộc tài khoản đăng nhập |
| PATCH `/api/v1/offers/{id}` | Merchant sở hữu | 200, sửa nháp; đã publish trả 409 |
| PUT `/api/v1/offers/{id}/publication` | Merchant sở hữu | 200, publish hoặc trả lại offer đã publish |

Mở POST `/offers` → **Try it out**: example có giá gốc 60.000, giá cứu hộ 30.000 VND và số lượng 5. Gateway tự cập nhật thời gian UTC khi tải spec: mở đặt trước hiện tại 1 phút, bắt đầu nhận sau 2 giờ, kết thúc nhận sau 3 giờ. Nếu giữ tab lâu, refresh Swagger để lấy example mới và Authorize lại nếu cần. Các request do bạn tự nhập vẫn dùng nguyên thời gian bạn gửi; Gateway không tự sửa dữ liệu request.

Execute POST sẽ trả DRAFT; lấy `data.id` để sửa hoặc gọi PUT `/offers/{id}/publication`. Khi đã publish, GET public xem được; PATCH sau publish trả `409 OFFER_IMMUTABLE`. Merchant khác thao tác offer đó nhận 404. Giá/thứ tự thời gian sai trả 422; input không hợp lệ trả 400.

Hai endpoint reservation là API nội bộ giữa Order và Catalog, dùng service token và hostname trong mạng Docker; không được mở qua Gateway để thử trực tiếp từ Chrome. Integration tests kiểm cấp tồn nguyên tử, retry cùng orderId và release đúng một lần.

## API Order đã chạy và cách thử trên Swagger

Chọn **Order — placement, cancellation and pickup**, Authorize bằng token BUYER. Merchant có thêm BUYER cũng đặt được. Trước tiên tạo/publish một offer có giờ mở đặt và còn tồn; copy data.id thực tế. Offer demo đã quá giờ sẽ trả OFFER_NOT_AVAILABLE, không reset database để sửa tình huống này.

| Method / path | Quyền / điều kiện | Kết quả chính |
| --- | --- | --- |
| POST /api/v1/orders | BUYER; offerId, quantity; bắt buộc Idempotency-Key | 201 CONFIRMED hoặc 202 PENDING khi chưa rõ kết quả Catalog |
| GET /api/v1/orders | BUYER | 200, phân trang đơn của mình |
| GET /api/v1/orders/{id} | Chủ đơn | 200 có status/snapshot/failure; người khác 404 |
| PUT /api/v1/orders/{id}/cancellation | Chủ đơn; CONFIRMED, trước pickupStartAt | 200 CANCELLED hoặc 202 CANCEL_PENDING |
| PUT /api/v1/orders/{id}/pickup | Chủ đơn; CONFIRMED, trong [pickupStartAt,pickupEndAt) | 200 PICKED_UP; nhận lại/sai trạng thái 409 |

1. Mở POST /orders → Try it out. Nhập Idempotency-Key mới, ví dụ demo-order-001, và JSON sau (thay offerId bằng ID vừa publish):

```json
{
  "offerId": "UUID-offer-thuc-te",
  "quantity": 1
}
```

2. Giá/tổng tiền do server tính từ Catalog. Copy data.id của đơn để gọi GET chi tiết/hủy/nhận; không nhầm với offerId.
3. Retry đúng key/body trả cùng orderId và không trừ tồn thêm. Cùng key nhưng đổi body trả 409 IDEMPOTENCY_KEY_REUSED. Muốn đặt đơn mới dùng key mới.
4. Nếu nhận 202, đọc Location hoặc GET /orders/{id}; giữ nguyên key khi retry. Không suy ra đặt/hủy thất bại chỉ vì Catalog tạm mất kết nối.
5. Hủy gửi body {} trước giờ nhận. Hủy lại đơn CANCELLED trả 200 và không hoàn tồn thêm. Khi đã bắt đầu khung nhận, hủy bị từ chối.
6. Đến nhận gửi body {} trong khung giờ của snapshot. Nếu muốn demo nhanh, lúc tạo offer đặt pickupStartAt sau hiện tại khoảng 1 phút, đặt đơn trước mốc đó, rồi chờ vào khung nhận. Không cần chỉnh clock hệ thống.

Worker mỗi 5 giây, mỗi nhánh tối đa 50 đơn. Mốc last_reconciled_at lưu trong Order DB để các lượt tiếp theo ưu tiên đơn chưa được thử hoặc đã chờ lâu; các đơn unknown cũ không chặn mãi đơn phía sau. Mốc này không đổi updatedAt nghiệp vụ và không xuất trong API.

## Kiểm thử E2E, Postman và thí nghiệm lỗi

Sau khi stack đã chạy, dùng các lệnh dưới đây từ BTL_API. Chạy tuần tự, tránh thao tác Swagger ghi dữ liệu đồng thời với fault test:

```powershell
npm run test:e2e
npm run test:postman
npm run fault:down
npm run fault:delay
```

- E2E chạy Gateway thật: email ngoài trường, merchant mua được, replay, owner, tranh suất cuối, hủy/hoàn tồn và chờ khung nhận để pickup.
- Postman/Newman chạy collection 27 business requests. npx tải Newman nếu máy chưa có; cần Internet lần đầu. Import hai JSON trong postman/ để chạy thủ công. Report đã lọc token/password lưu ở tests/evidence/postman/postman-report.json; lỗi xuất/lọc report làm lệnh thất bại. Raw report chỉ ở thư mục tạm và bị xóa trước khi công bố evidence.
- fault:down tạm dừng Catalog, kiểm PENDING/replay, bật lại để CONFIRMED; đơn qua cutoff chuyển FAILED mà không trừ tồn.
- fault:delay bật delay 3000 ms sau allocation commit, kiểm stock ngay khi Order PENDING, tắt fault rồi đối soát CONFIRMED và không trừ tồn hai lần.
- Hai fault script dùng tài khoản/offer mới, giữ volume và khôi phục Catalog trong finally. Lỗi khôi phục hoặc chưa healthy làm bài thử thất bại. Recovery đo từ trước lệnh restore/recreate đến lúc quan sát trạng thái cuối; attempts lấy từ log Order theo requestId/orderId, không dùng số cố định. Xem records và summary của lượt mới trong tests/evidence/<runId>/; passed phải true và cleanup phải đạt.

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
- Common HTTP client giữ timeout tới khi đọc xong body, không chỉ chờ headers; internal allocation/release dùng policy 800 ms/attempt, tối đa 2 attempts, chờ 200 ms theo PLAN.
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
- `test:smoke` cần hệ thống đã chạy ở `localhost:8080`, kiểm HTTP thật qua Gateway, tạo buyer/merchant email UUID và một offer `[Smoke]`. Script dùng example Swagger để tạo nháp → sửa → publish → đặt → replay → kiểm owner → hủy → xác nhận tồn không hoàn hai lần. `BASE_URL` có thể override. Các tài khoản/offer này là dữ liệu thử mới, không reset dữ liệu đã có.
- Evidence smoke ở `tests/evidence/hung-g1/`, đã gitignore. Không lưu JWT/password.
- Sau `test:smoke`, có thể `docker compose restart identity-service` rồi `node scripts/smoke.mjs --verify-persistence` để kiểm dữ liệu/password/hồ sơ còn sau restart. Chờ service healthy trước khi gọi.
- OpenAPI validation kiểm đúng 3.0.3 và số operation public 4/5/5. Integration đối chiếu User/Offer/AllocationSnapshot thật với schema OpenAPI.

Kiểm tra toàn project: `npm run verify:hung` (giữ tên lệnh cũ). Lệnh cài lại từ lockfile, typecheck/lint/build/unit/OpenAPI, rebuild Docker, integration, smoke Identity/Catalog/Order, E2E, Postman, hai bài thử lỗi và restart Identity kiểm persistence. Log và verification.json ở tests/evidence/hung-g1/ có timestamp/scope của lượt chạy. Sau thành công hoặc lỗi kiểm thử, lệnh khôi phục cấu hình Compose thường và dừng ba DB test; bảy container demo cùng dữ liệu được giữ. Cần Docker Engine hoạt động xuyên suốt.

Workspace scripts có thể chạy riêng, ví dụ `npm run test:unit --workspace @frc/identity`. Test integration riêng cần khai báo các biến TEST_DATABASE_URL tương ứng; cách mặc định an toàn là root `npm run test:integration` qua profile test.

Dev server native: build common trước, export DATABASE_URL/JWT_SECRET/PORT và các URL service theo nhu cầu rồi chạy `npm run dev --workspace @frc/identity` (hoặc workspace khác). Không cần expose DB Compose ra host; nếu muốn dev native phải cấp PostgreSQL riêng hoặc cấu hình override cổng local rõ ràng. Luồng hỗ trợ chính của G1 là Docker.

Clock có thể inject ở tests bằng object theo interface, ví dụ `const clock: Clock = { now: () => new Date('2026-11-23T10:00:00.000Z') }`; runtime dùng `systemClock`. Không cần thay clock hệ thống hoặc thêm API chỉnh thời gian.

## Migrations, seed và ranh giới dữ liệu

- `services/<name>/migrations/*.sql`, theo tên tăng dần; runner dùng một client/transaction, advisory lock và checksum. Không sửa file migration đã áp dụng; thêm file mới.
- Identity có bảng users; Catalog đã có offers/reservations và seed offer demo. Order có bảng orders cùng unique buyer/idempotency-key và migration lịch đối soát last_reconciled_at.
- Mỗi server chỉ đọc DATABASE_URL của chính mình. Không dùng schema.prisma hoặc migration của project cũ.
- Identity và Catalog seed dùng UUID từ fixtures/demo-accounts.json; Catalog chỉ tham chiếu merchantId, không query DB Identity. Seed không ghi đè giá/tồn/giờ của offer đã có; tạo offer mới với giờ phù hợp nếu dữ liệu demo cũ đã qua khung giờ.

Nếu cần **xóa toàn bộ dữ liệu demo BTL_API**, tự chạy `docker compose down --volumes` từ thư mục này rồi `docker compose up --build`. Lệnh này xóa cả ba volume của project `frc-btl-api`; không phải bước kiểm thử hoặc khởi động thông thường.

## Phạm vi sở hữu và kết quả bàn giao

Đọc AGENTS.md → PLAN.md → đúng plan trong Phân chia/ trước khi sửa. Hưng giữ common/Gateway/cấu hình chung, Lâm giữ Catalog, Hiếu giữ Order placement/queries/client/dispatcher, Dương giữ lifecycle và các bài thử toàn luồng.

Các phần đã được merge; không dùng checkbox kế hoạch hoặc tài liệu mốc G1 làm bằng chứng kiểm thử hiện tại. docs/HUNG-HANDOFF.md mô tả lịch sử G1; docs/DUONG-HANDOFF.md có lưu ý về số liệu fault cũ. Luôn xem timestamp/scope/exit code trong tests/evidence/hung-g1/verification.json và evidence của lượt chạy mới.

## Kết quả kiểm tra sau sửa ngày 18/12/2026

Node 22.24.0, Windows và Docker PostgreSQL: 125 unit test, 30 integration test, 39 smoke check, E2E và Postman 27 request/50 assertion đạt. Hai bài thử lỗi chạy lại sau review đều đạt và khôi phục service healthy. Các regression mới kiểm worker xử lý đơn thứ 51 qua repository mới, lỗi xuất evidence và cleanup khi Compose khởi động dở dang.

Kết quả tổng hợp có timestamp và đường dẫn log: [tests/evidence/post-merge-fixes/verification.json](tests/evidence/post-merge-fixes/verification.json). Evidence được gitignore và được tạo trên máy chạy kiểm thử; repo giữ mã test để chạy lại bằng npm run verify:hung.
