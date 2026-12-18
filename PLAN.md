# FoodRescue Campus API — kế hoạch chung

**Trạng thái:** kế hoạch triển khai, chưa phải danh sách chức năng đã hoàn thành.

**Goal:** xây dựng API microservices độc lập cho luồng đăng suất ăn cứu hộ → đặt trước → hủy hoặc đến nhận.

**Architecture:** Identity, Catalog và Order có dữ liệu riêng, đi qua một Gateway. Order gọi Catalog bằng HTTP idempotent để cấp/hoàn tồn; giữ tiến trình chờ khi chưa biết kết quả.

**Tech stack:** Express 5, TypeScript strict/ESM, PostgreSQL 16, `pg`, Zod, `jose`, `bcryptjs`, Vitest, Supertest, Docker Compose. Dùng Node 22.16.0 tương thích môi trường đã khảo sát; Hưng khóa patch versions và lockfile sau khi kiểm tra thực tế.

**Spec:** `../bai-tap-lon-yeu-cau-gui-sinh-vien_1 (1).docx`; các quyết định phạm vi được người dùng chốt trong cuộc trao đổi và ghi dưới đây.

## 1. Yêu cầu và phạm vi

Đề Word yêu cầu microservices, khác bài website trước. Đề tài dùng ý tưởng FoodRescue Campus; không kết nối app/backend hiện tại.

| Yêu cầu đề Word | Cách đáp ứng | Người chịu trách nhiệm chính |
| --- | --- | --- |
| Ít nhất 5 luật | Tám luật BR01–BR08 bên dưới | Cả nhóm |
| Nhóm 4 người có ít nhất 3 service nghiệp vụ | Identity, Catalog, Order; Gateway không tính | Hưng dựng nền; ba owner triển khai |
| Mỗi service ít nhất 4 endpoint, có endpoint từ chối nghiệp vụ | Identity 4, Catalog 5, Order 5; đều có lỗi 4xx có ý nghĩa | Owner từng phần |
| Mỗi service có mã và dữ liệu riêng | Ba app và ba PostgreSQL riêng; database credentials/volume riêng | Hưng + owner |
| REST và mỗi service có OpenAPI | Ba `openapi.yaml`, version 3.0.3, schema và lỗi được kiểm tra | Owner từng service; Hưng tích hợp |
| Gateway chỉ route/chính sách | Một cổng vào, JWT, timeout; không có nghiệp vụ | Hưng |
| Giao tiếp tin cậy, URL từ environment, health | HTTP client có timeout/retry; `/health` ở mỗi app | Hưng; Hiếu/Dương sử dụng |
| Luồng qua ít nhất 2 service, xử lý lỗi giữa chừng | Đặt/hủy đơn Order–Catalog; trạng thái chờ bền vững và đối soát | Hiếu/Dương + Lâm |
| Dockerfile từng app, Compose một lệnh | 4 Dockerfile ứng dụng, 3 DB containers; tự migrate/seed | Hưng |
| Postman ít nhất 10 request | Ít nhất 20 request nghiệp vụ, có assertions thành công/lỗi | Dương; mỗi owner cung cấp cases |
| Ít nhất 2 thí nghiệm lỗi, có số liệu trước/sau | Catalog down; Catalog commit xong nhưng response chậm | Dương + owner hỗ trợ |
| Git | Git root riêng trong BTL_API, commits theo tính năng/người | Cả nhóm |

Ngoài phạm vi: frontend/web/mobile, checkout nhiều offer, giỏ, thanh toán online, quản lý chi nhánh, admin, xác minh sinh viên/email, Google login, refresh token, reset password, subscription, review, notification, RabbitMQ, circuit breaker, báo cáo học phần, slide và video.

JWT tại Gateway được làm vì cần cho phân quyền và cũng phù hợp mục điểm cộng của đề. Không cam kết toàn bộ điểm cộng hoặc điểm số học phần.

