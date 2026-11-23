# Hưng — kế hoạch nền tảng, Identity và Gateway

**Trạng thái G1:** Đã triển khai và qua xác minh 23/11/2026; xem `../docs/HUNG-HANDOFF.md`. Phần G4 bên dưới chờ nghiệp vụ của các thành viên tiếp theo.

**Goal:** bàn giao nền chạy được để ba người còn lại phát triển độc lập, hoàn thiện Identity và Gateway.

**Architecture:** ba service nghiệp vụ dữ liệu riêng, một Gateway; Hưng chỉ viết nghiệp vụ Identity, không viết thay Catalog/Order.

**Tech stack:** theo `../PLAN.md`: Express/TypeScript ESM strict, pg/PostgreSQL, Zod, jose, bcryptjs, Vitest/Supertest, Docker Compose.

**Spec:** đọc `../AGENTS.md`, `../PLAN.md`, đặc biệt mục 2–7. Đường dẫn thao tác bên dưới tính từ BTL_API.

## Trách nhiệm và lý do khối lượng

- BR01: email đăng ký duy nhất, kể cả đăng ký đồng thời.
- Bốn endpoint Identity thật; xác thực và quy ước phân quyền.
- Gateway toàn bộ, JWT tại Gateway, docs tổng hợp, lỗi upstream.
- Workspace, common, Docker Compose, startup, nền tests, tích hợp cấu hình chung.
- Có ít BR hơn nhưng nhiều phần nền và phụ thuộc; không thêm nghiệp vụ ngoài tám BR chỉ để cân bằng số lượng.
- Làm đầu tiên và nhận lại công việc tích hợp ở G4. Không để thành viên khác chờ vì contracts chưa được định nghĩa.

## Quyền sửa

Sở hữu root configs/scripts, `packages/common/`, `gateway/`, `services/identity/`, `fixtures/demo-accounts.json`, README/Compose.

Được tạo skeleton Catalog/Order và hợp đồng Order trong G1. Sau bàn giao: Lâm giữ Catalog, Hiếu giữ nền Order; không sửa chồng file đang được họ triển khai. Dương gửi đề xuất root scripts/fault Compose, Hưng tích hợp.

## Task H1 — project độc lập và chạy nền

- [x] Đọc đề Word, rules và plan; xác nhận không phụ thuộc module/database/network của app cũ.
- [x] Tạo Git root **trong BTL_API**, .gitignore, npm workspace (`services/*`, `gateway`, `packages/*`) và lockfile. Không init Git ở thư mục cha hoặc xóa .git của app cũ.
- [x] Đặt tên workspaces `@frc/identity`, `@frc/catalog`, `@frc/order`, `@frc/gateway`, `@frc/common` và scripts đúng PLAN để các lệnh trong plan cá nhân chạy nguyên văn.
- [x] Khóa versions tương thích Node 22.16.0; ESM/NodeNext xuyên suốt. Không dùng Vitest config loader native gây lệ thuộc Node mới hơn; dùng config loader mặc định đã chạy thử.
- [x] Tạo app factories tách khỏi listen để dùng Supertest. Skeleton Catalog/Order chỉ cần health thực kiểm DB; không giả endpoint chưa làm thành response thành công.
- [x] Viết 4 Dockerfile ứng dụng, 3 PostgreSQL 16 containers độc lập, credentials/volumes riêng; đặt tên Compose project `frc-btl-api`.
- [x] Chỉ publish Gateway `127.0.0.1:8080`; các service và DB chỉ có network nội bộ của BTL_API.
- [x] Startup từng service migrate SQL theo version, seed demo nếu bật và dữ liệu chưa có, sau đó listen; lỗi startup phải báo rõ và exit khác 0.
- [x] DB healthcheck + `depends_on: condition: service_healthy`; restart không xóa/seed đè dữ liệu.
- [x] Tạo `.env.example`, local-demo defaults đủ chạy `docker compose up --build`, README prerequisites và cách xem health/logs.
- [x] Xác minh skeleton bằng Compose khi Docker Engine sẵn sàng; commit phần nền sau khi kiểm tra đạt.

**Giao diện cung cấp:** root workspace, shared config, service URLs/env, common build trước app; health 200/503; app skeleton và lệnh chạy thống nhất.

## Task H2 — common và contracts G1

- [x] Viết tests middleware response/error/requestId, JWT thiếu/sai/hết hạn, HTTP timeout/retry dùng fake upstream.
- [x] Cài envelope đúng PLAN; lỗi không lộ stack/token; requestId xuyên suốt, log JSON có service/requestId/operationId/attempt/latency.
- [x] Cung cấp `Clock` với `now(): Date` và clock thật/fake để kiểm boundary thời gian.
- [x] Cung cấp middleware JWT và Express type augmentation `req.actor: {userId,roles}`. Chỉ các route protected yêu cầu actor; không dùng non-null assertion bừa trên public route.
- [x] Cung cấp HTTP client có AbortController/timeout, hữu hạn attempts/backoff. Client chỉ thực hiện retry theo policy do caller khai báo; không đặt luật Order trong common.
- [x] Tạo `services/order/src/contracts.ts` đủ chữ ký theo PLAN mục 6: snapshot, CatalogClient outcomes, LifecycleDeps, Clock/Actor imports. Hiếu nhận quyền sở hữu sau G1.
- [x] Tạo ba OpenAPI skeleton đã có toàn bộ endpoint/schema/error đã chốt; owner sau đó hoàn thiện và đối chiếu runtime.
- [x] Tạo kiểm tra OpenAPI 3.0.3 và hướng dẫn kiểm runtime schema. Không dùng cú pháp JSON Schema chỉ có ở OpenAPI 3.1.
- [x] Tạo fixture UUID cố định cho buyer A/B, merchant A/B; chỉ là dữ liệu demo, không truy cập Identity DB từ service khác.

