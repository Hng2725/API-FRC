# Hiếu — kế hoạch đặt/xem đơn và đối soát đặt

**Goal:** buyer đặt được suất thật qua Order–Catalog, không trùng đơn/trừ tồn khi retry, xem được đúng đơn của mình.

**Architecture:** Order lưu tiến trình trước HTTP allocation; Catalog sở hữu tồn. Hiếu và Dương cùng một Order service nhưng tách module và file sở hữu.

**Tech stack:** theo `../PLAN.md`: TypeScript strict, Express, pg, common HTTP/JWT/Clock, Vitest/Supertest.

**Spec:** đọc `../AGENTS.md`, `../PLAN.md`, đặc biệt BR05–BR06, trạng thái/idempotency và contracts mục 5–6. Đường dẫn bên dưới tính từ BTL_API.

## Điều kiện bắt đầu, trách nhiệm và quyền sửa

- Nhận G1: contracts, common, skeleton/DB và fixtures. Có thể làm với fake Catalog đúng contract trước G2; chỉ nghiệm thu tích hợp thật sau G2.
- Chủ trì BR05 và BR06 cho luồng đặt; Lâm cài kiểm cuối cùng và transaction tồn trong Catalog. Hiếu phải kiểm chứng qua HTTP, không tự truy cập Catalog DB.
- Áp dụng BR02 cho GET list/detail và POST buyer từ JWT.
- Sở hữu `services/order/` trừ `src/modules/lifecycle/`, `tests/lifecycle/` và fragment OpenAPI lifecycle của Dương.
- Cụ thể: contracts.ts, app.ts/server.ts, migrations, order schema, CatalogClient adapter, modules/placement, modules/queries, workers/dispatcher.ts, OpenAPI chính, seed và tests phần mình.
- Không sửa root/common/Compose/Gateway; gửi đề xuất Hưng. Không sửa lifecycle của Dương; nhận export router/reconciler theo hợp đồng.

## API và giao diện

- POST `/api/v1/orders`: BUYER, body chỉ offerId/quantity; Idempotency-Key bắt buộc, buyer từ JWT; status theo PLAN.
- GET `/api/v1/orders`: BUYER, chỉ đơn mình, phân trang chuẩn.
- GET `/api/v1/orders/{id}`: BUYER owner, sai owner 404; trả state/snapshot/failure để theo dõi PENDING.
- Cung cấp CatalogClient với allocate/release outcomes đúng PLAN mục 6; Dương dùng lại, không viết HTTP client riêng.
- Mount `createLifecycleRouter(deps)` của Dương và nối `reconcileCancellations(deps, limit)` vào dispatcher.
- Dương làm hai endpoint còn lại; tổng Order có năm endpoint, không yêu cầu mỗi thành viên phải có riêng bốn endpoint vì đề tính theo **service**.

## Task I1 — schema/contracts và quyền owner

- [ ] Đọc contracts G1, thông báo Dương đường dẫn/import và fields đã khóa trước khi sửa cấu trúc.
- [ ] Migration orders có tất cả states PENDING/CONFIRMED/FAILED/CANCEL_PENDING/CANCELLED/PICKED_UP, fields snapshot/failure/cancellationAcceptedAt và unique buyer+key theo PLAN.
- [ ] Không cần FK sang Identity/Catalog; buyer/offer chỉ là UUID tham chiếu. DB constraint số lượng và trạng thái phù hợp.
- [ ] Implement GET list/detail có filter buyerId trong query/repository; không lấy đơn rồi bỏ kiểm owner ở controller.
- [ ] Response public không trả service token, raw upstream body/stack hoặc thông tin buyer khác.
- [ ] Clock injectable cho module và dispatcher; không thêm input public để client chỉnh giờ server.
- [ ] Bàn giao schema đầu tiên và deps cho Dương; Dương không cần thêm migration riêng nếu PLAN đã đủ fields.
- [ ] Tests owner và pagination bằng DB thật; commit schema/queries.

## Task I2 — đặt đơn bền vững và CatalogClient