## 2. Tám quy tắc và trách nhiệm

| Mã | Quy tắc chính xác | Chủ trì nghiệp vụ | Phối hợp / lỗi quan sát được |
| --- | --- | --- | --- |
| BR01 | Email duy nhất sau trim + lowercase | Hưng | Identity trả 409 `EMAIL_ALREADY_EXISTS`, kể cả đăng ký đồng thời |
| BR02 | Merchant chỉ sửa/đăng offer của mình; buyer chỉ xem/hủy/nhận đơn mình | Lâm chủ trì quy ước | Hiếu/Dương áp dụng cho API mình; sai role 403, tài nguyên của người khác 404 |
| BR03 | Tiền nguyên VND; `0 < price < originalPrice` | Lâm | 422 `INVALID_PRICE` |
| BR04 | `saleStartAt < pickupStartAt < pickupEndAt` | Lâm | 422 `INVALID_OFFER_WINDOW` |
| BR05 | Chỉ đặt PUBLISHED khi `saleStartAt <= now < pickupStartAt` | Hiếu | Lâm kiểm tại điểm cấp tồn; 409 `OFFER_NOT_AVAILABLE` |
| BR06 | Quantity nguyên dương, không vượt tồn; tranh suất cuối không bán vượt | Hiếu chủ trì luồng đặt và nghiệm thu | Lâm sở hữu SQL cấp tồn nguyên tử; 400 `INVALID_QUANTITY` hoặc 409 `OUT_OF_STOCK` |
| BR07 | Chỉ hủy CONFIRMED trước pickupStartAt; hoàn tồn đúng một lần | Dương | Lâm thực hiện release idempotent; 409 `CANNOT_CANCEL` / `CANCEL_DEADLINE_PASSED` |
| BR08 | Buyer nhận đơn CONFIRMED trong `[pickupStartAt, pickupEndAt)` | Dương | 409 `CANNOT_PICKUP` / `OUTSIDE_PICKUP_WINDOW` |

Hưng chỉ có một BR chính nhưng còn bốn API Identity, Gateway, JWT, Compose, common và trách nhiệm tích hợp nền. Không chia đều số BR để suy ra khối lượng. Dương có hai BR và trực tiếp viết API nghiệp vụ; không chỉ làm kiểm thử cho nhóm.

## 3. Kiến trúc, thư mục và dữ liệu

```text
Postman/client → Gateway :8080
                   ├─ Identity → identity-db
                   ├─ Catalog  → catalog-db
                   └─ Order    → order-db
                         └─ HTTP internal → Catalog
```

Chỉ Gateway publish `127.0.0.1:8080:3000`. Mỗi app nghe cổng 3000 trong container; hostname Compose khác nhau. Không dùng cổng/database/network/volume của project cũ.

```text
BTL_API/
  AGENTS.md
  PLAN.md
  Phân chia/{01-Hung,02-Lam,03-Hieu,04-Duong}.md
  package.json, package-lock.json, tsconfig.base.json
  docker-compose.yml, compose.fault-delay.yml, .env.example, README.md
  packages/common/src/                 # hạ tầng, không chứa model/luật nghiệp vụ
  fixtures/demo-accounts.json          # UUID công khai cho local/test, không chứa secret thật
  gateway/{src,tests,Dockerfile}
  services/identity/{src,migrations,tests,openapi.yaml,Dockerfile}
  services/catalog/{src,migrations,tests,openapi.yaml,Dockerfile}
  services/order/
    src/
      app.ts, server.ts, contracts.ts
      modules/placement/              # Hiếu: tạo đơn và đối soát đặt
      modules/queries/                # Hiếu: danh sách/chi tiết đơn
      modules/lifecycle/              # Dương: hủy, nhận, đối soát hủy
      workers/dispatcher.ts           # Hiếu: nối hai bộ đối soát
    migrations/, tests/, openapi.yaml, Dockerfile
  postman/
  tests/{integration,faults,evidence}/
  scripts/
```

