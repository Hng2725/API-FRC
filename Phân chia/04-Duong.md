# Dương — kế hoạch hủy/nhận món, đối soát hủy và kiểm thử lỗi

**Goal:** trực tiếp triển khai BR07–BR08, sau đó kiểm chứng độ tin cậy của toàn luồng qua Gateway.

**Architecture:** lifecycle là module bên trong Order, không phải service thứ tư. Dùng cùng Order DB và CatalogClient đã khóa nhưng tách files khỏi placement của Hiếu.

**Tech stack:** theo `../PLAN.md`: TypeScript/Express/pg, Clock/CatalogClient contracts, Vitest/Supertest, Postman/Newman và scripts fault Node.

**Spec:** đọc `../AGENTS.md`, `../PLAN.md`, đặc biệt BR07–BR08, hợp đồng release và lifecycle exports mục 5–6. Đường dẫn bên dưới tính từ BTL_API.

## Điều kiện bắt đầu, trách nhiệm và quyền sửa

- Nhận G1 contracts/common; có thể viết unit/HTTP tests với fake deps ngay. DB integration chờ schema I1; HTTP thực chờ Catalog G2.
- Chủ trì BR07 hủy đúng hạn/hoàn tồn đúng một lần và BR08 nhận đúng trạng thái/khung giờ. Áp dụng BR02 cho cả hai API.
- Sở hữu `services/order/src/modules/lifecycle/`, `services/order/tests/lifecycle/`, `services/order/openapi.lifecycle.yaml`, `postman/`, `tests/integration/`, `tests/faults/` và evidence.
- Không sửa migrations/contracts.ts/app.ts/dispatcher/OpenAPI gốc của Order; Hiếu nhận và tích hợp thay đổi. Không sửa common/Gateway/Compose/root scripts; đề xuất Hưng tích hợp.
- Gateway đã chuyển cho Hưng để Dương đủ thời gian làm nghiệp vụ. Dương không phải người viết thay unit tests của ba thành viên còn lại.

## API và exports

- PUT `/api/v1/orders/{id}/cancellation`: BUYER owner, BR07; 200 CANCELLED hoặc 202 CANCEL_PENDING + Location; lỗi theo PLAN.
- PUT `/api/v1/orders/{id}/pickup`: BUYER owner, BR08; 200 PICKED_UP; trạng thái sai/nhận lại/ngoài giờ bị từ chối.
- Export `createLifecycleRouter(deps: LifecycleDeps): Router` và `reconcileCancellations(deps: LifecycleDeps, limit: number): Promise<void>` để Hiếu nối app/dispatcher.
- deps gồm Pool, CatalogClient và Clock từ contracts đã khóa. Dùng `req.actor.userId`, không nhận buyerId từ body.
- Repository lifecycle được query Order DB vì cùng một service. Không query Catalog DB hoặc viết lại HTTP/retry logic của CatalogClient.

## Task D1 — hủy đơn và BR07

- [x] Viết tests owner sai, state sai, đúng hạn, tại deadline, sau deadline, replay đã hủy và cancellation concurrent.
- [x] Tách router/service/repository trong lifecycle. Mọi truy vấn xác định owner trước khi thay đổi; tài nguyên người khác trả 404.
- [x] Trong transaction/conditional update, chỉ CONFIRMED và `clock.now() < pickupStartAt` chuyển CANCEL_PENDING. Lưu cancellationAcceptedAt trước khi gọi HTTP.
- [x] Không giữ transaction trong HTTP release; CatalogClient.release(orderId) thành công mới đổi CANCEL_PENDING→CANCELLED.
- [x] Unknown/error cấu hình/missing reservation giữ CANCEL_PENDING, log lỗi, trả 202 + Location, không giả vờ đã hoàn tồn.
- [x] Nếu trạng thái đã CANCEL_PENDING, không kiểm lại deadline để bác yêu cầu đã được chấp nhận. Replay CANCELLED trả 200, không phát thêm release không cần thiết.
- [x] Dùng Catalog release idempotent của Lâm; không tự cộng tồn trong Order. Test response release lần đầu bị mất rồi retry vẫn cộng đúng một lần.
- [x] Nếu Catalog release xong nhưng Order persist CANCELLED lỗi, worker replay release và hoàn tất an toàn.
- [x] Commit cancellation sau tests.

## Task D2 — nhận món, đối soát hủy và phối hợp Hiếu

- [x] Viết tests CONFIRMED trong cửa sổ, trước start, đúng start, đúng end, sau end, state CANCEL_PENDING/CANCELLED/PICKED_UP/FAILED, owner sai.
- [x] Pickup bằng conditional update CONFIRMED→PICKED_UP khi `[start,end)`; nhận lại trả 409 CANNOT_PICKUP theo BR08, không chuyển trạng thái thêm.
- [x] Không release allocation sau pickup. Đơn đã nhận không hủy.
- [x] Test hủy/pickup chạy đồng thời, chỉ một thao tác thắng; tuyệt đối không vừa CANCELLED hoàn tồn vừa PICKED_UP.
- [x] Reconciler chỉ đọc CANCEL_PENDING theo batch; replay release, conditional update; không kiểm deadline đã được chấp nhận hoặc sửa PENDING/terminal states.
- [x] Test restart sau khi chấp nhận hủy và sau release commit; worker/request cùng chạy không nhân bản hoàn tồn.
- [x] Giao hai exports cho Hiếu; gửi fragment paths/schema/examples cho OpenAPI lifecycle để Hiếu tích hợp spec chính.
- [x] Chạy cả tests lifecycle và tests Order sau tích hợp; commit phần lifecycle G3b.