- [ ] Viết tests key thiếu, trùng cùng body, trùng khác body, concurrent cùng key và business rejection.
- [ ] Canonical fingerprint theo offerId chuẩn hóa + quantity; buyer có trong unique key, không nhận từ body. Reject quantity không nguyên/dương và field lạ trước khi lưu PENDING.
- [ ] Insert PENDING với UUID order ổn định trước HTTP allocation; xử lý unique conflict bằng đọc đơn hiện có và so fingerprint, không tạo orderId mới.
- [ ] Khi key đã tồn tại: CONFIRMED/PICKED_UP/CANCELLED→200, PENDING/CANCEL_PENDING→202, FAILED→lỗi đã lưu. Không tự sửa trạng thái cuối khi replay.
- [ ] Implement CatalogClient.allocate/release bằng common HTTP client. URL/token từ env; timeout 800 ms, tối đa hai attempts, gap 200 ms theo PLAN.
- [ ] Validate snapshot: đúng orderId/offerId/buyerId/quantity, amounts/timestamps và schema. Response sai không được ghi CONFIRMED.
- [ ] Chỉ whitelist OFFER_NOT_FOUND/OFFER_NOT_AVAILABLE/OUT_OF_STOCK là allocation business rejection; 401/403 nội bộ, malformed và 5xx là unknown.
- [ ] Catalog allocate thành công → persist snapshot, conditional PENDING→CONFIRMED; 201 lần tạo xong. Nếu trạng thái đã chuyển, đọc và trả hiện tại, không ghi đè.
- [ ] Business reject → PENDING→FAILED + code/status/message; unknown → giữ PENDING, 202 + Location; log requestId/orderId/attempt đã lọc token.
- [ ] Không gọi HTTP bên trong transaction. Không tự bù/hoàn tồn khi chỉ mới timeout hoặc DB lưu kết quả bị lỗi.
- [ ] Test lỗi giữa Catalog commit và Order update: PENDING còn, replay phục hồi; không có đơn mới hoặc trừ tồn thêm.
- [ ] Commit placement/client.

## Task I3 — đối soát đặt và nối lifecycle

- [ ] Viết tests PENDING recovery, restart và worker/request cùng chạy; terminal state không bị ghi đè.
- [ ] Reconciler đặt đọc PENDING từ DB, replay allocate cùng orderId/body; conditional update như request lần đầu.
- [ ] Dispatcher mỗi 5 giây, batch tối đa 50, không tick chồng; gọi riêng placement và cancellation reconciler. Một nhánh lỗi không làm nhánh kia ngừng mãi.
- [ ] Không gọi lại allocation của CANCEL_PENDING/CANCELLED/PICKED_UP; không hồi sinh đơn đã hủy hoặc nhận.
- [ ] Shutdown dừng timer/HTTP server/pool đúng thứ tự; restart tiếp tục từ dữ liệu, không dựa vào queue RAM.
- [ ] Mount router lifecycle Dương tại prefix `/api/v1/orders`, không đổi endpoint đã chốt hoặc auth contracts.
- [ ] Nhận fragment OpenAPI lifecycle của Dương, tích hợp vào openapi.yaml chính; spec chính phải self-contained, chỉ `$ref` nội bộ components, không tham chiếu file fragment chưa được Gateway serve.
- [ ] Hợp nhất tests service Order, chạy cả phần Hiếu và Dương. Khi tests lifecycle fail, phối hợp Dương sửa đúng owner, không xóa test.
- [ ] Commit tích hợp Order sau khi chạy checks.

## Review focus

1. Cùng buyer/key/body đồng thời phải có một orderId, không chỉ cùng nội dung response.
2. Cùng key khác body trả 409 và không gọi Catalog để cấp tồn khác.
3. Timeout sau Catalog commit hoặc internal 401/schema sai giữ PENDING, không FAILED giả.
4. Worker không PENDING→CONFIRMED lên đơn đã đổi trạng thái bằng thao tác khác.
5. Danh sách/chi tiết không lộ đơn buyer khác; merchant có BUYER vẫn mua được như buyer thường.

## Xác minh G3a và phối hợp

- [ ] Tests unit với fake Clock/CatalogClient và integration HTTP dùng PostgreSQL test riêng.
- [ ] Real Catalog: hai buyer tranh suất cuối chỉ một thành công; quantity/giá lấy server; retry cùng key không trùng order/allocation.
- [ ] Các lệnh: `npm run typecheck --workspace @frc/order`, `npm run lint --workspace @frc/order`, `npm run build --workspace @frc/order`, `npm run test:unit --workspace @frc/order`, `npm run test:integration --workspace @frc/order`, `npm run openapi:check` → exit 0.
- [ ] Phối hợp Dương test restart có PENDING/CANCEL_PENDING và Lost response. Hỗ trợ log/metrics nhưng không giao Dương viết thay tests placement.
- [ ] Gửi Hưng đề xuất root scripts/build dependency thay đổi; ghi kết quả thực chạy và phần còn phụ thuộc.
- [ ] Bàn giao snapshot/outcomes/schema và cách poll đơn cho Dương/Postman. G3a không thay thế nghiệm thu lifecycle G3b.