Mỗi app dùng router/controller → service → repository; SQL và transaction chỉ ở repository. Migrations là SQL theo thứ tự, có bảng version và runner riêng từng service. Không cần ORM. Common chứa error/response/request ID/auth/logging/HTTP client, không chứa SQL hoặc model nghiệp vụ.

Tên npm workspaces cố định: `@frc/identity`, `@frc/catalog`, `@frc/order`, `@frc/gateway`, `@frc/common`. Các app có scripts typecheck/lint/build/test:unit; ba service có thêm test:integration. Root scripts tổng hợp đúng các workspace, build common trước app và không bỏ qua test workspace nào bằng cờ ignore-missing.

### Dữ liệu tối thiểu

- Identity `users`: UUID, email chuẩn hóa unique, passwordHash, displayName, roles, createdAt/updatedAt. Register BUYER nhận `[BUYER]`; MERCHANT nhận `[BUYER, MERCHANT]`. Không có trạng thái sinh viên hoặc duyệt merchant.
- Catalog `offers`: UUID, merchantId, title, description, originalPrice, price, totalQuantity, remainingQuantity, saleStartAt, pickupStartAt, pickupEndAt, status DRAFT/PUBLISHED, timestamps. Chủ merchant lấy từ JWT, không từ body.
- Catalog `reservations`: orderId unique, buyerId, offerId, quantity, request fingerprint, state ALLOCATED/RELEASED/REJECTED, snapshot JSON, httpStatus/error của kết quả nghiệp vụ nếu bị từ chối. Không có TTL.
- Order `orders`: UUID, buyerId, offerId, quantity, idempotencyKey, requestHash, status, snapshot nullable, failure nullable, cancellationAcceptedAt nullable, createdAt/updatedAt. Unique `(buyerId, idempotencyKey)`.
- Snapshot allocation: `{ orderId, offerId, buyerId, merchantId, quantity, unitPrice, totalPrice, pickupStartAt, pickupEndAt }`.
- State Order: PENDING, CONFIRMED, FAILED, CANCEL_PENDING, CANCELLED, PICKED_UP.

UUID tham chiếu service khác không có FK. Catalog FK nội bộ reservations→offers được nullable cho kết quả OFFER_NOT_FOUND đã lưu; lưu offerId yêu cầu riêng trong payload/fingerprint. Tiền/tổng tiền dùng số nguyên an toàn trong JSON; repository phải từ chối dữ liệu vượt phạm vi lưu trữ thay vì tràn số hoặc trả bigint thành chuỗi ngoài hợp đồng.

## 4. Hợp đồng API công khai

Upstream và Gateway cùng dùng `/api/v1`, không strip/rewrite prefix. Trong OpenAPI: `servers: [{url: http://localhost:8080/api/v1}]`, paths như `/orders`. Mọi request/response JSON, trừ tài liệu và health.

Success: `{ data: T, meta: { requestId } }`. Danh sách: `data` là mảng; meta thêm `page`, `pageSize`, `total`. Error: `{ error: { code, message, details? }, meta: { requestId } }`. Header `X-Request-Id` được Gateway tạo/chuẩn hóa, truyền xuyên service và trả cho client. Không lộ stack trace.

Pagination: page mặc định 1; pageSize 20, tối đa 100; order theo createdAt giảm dần rồi id. Ngày ISO 8601 UTC. Auth lấy Bearer JWT; body lạ hoặc field vượt quyền bị reject, không mass assignment.