## Task D3 — integration/E2E và Postman

- [x] Tạo test runner qua Gateway với data theo runId; dùng buyer/merchant demo hoặc đăng ký mới qua API. Không sửa app cũ và không reset database demo ngầm.
- [x] Kiểm đầy đủ đăng ký/login → merchant tạo/publish offer → buyer đặt → xem đơn → hủy/hoàn tồn; luồng nhận món dùng offer riêng.
- [x] Kiểm merchant có BUYER đặt được; email ngoài trường đặt được; user khác không xem/hủy/nhận đơn.
- [x] Kiểm hai buyer tranh suất cuối; hai requests cùng idempotency key; key cũ khác body.
- [x] E2E nhận món có thể đặt pickupStartAt sau khoảng 20 giây rồi chờ; unit/integration dùng Clock fake. Không thêm API/header chỉnh giờ production.
- [x] Postman collection >=20 requests nghiệp vụ, assertions status/body/code; env baseUrl, tokens và IDs được script lấy từ response. Không đếm health/docs để đủ số.
- [x] Collection có lỗi của từng service: email trùng, giá/thời gian sai, owner/role sai, hết tồn, hủy/nhận sai thời điểm/state. Không phải request nào cũng cần state thành công riêng.
- [x] Dùng Newman chạy collection và lưu exit code/report kỹ thuật. Không đưa accessToken/serviceToken thật vào artifact.
- [x] Gửi Hưng đề xuất scripts root `test:e2e`, `test:postman` và cấu hình test, để Hưng tích hợp.

## Task D4 — hai thí nghiệm lỗi có số liệu

**F1: Catalog ngừng hoạt động trước allocation**

- [x] Tạo offer còn đủ cửa sổ đặt, ghi baseline tồn và latency bình thường.
- [x] Tắt container Catalog của Compose project BTL_API, đặt qua Gateway với key mới.
- [x] Kiểm Order trả 202/PENDING trong thời hạn; không tạo thêm đơn khi retry cùng key.
- [x] Bật Catalog, poll GET đơn, đo thời gian phục hồi tới CONFIRMED; một allocation, tồn giảm đúng quantity.
- [x] Thêm test riêng cutoff đã qua trong lúc down → FAILED OFFER_NOT_AVAILABLE hợp lệ, không CONFIRMED giả.

**F2: commit tồn xong nhưng mất response do chậm**

- [x] Nhờ Hưng tích hợp Compose fault override và Lâm tích hợp delay hook đúng PLAN. Fault flag mặc định tắt.
- [x] Bật FAULT_AFTER_RESERVE_DELAY_MS=3000: delay allocation/replay **sau transaction commit**, không chỉ trước handler.
- [x] Đặt qua Gateway, ghi 202/PENDING, attempts và tồn đã giảm đúng một lần dù Order retry.
- [x] Tắt fault bằng recreate Catalog với volume giữ nguyên, poll Order đến CONFIRMED; retry cùng key vẫn cùng orderId.
- [x] Đo latency, attempt count, state/tồn trước/sau và recoveryMs. Nếu chỉ có response lỗi mà thiếu số liệu thì chưa đạt yêu cầu.

**Triển khai scripts:** Node process spawn Docker Compose theo tên service/project, có timeout, kiểm Engine, finally phục hồi service/fault; không `down -v`, không xóa volume, không tác động container project khác. Gửi Hưng phần root scripts/Compose; bản thân scripts trong tests/faults do Dương sở hữu.

**Evidence:** `tests/evidence/<runId>/` chứa JSON/CSV/log đã lọc secret và các lệnh/exit codes. Mỗi record có scenario, timestamp, requestId, orderId, idempotencyKey, latencyMs, attempts, stateBefore/stateAfter, stockBefore/stockAfter và recoveryMs.

## Review focus

1. Hủy đã chấp nhận trước deadline vẫn hoàn tất sau cutoff khi upstream phục hồi.
2. Hủy/nhận/worker cạnh tranh không đổi trạng thái terminal hoặc hoàn tồn sau pickup.
3. Catalog release commit rồi response mất vẫn chỉ hoàn tồn một lần.
4. Fault delay phải ở sau commit để chứng minh trường hợp không biết kết quả.
5. Bằng chứng không chỉ là ảnh/log thông báo; có số đo trước/sau và không lộ token.

## Xác minh G3b/G4

- [x] Chạy workspace Order typecheck/lint/build/unit/integration cùng Hiếu; không sửa file ngoài quyền để làm tests pass.
- [x] `npm run openapi:check`, `npm run test:e2e`, `npm run test:postman` → exit 0 sau khi Hưng tích hợp root scripts.
- [x] `npm run fault:down`, `npm run fault:delay` → assertions đạt, metrics/evidence có thật; services được phục hồi cuối script.
- [ ] Hưng chạy cuối `npm ci`, typecheck/lint/build/unit/integration, Compose startup từ project độc lập; mỗi owner sửa lỗi phần mình.
- [x] Bàn giao lifecycle API/OpenAPI/tests, collection/env mẫu, scripts lỗi và evidence. Không viết báo cáo học phần/slide/video.
