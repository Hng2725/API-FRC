# Bàn giao phần Dương — G3b & G4

**Phần việc của Dương (G3b lifecycle và G4 E2E/Postman/Fault experiments) đã đạt kiểm tra ngày 05/12/2026 trên nhánh `feat/duong-lifecycle-e2e`.** Kế hoạch gốc ở `PLAN.md` và `Phân chia/04-Duong.md`; phần nghiệm thu tổng cuối cùng từ `npm ci` và hợp nhất `openapi.yaml` vẫn theo quy trình của Hiếu/Hưng.

> Cập nhật sau tích hợp 18/12/2026: bảng số liệu dưới đây là lịch sử nhánh, không dùng làm số đo phục hồi hiện tại. Các giá trị attempts/stock có phần suy diễn và recoveryMs cũ bắt đầu sau restore/readiness, nên đã được thay bằng script đo log/tồn thực tế và đồng hồ từ trước restore. Kết quả hiện tại xem tests/evidence/hung-g1/verification.json và tests/evidence/<runId>/*.summary.json. OpenAPI lifecycle và server/dispatcher đã được nối sau merge.

## Phạm vi đã triển khai

- **Order Lifecycle (`services/order/src/modules/lifecycle/`)**:
  - `controller.ts` & `dto.ts`: triển khai `PUT /api/v1/orders/:id/cancellation` và `PUT /api/v1/orders/:id/pickup`, kiểm tra quyền `BUYER`, validate UUID và body rỗng (`400 VALIDATION_ERROR`).
  - `service.ts` & `repository.ts`: áp dụng BR02 (truy vấn theo `(orderId, buyerId)`, đơn người khác trả `404 ORDER_NOT_FOUND`), BR07 (cập nhật điều kiện `CONFIRMED -> CANCEL_PENDING` khi `clock.now() < pickupStartAt`, lưu `cancellationAcceptedAt` trước khi gọi `catalog.release`, không giữ transaction khi gọi HTTP, `unknown` giữ `CANCEL_PENDING` + `202` + `Location`, replay `CANCELLED` trả `200` không gọi lại `release`), BR08 (cập nhật điều kiện `CONFIRMED -> PICKED_UP` trong `[pickupStartAt, pickupEndAt)`, không hoàn tồn sau pickup, nhận lại/sai state trả `409 CANNOT_PICKUP`, ngoài giờ trả `409 OUTSIDE_PICKUP_WINDOW`).
  - `index.ts`: export `createLifecycleRouter(deps)` và `reconcileCancellations(deps, limit)` khớp `services/order/src/contracts.ts`.
- **OpenAPI fragment (`services/order/openapi.lifecycle.yaml`)**: mô tả chi tiết `/orders/{id}/cancellation` và `/orders/{id}/pickup` (OpenAPI 3.0.3, `$ref` nội bộ `#/components/schemas/...`) để Hiếu ghép vào `services/order/openapi.yaml`.
- **Tests lifecycle (`services/order/tests/lifecycle/`)**:
  - `lifecycle.test.ts`: 16 unit/HTTP tests với fake repository, `FakeCatalogClient` và `FakeClock` (đúng/sai owner, đúng/tại/sau deadline, replay `CANCELLED`, `CANCEL_PENDING` + `202` + recovery sau cutoff, lỗi DB sau release, concurrent cancel, pickup trong/ngoài cửa sổ, concurrent cancel/pickup, reconciler batch).
  - `lifecycle.integration.test.ts`: 4 integration tests trên PostgreSQL thật (`ORDER_TEST_DATABASE_URL`, schema `001_orders.sql`).
- **E2E & Postman (`tests/integration/`, `postman/`)**:
  - `tests/integration/e2e-gateway.mjs`: kiểm tra toàn luồng qua Gateway `http://127.0.0.1:8080/api/v1` với `runId` độc lập (email ngoài trường, merchant có `BUYER`, tạo/publish offer, đặt/replay/`IDEMPOTENCY_KEY_REUSED`, sai owner `404`, tranh suất cuối, hủy/hoàn tồn, tạo offer riêng chờ ~21s mở cửa sổ để nhận món `PICKED_UP`).
  - `postman/FoodRescue-Campus.postman_collection.json` & `FoodRescue-Campus.postman_environment.json`: 27 business requests (không tính `/health` hay `/docs`) gồm các ca thành công và lỗi của Identity, Catalog, Order; `tests/integration/run-postman.mjs` chạy Newman và lọc sạch JWT/Bearer token trước khi ghi report.
- **Thí nghiệm lỗi (`tests/faults/`)**:
  - `fault-down.mjs` (F1): tắt `catalog-service` bằng Docker Compose, đặt đơn nhận `202 PENDING`, retry cùng key giữ nguyên `orderId`, bật lại Catalog và poll tới `CONFIRMED`; kiểm tra riêng offer quá cutoff khi Catalog down chuyển `FAILED (OFFER_NOT_AVAILABLE)`.
  - `fault-delay.mjs` (F2): bật `compose.fault-delay.yml` (`FAULT_AFTER_RESERVE_DELAY_MS=3000` sau commit), đặt đơn nhận `202 PENDING`, recreate `catalog-service` tắt fault giữ nguyên volume, poll tới `CONFIRMED`, retry cùng key trả `200` cùng `orderId` và tồn chỉ giảm 1 lần.
  - `fault-helpers.mjs`: kiểm tra preconditions Docker Engine/Gateway, khôi phục service/fault trong `finally` (không `down -v`), xuất evidence JSON/CSV/log đã lọc secret vào `tests/evidence/<runId>/` (gitignored).

## Kết quả xác minh cuối

| Kiểm tra | Lệnh | Kết quả |
| --- | --- | --- |
| Build 5 workspaces | `npm run build` | Đạt (exit 0) |
| Typecheck production & tests | `npm run typecheck` | Đạt (exit 0) |
| Lint | `npm run lint` | Đạt (`eslint . --max-warnings 0`) |
| Unit tests toàn repo | `npm test` | 16 files, 103/103 tests đạt (gồm 52 tests trong `@frc/order`) |
| PostgreSQL integration tests | `npm run test:integration` | 7 files, 27/27 tests đạt (gồm 4 tests `lifecycle.integration.test.ts`) |
| OpenAPI 3.0.3 | `npm run openapi:check` | Hợp lệ (Identity 4, Catalog 5, Order 5) |
| E2E qua Gateway | `npm run test:e2e` | Đạt (exit 0) |
| Postman / Newman | `npm run test:postman` | 27/27 requests, 50/50 assertions đạt (avg 156ms) |
| Fault F1 (`fault:down`) | `npm run fault:down` | Đạt; baseline `latencyMs=501`, down `latencyMs=1818` (`attempts=2`), recover `CONFIRMED` trong `2067ms` (stock `2 -> 1`); past-cutoff `FAILED` (`OFFER_NOT_AVAILABLE`, stock `2 -> 2`) |
| Fault F2 (`fault:delay`) | `npm run fault:delay` | Đạt; post-commit delay `3000ms` trả `202 PENDING` (`latencyMs=1819`, `attempts=2`), sau khi tắt fault giữ volume phục hồi `CONFIRMED` trong `11ms` (stock `3 -> 2`) |

## Ghi chú tích hợp cho Hiếu & Hưng

1. **Ngoại lệ tạm thời khi chạy E2E/Newman trên nhánh này**: đã nối `createLifecycleRouter` và `reconcileCancellations` vào `services/order/src/server.ts` và thêm scripts `test:e2e`, `test:postman`, `fault:down`, `fault:delay` vào `package.json` gốc để rebuild `order-service` và nghiệm thu chạy thật qua Gateway theo xác nhận của người dùng.
2. **Việc còn lại khi merge vào `main`**:
   - **Hiếu**: rà soát lại phần nối `lifecycle` trong `services/order/src/server.ts` và ghép `services/order/openapi.lifecycle.yaml` (examples chi tiết) vào `services/order/openapi.yaml` nếu cần bổ sung examples.
   - **Hưng**: rà soát scripts trong `package.json` gốc và chạy lượt nghiệm thu cuối (`npm ci`, typecheck/lint/build/unit/integration, Compose startup) từ project độc lập.