| Service / API | Input và quyền | Kết quả chính |
| --- | --- | --- |
| POST /auth/register | Public; email, password tối thiểu 8 ký tự, displayName, accountType BUYER/MERCHANT | 201 user không có passwordHash; không tự trả JWT |
| POST /auth/login | Public; email, password | 200 `{accessToken, expiresIn:3600, user}`; sai credentials 401 chung |
| GET /users/me | JWT | 200 user của token |
| PATCH /users/me | JWT; chỉ displayName | 200 user; email/roles/password trong body bị reject |
| GET /offers | Public; page/pageSize | 200 chỉ PUBLISHED; có thể hết thời gian/hết tồn, client thấy fields để hiểu trạng thái |
| GET /offers/{id} | Public | 200 PUBLISHED; DRAFT/không tồn tại 404 |
| POST /offers | MERCHANT; title, description?, originalPrice, price, totalQuantity, ba mốc thời gian | 201 DRAFT, remainingQuantity = totalQuantity |
| PATCH /offers/{id} | MERCHANT là owner; sửa các field tạo khi còn DRAFT | 200; PUBLISHED 409 `OFFER_IMMUTABLE`; owner sai 404 |
| PUT /offers/{id}/publication | MERCHANT là owner, body rỗng | 200 PUBLISHED; chỉ publish mới khi now < pickupStartAt; publish lại trả tài nguyên hiện có |
| POST /orders | BUYER; `{offerId,quantity}`; bắt buộc Idempotency-Key 1–128 ký tự | 201 CONFIRMED, 202 PENDING hoặc lỗi nghiệp vụ đã lưu |
| GET /orders | BUYER; page/pageSize | 200 chỉ đơn buyer từ token |
| GET /orders/{id} | BUYER là owner | 200 có state/snapshot/failure; owner sai 404 |
| PUT /orders/{id}/cancellation | BUYER là owner; body rỗng | 200 CANCELLED, 202 CANCEL_PENDING; từ chối theo BR07 |
| PUT /orders/{id}/pickup | BUYER là owner; body rỗng | 200 PICKED_UP; từ chối theo BR08; nhận lại 409 |

Mỗi service có GET `/health`: 200 khi app và DB chính nó sẵn sàng, 503 khi DB không sẵn sàng. Gateway `/health` kiểm bản thân, không fan-out tới mọi service. Health không tính endpoint nghiệp vụ.

Mã chung: 400 input sai, 401 JWT/credentials sai, 403 thiếu role, 404 không tồn tại/không thuộc quyền xem, 409 xung đột nghiệp vụ, 422 giá/thời gian offer sai, 500 lỗi nội bộ, 503 upstream không khả dụng, 504 timeout upstream. Message cho người đọc, code ổn định cho chương trình.

JWT HS256, hạn 3600 giây; claims sub/roles/iss=`frc-identity`/aud=`frc-api`. Gateway và service đích đều verify. Hưng cung cấp middleware. Không có refresh/logout/revocation/account suspension trong bản tối giản này. Không tin header danh tính do client gửi.

## 5. Hợp đồng Catalog–Order và tiến trình bền vững

### API internal của Catalog

- `PUT /internal/reservations/{orderId}` body `{offerId,buyerId,quantity}`; 200 snapshot khi ALLOCATED; lỗi nghiệp vụ đã lưu khi REJECTED. Reservation RELEASED không được cấp lại; trả 409 `RESERVATION_RELEASED`.
- `PUT /internal/reservations/{orderId}/release` body rỗng; 200 `{orderId,state:"RELEASED"}` khi release lần đầu hoặc replay. Không thấy reservation trả 404 `RESERVATION_NOT_FOUND`; Order coi đây là bất thường cần đối soát, không đánh dấu hủy thành công.
- Cả hai bắt buộc `X-Service-Token`, lấy từ env. Gateway không forward đường dẫn `/internal` ở bất cứ prefix nào.
- Payload khác cho orderId đã tồn tại trả 409 `RESERVATION_PAYLOAD_MISMATCH`; không thay reservation/tồn cũ.
- Allocation kiểm BR05/BR06 và cập nhật tồn có điều kiện trong một transaction với bản ghi reservation. Unique constraint xử lý cả hai request trùng đang chạy, không chỉ request đã hoàn thành.
- Nếu va chạm unique sau cập nhật, rollback toàn bộ lần thua rồi đọc kết quả đã commit; tuyệt đối không giữ lần trừ tồn của request thua.
- ALLOCATED replay trả snapshot đã lưu, không kiểm lại giờ đặt hoặc giá. REJECTED replay trả cùng mã lỗi nghiệp vụ. Release khóa/chuyển có điều kiện từ ALLOCATED sang RELEASED và hoàn tồn trong cùng transaction.