**Không đặt trong common:** Offer/Order persistence model, SQL, quy tắc giá/giờ/tồn hoặc máy trạng thái.

## Task H3 — bốn API Identity và BR01

**Files:** `services/identity/src/modules/auth/`, `.../users/`, `migrations/`, `tests/`, `openapi.yaml`.

- [x] Viết tests email normalization/trùng, race đăng ký, đăng nhập sai, hồ sơ đúng người, không sửa roles/email bằng PATCH.
- [x] Migration users với email unique ở DB; bcrypt hash, không lưu/trả password/hash. Ánh xạ unique violation thành 409 EMAIL_ALREADY_EXISTS.
- [x] POST `/api/v1/auth/register`: whitelist email/password/displayName/accountType; BUYER→BUYER, MERCHANT→BUYER+MERCHANT. Không nhận mảng roles tự khai.
- [x] POST `/api/v1/auth/login`: trả token 3600 giây và user; lỗi credentials chung 401; không lộ email nào tồn tại qua thông điệp login.
- [x] GET/PATCH `/api/v1/users/me`: lấy user từ sub; PATCH chỉ displayName, trả 400 nếu đưa field ngoài hợp đồng.
- [x] JWT HS256 đúng iss/aud/roles theo PLAN; `.env` cấu hình secret; demo key được ghi rõ chỉ là demo local.
- [x] Seed tài khoản demo idempotent; restart không đổi mật khẩu của tài khoản đã có hoặc reset dữ liệu.
- [x] Unit/repository/integration HTTP cho BR01 và auth; cập nhật OpenAPI ví dụ thành công và lỗi.
- [x] Commit Identity sau khi tests và checks đạt.

## Task H4 — Gateway

**Files:** `gateway/src/`, `gateway/tests/`, Gateway Dockerfile; root docs routes.

- [x] Viết tests route đến đúng service, pass nguyên prefix `/api/v1`, preserve envelope, JWT sai, chặn internal và timeout/down.
- [x] Public routes: register/login, GET offers list/detail; route ghi offer yêu cầu MERCHANT; orders yêu cầu BUYER; me yêu cầu JWT.
- [x] Không trust/forward header giả danh user/roles. Forward Bearer để service verify lại. Service token chỉ do internal client gắn, không nhận từ public client để vượt guard.
- [x] Gateway không route internal bằng bất kỳ alias nào; chỉ allowlist route/method công khai đã chốt.
- [x] Áp timeout/retry đúng PLAN: write 0 retry, GET tối đa 1 retry; lỗi kết nối 503, timeout 504; không bọc lại lỗi nghiệp vụ đã có envelope.
- [x] Proxy phải có thể nhận service restart mà không restart Gateway; mọi URL từ env.
- [x] `/health` kiểm bản thân; `/docs` Swagger UI chọn 3 specs; `/openapi/{identity,catalog,order}.yaml`.
- [x] Không kiểm giờ, tính giá hoặc truy vấn DB nghiệp vụ trong Gateway.

## Review focus và kiểm thử của Hưng

1. Hai register cùng email đồng thời → một user, một 409; không chỉ test lookup trước insert.
2. Field roles/email chèn vào PATCH hoặc roles chèn register → 400, không đổi quyền.
3. Public client cố gọi `/internal` hoặc giả header actor/service token → không được route tới internal handler.
4. Upstream mất kết nối, chậm, trả 4xx → lần lượt 503/504/preserve 4xx; không retry write.
5. Restart Compose → giữ dữ liệu; docs không tham chiếu ra project cũ.

## Lệnh xác minh và G1

- [x] `npm ci` → cài từ lockfile trong BTL_API, không cần project cũ.
- [x] `npm run typecheck`, `npm run lint`, `npm run build` → exit 0.
- [x] `npm run test:unit`, `npm run openapi:check` → exit 0.
- [x] `docker compose config --quiet` → exit 0; `docker compose up --build` → 4 app/3 DB sẵn sàng khi Engine có sẵn.
- [x] Identity qua Gateway register/login/me/PATCH chạy thật; các service skeleton health DB thật; dữ liệu giữ qua restart.
- [x] Lưu lệnh, ngày giờ và kết quả. G1 chưa có Catalog/Order nghiệp vụ đầy đủ; ghi rõ giới hạn này.

## Tích hợp G4

- [ ] Nhận đề xuất scripts/Compose/fault override từ Dương, schema/spec updates từ owner; chỉ Hưng sửa root/common/Gateway.
- [ ] Bổ sung root scripts test:integration/test:e2e/test:postman/fault:down/fault:delay, DB test riêng và profile test; không xóa dữ liệu demo khi chạy tests.
- [ ] Tích hợp startup/seed các service đã hoàn thiện, README tài khoản demo và reset local rõ phạm vi.
- [ ] Cả nhóm chạy cổng PLAN mục 9; không tự coi G1 là toàn project hoàn thành.