### Đặt đơn — Hiếu

1. Validate request, auth và Idempotency-Key. Fingerprint dùng offerId đã chuẩn hóa và quantity; buyer lấy từ JWT.
2. Insert PENDING trước khi gọi Catalog. Request cùng buyer+key khác fingerprint trả 409 `IDEMPOTENCY_KEY_REUSED`.
3. Gọi allocation bằng orderId ổn định. Thành công: persist snapshot và đổi PENDING→CONFIRMED, trả 201.
4. Chỉ các lỗi đã thống nhất `OFFER_NOT_FOUND` (404), `OFFER_NOT_AVAILABLE` (409), `OUT_OF_STOCK` (409) là thất bại nghiệp vụ cuối cùng của allocation: persist FAILED và cùng lỗi.
5. Timeout, mất kết nối, 5xx, internal 401/403, response sai schema hoặc mã bất thường: giữ PENDING, log nguyên nhân, trả 202 và Location `/api/v1/orders/{id}`. Không trả token/lỗi nội bộ cho client.
6. Nếu lưu CONFIRMED thất bại sau khi Catalog commit, PENDING bền vững vẫn tồn tại và worker replay allocation để hoàn tất. Không tự hoàn tồn khi chưa biết kết quả.
7. Replay public POST cùng key: CONFIRMED/PICKED_UP/CANCELLED trả 200 tài nguyên hiện tại; PENDING/CANCEL_PENDING trả 202; FAILED trả lỗi đã lưu. Không tạo đơn khác và không tự cấp tồn lại.

### Hủy và nhận — Dương

1. Hủy dùng lock hoặc compare-and-set: chỉ CONFIRMED, owner hợp lệ và now < pickupStartAt. Persist CANCEL_PENDING + cancellationAcceptedAt trước HTTP release.
2. Release thành công → CANCEL_PENDING→CANCELLED. Chưa rõ kết quả → 202 + Location, giữ CANCEL_PENDING. Retry khi đã CANCELLED trả 200; đang CANCEL_PENDING trả 202 hoặc hoàn tất cùng tiến trình, không kiểm lại hạn hủy đã được chấp nhận.
3. Worker tiếp tục hủy dù lúc phục hồi đã qua hạn, vì yêu cầu hủy được chấp nhận hợp lệ trước đó.
4. Pickup chỉ chuyển CONFIRMED→PICKED_UP trong cửa sổ nhận, bằng cập nhật có điều kiện. CANCEL_PENDING chặn pickup. Hai request hủy/nhận không được cùng thắng.
5. Không có bước release sau pickup: allocation lúc này là lượng đã tiêu thụ, không được trả tồn.

### Worker và retry

- Dispatcher trong Order chạy mỗi 5 giây, không chạy tick chồng nhau trong một process; batch tối đa 50. PostgreSQL lưu last_reconciled_at khi claim batch: ưu tiên chưa thử, sau đó lần thử cũ nhất, rồi createdAt/id. Row lock và SKIP LOCKED bảo vệ claim; không sửa updatedAt chỉ vì đối soát. Lịch được giữ qua restart để 50 đơn unknown cũ không chặn các đơn sau. Một replica Order trong phạm vi này.
- Hiếu xử lý PENDING; Dương xử lý CANCEL_PENDING. Cả hai idempotent và dùng cập nhật trạng thái có điều kiện nên an toàn khi request HTTP và worker chạy đồng thời.
- Restart quét lại DB. Không có số lần tối đa rồi chuyển unknown thành FAILED; khi lỗi hạ tầng kéo dài, giữ trạng thái chờ và log.
- Không gọi HTTP trong transaction DB.
- Order→Catalog: timeout 800 ms/attempt; tối đa 2 attempts, chờ 200 ms; retry lỗi kết nối/timeout/502/503/504. Không retry 4xx. Response 500 hoặc bất thường vẫn giữ chờ và được worker thử ở tick sau.
- Gateway: public write không retry, timeout 6 giây; GET tối đa 2 attempts, 2 giây/attempt, chờ 200 ms, tổng không quá 6 giây. Không retry 4xx. Preserve lỗi hợp lệ từ service; tự tạo 503/504 khi không có response.
- Service URLs: IDENTITY_URL, CATALOG_URL, ORDER_URL; Order dùng CATALOG_URL. Không hard-code localhost để gọi giữa containers.

## 6. OpenAPI và giao diện tích hợp giữa hai người trong Order

Mỗi service sở hữu `openapi.yaml`, `openapi: 3.0.3`; mô tả body/query/path, responses, examples, BearerAuth, idempotency và lỗi. Internal operations dùng operation-level server `http://catalog-service:3000` và service-token scheme; không giả rằng chúng đi qua Gateway. Health cũng có server override tới app tương ứng.

Gateway phục vụ `/docs` và `/openapi/identity.yaml`, `/openapi/catalog.yaml`, `/openapi/order.yaml`. Dùng Swagger UI với ba tài liệu; không cần làm website hoặc ghép spec thành một schema lớn.

Hưng dựng và bàn giao G1 các kiểu nền; Hiếu sở hữu `services/order/src/contracts.ts` sau G1. Contracts nội bộ Order tối thiểu:

```ts
type LifecycleDeps = { db: Pool; catalog: CatalogClient; clock: Clock };
createLifecycleRouter(deps: LifecycleDeps): Router;
reconcileCancellations(deps: LifecycleDeps, limit: number): Promise<void>;
```

- `Pool` từ pg; `Clock.now(): Date` từ common; middleware auth đặt `req.actor = {userId,roles}` có kiểu Express augmentation của common.
- `CatalogClient.allocate(input)` nhận `{orderId,offerId,buyerId,quantity}` và trả discriminated result `allocated(snapshot) | rejected({httpStatus,code,message}) | unknown({reason})`.
- `CatalogClient.release(orderId)` trả `released | unknown({reason})`. Chỉ response đúng schema/state mới được coi là released.
- `unknown` là tên nhánh kết quả, không phải kiểu `any`. Transport/auth/schema lỗi không lọt vào nhánh rejected nghiệp vụ.
- Hiếu triển khai CatalogClient và composition/dispatcher. Dương dùng client này, không viết thêm retry/client thứ hai.
- Dương tạo router dưới lifecycle; Hiếu mount router và gọi reconcileCancellations từ dispatcher. Hợp đồng phải có sẵn ở G1 để tránh chờ quyết định khi bắt đầu.
- Hiếu sở hữu schema Order và OpenAPI gốc; Dương gửi nội dung lifecycle vào `services/order/openapi.lifecycle.yaml` dạng fragment nguồn để Hiếu tích hợp vào spec chính. Bản spec phục vụ qua Gateway phải tự chứa đầy đủ paths/components; `$ref` chỉ trỏ nội bộ `#/components/...`, không trỏ sang file fragment mà Gateway không phục vụ. Không nhân bản schema Order.

## 7. Thứ tự và quyền sửa file

| Cổng | Công việc | Điều kiện nhận |
| --- | --- | --- |
| G1 | Hưng: foundation, Identity, Gateway, common, skeleton Catalog/Order, contracts, Compose nền | Các app health được; Identity và JWT thật; lockfile/build/typecheck/lint/test nền đạt; docs mẫu và contracts có sẵn |
| G2 | Lâm: Catalog hoàn chỉnh | 5 API, 2 internal API, BR02–04 và kiểm BR05–06, atomic/idempotent tests, spec |
| G3a | Hiếu: placement/queries/đối soát đặt | Có thể làm mock từ G1; chạy thật sau G2; BR05–06 và quyền owner được kiểm |
| G3b | Dương: lifecycle/đối soát hủy | Có thể làm từ G1 với contracts/mock; tích hợp schema/client/router qua Hiếu; BR07–08 đạt |
| G4 | Dương điều phối E2E/fault/Postman; Hưng tích hợp file gốc; mỗi owner sửa lỗi phần mình | Tất cả cổng nghiệm thu bên dưới có bằng chứng |

Sau G1: Hưng giữ root scripts/workspace/common/Gateway/Compose; Lâm giữ Catalog; Hiếu giữ Order trừ lifecycle; Dương giữ lifecycle và tests tích hợp/fault/Postman. Không có “ai rảnh thì sửa” đối với file dùng chung. Nếu chạy tuần tự bằng một coding agent vẫn đọc theo đúng owner và cổng.

## 8. Lệnh chạy, seed và kiểm thử

Hưng phải tạo các scripts sau, chưa được coi là đang tồn tại:

- `npm ci`; `npm run typecheck`; `npm run lint`; `npm run build`; `npm run test:unit`; `npm run openapi:check`.
- `npm run test:integration` dùng DB test riêng, không xóa/đổi dữ liệu demo; Hưng dựng Compose profile test và env test.
- `docker compose up --build` là lệnh chạy hệ thống sau khi Docker Engine sẵn sàng; startup tự migrate và seed demo idempotent. Có default local-demo config để không bắt buộc copy .env trước khi chạy; .env.example giải thích override.
- `npm run test:e2e`, `npm run test:postman`, `npm run fault:down`, `npm run fault:delay` chạy với hệ thống demo/test đã khởi động; script kiểm preconditions và báo rõ nếu không có Docker.

Owner viết nội dung scripts/tests phần mình; Hưng cập nhật root package scripts theo đề xuất. Seed tạo tài khoản buyer A/B, merchant A/B với UUID cố định, mật khẩu demo trong README. Catalog seed một số offer với mốc thời gian tương đối lần khởi tạo; restart không đổi giờ hay reset tồn/đơn. Test tự tạo offer theo runId thay vì dựa vào dữ liệu demo đã cũ.

Các tests bắt buộc:

- Hưng: normalize/đăng ký trùng, race email, credentials sai, hồ sơ không sửa quyền, JWT sai/hết hạn, Gateway forwarding/block internal/503/504.
- Lâm: giá/thời gian sai, owner sai, draft không public, published immutable, ngoài giờ đặt, hết tồn, hai orderIds tranh suất cuối, hai request cùng orderId, release trùng và replay snapshot sau cutoff.
- Hiếu: Idempotency-Key bắt buộc, khóa cũ khác body, trùng đồng thời, đơn người khác, business reject, timeout/malformed/internal auth lỗi giữ PENDING, crash/restart sau Catalog commit, worker không ghi đè trạng thái cuối.
- Dương: hủy đúng/sai hạn, hủy trùng và concurrent, CANCEL_PENDING recovery sau cutoff, nhận đúng/sai giờ, nhận lại, owner sai, hủy/nhận concurrent, worker/request concurrent.
- E2E qua Gateway: người dùng email ngoài trường và merchant có BUYER đều đặt được; tranh suất cuối; retry cùng khóa; đặt–hủy–hoàn tồn; đặt–nhận. Clock được inject ở component/integration tests. E2E nhận món có thể tạo cửa sổ bắt đầu sau khoảng 20 giây và chờ tới giờ; không thêm header public để giả giờ server.
- Postman ít nhất 20 requests nghiệp vụ, gồm thành công và từ chối cho cả ba service; dùng assertions và biến lấy token/ID từ response. Không chỉ “gửi được request”.

### Hai thí nghiệm lỗi

1. `fault:down`: lấy baseline, tắt Catalog bằng Compose, đặt đơn qua Gateway, quan sát 202/PENDING; bật Catalog, poll trạng thái cuối. Tạo cửa sổ đặt còn đủ dài để kết quả mong đợi là CONFIRMED; test riêng trường hợp đã qua cutoff thì FAILED hợp lệ.
2. `fault:delay`: Catalog **commit allocation rồi mới delay response 3000 ms**, áp dụng cả response replay khi fault bật. Order timeout/retry, chỉ một allocation. Tắt fault và giữ nguyên volume, worker hoàn tất CONFIRMED. Chỉ delay trước handler không chứng minh được lost-response case.

Fault flag `FAULT_AFTER_RESERVE_DELAY_MS` mặc định 0, chỉ bật bằng `compose.fault-delay.yml`/script thử nghiệm, không có endpoint bật lỗi public.

Lưu `tests/evidence/<runId>/` với JSON/CSV và log đã loại token: timestamp, scenario, requestId, orderId, idempotencyKey, latencyMs, attempt count, trạng thái trước/sau, tồn trước/sau, thời gian phục hồi, lệnh chạy và exit code. Độ trễ phục hồi đo thực tế, không ghi con số kỳ vọng như kết quả đã đo. Script luôn phục hồi service/fault trong finally; không xóa volume.

## 9. Nghiệm thu và giả định

- Chỉ thư mục BTL_API cũng đủ build/run; không yêu cầu app/project cũ tồn tại khi chạy.
- 3 service dữ liệu riêng, 14 endpoint nghiệp vụ, mỗi service >=4; 4 Dockerfile ứng dụng; Gateway duy nhất public.
- Tám BR có tests và từ chối nghiệp vụ có ý nghĩa ở cả ba service.
- OpenAPI 3.0.3 hợp lệ và khớp runtime; collection >=20 requests chạy đạt; cả hai thí nghiệm lỗi có số liệu trước/sau.
- Typecheck/lint/build/unit/integration/E2E đạt, không bỏ qua test bắt buộc để báo pass. Không yêu cầu coverage hoặc FE tests từ bài khác.
- README có prerequisites, một lệnh chạy, tài khoản demo, URL docs, tests, fault scripts, giới hạn và reset demo tường minh.
- Chỉ một replica Order được hỗ trợ trong bản này. Nếu mở rộng replica phải thiết kế lease/locking worker riêng trước.
- API layer và migrations bảo vệ số nguyên, unique và trạng thái; không dùng kiểm tra trước ở RAM để thay transaction/constraint.
- Tại thời điểm khảo sát: Node 22.16.0/npm 10.9.2 có sẵn; Docker CLI có sẵn nhưng Docker Engine chưa chạy. Chưa chạy build/tests/container của BTL_API vì chưa có code.
- Các tài liệu này không hoàn thành thay báo cáo/slide mà đề yêu cầu; người dùng đã loại phần phân công đó khỏi công việc này.

## 10. Review focus trước khi tích hợp

1. Cùng idempotency key đến đồng thời hoặc khác body không tạo/trừ tồn thêm — Hiếu/Lâm kiểm bằng DB thật.
2. Lost response sau commit không làm FAILED giả hoặc allocation mồ côi — Hiếu và Dương đo fault:delay.
3. Cancel và pickup/worker cạnh tranh không có hai trạng thái cùng thắng — Dương kiểm cập nhật có điều kiện.
4. Nội bộ trả 401/response sai schema không bị coi là buyer sai nghiệp vụ — Hiếu kiểm nhánh unknown.
5. Startup/restart không seed lại giá/tồn/giờ hoặc mất tiến trình chờ — Hưng + owner kiểm volume và worker.
