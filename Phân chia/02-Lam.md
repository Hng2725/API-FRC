# Lâm — kế hoạch Catalog, offer và tồn kho

**Goal:** hoàn thiện Catalog với offer thật và API cấp/hoàn tồn nguyên tử cho Order.

**Architecture:** Catalog sở hữu offers/reservations trong database riêng. Chỉ Order gọi internal reservation; không ai truy cập Catalog DB từ service khác.

**Tech stack:** theo `../PLAN.md`; dùng pg/SQL transaction và schema validation, không cần ORM.

**Spec:** đọc `../AGENTS.md`, `../PLAN.md`, nhất là BR02–BR06 và hợp đồng mục 5. Đường dẫn bên dưới tính từ BTL_API.

## Điều kiện bắt đầu, trách nhiệm và quyền sửa

- Nhận G1 của Hưng: health/DB/skeleton/common/fixtures/OpenAPI/contracts đã có.
- Chủ trì BR02, BR03, BR04. Cài kiểm BR05 và SQL của BR06 để Hiếu hoàn thành luồng đặt; cài release để Dương hoàn thành BR07.
- Sở hữu `services/catalog/` sau G1: source, migrations, seed, tests, OpenAPI. Không sửa Order, Identity, Gateway, common hoặc root scripts/Compose.
- Nếu cần đổi snapshot/code/status, đề xuất qua hợp đồng chung trước; Hiếu/Dương phải nhận cùng thay đổi.

## API cung cấp

Public qua `/api/v1`:

1. GET `/offers`: phân trang, chỉ PUBLISHED.
2. GET `/offers/{id}`: PUBLISHED hoặc 404; không lộ draft.
3. POST `/offers`: MERCHANT, owner từ token, tạo DRAFT.
4. PATCH `/offers/{id}`: owner, chỉ DRAFT, không mass assignment remainingQuantity/merchantId/status.
5. PUT `/offers/{id}/publication`: owner, publish mới trước pickupStartAt; replay PUBLISHED trả cùng tài nguyên.

Internal, service token:

1. PUT `/internal/reservations/{orderId}` nhận `{offerId,buyerId,quantity}`, trả snapshot hoặc business rejection đã chốt.
2. PUT `/internal/reservations/{orderId}/release` trả `{orderId,state:"RELEASED"}` cả lần đầu và replay.

Chi tiết input/status/code/snapshot theo PLAN mục 4–5; không tự đổi `remainingQuantity`, `pickupStartAt` hoặc envelope.

## Task L1 — schema và offer CRUD có giới hạn

- [ ] Viết tests giá, thứ tự thời gian, role/owner, draft visibility và published immutable trước khi viết xử lý.
- [ ] Migration offers/reservations, FK nội bộ phù hợp với rejected request không tồn tại offer, constraints tiền/số lượng/unique orderId.
- [ ] Repository dùng parameterized SQL; không nối trực tiếp dữ liệu người dùng vào query.
- [ ] Cài BR03: giá nguyên dương, thấp hơn giá gốc, giới hạn số an toàn; sai semantic trả 422 INVALID_PRICE.
- [ ] Cài BR04 và validate timestamp; thứ tự sai trả 422 INVALID_OFFER_WINDOW.
- [ ] POST owner từ JWT; input chỉ các field được PLAN cho phép; totalQuantity nguyên dương.
- [ ] PATCH draft bằng lock/conditional update để không chạy đồng thời xuyên trạng thái publish. Thay quantity draft phải cập nhật total/remaining nhất quán.
- [ ] Publish kiểm owner và state, validates offer, từ chối publish mới đã đến pickupStartAt. Publish trùng không tạo tài nguyên mới.
- [ ] GET public chỉ PUBLISHED; hết tồn/qua giờ vẫn có thể xem, không có nghĩa được đặt. Phân trang theo chuẩn chung.
- [ ] Seed local dùng UUID merchants từ fixture; không gọi DB Identity. Chỉ seed mới, không reset offer đã có.
- [ ] Chạy tests và commit nhóm offer.

## Task L2 — cấp tồn và replay

- [ ] Viết integration tests trên PostgreSQL thật cho hai orderIds tranh suất cuối và hai requests đồng thời cùng orderId.
- [ ] Check internal token và payload schema trước nghiệp vụ. Sai token trả 401/403, không ghi business rejection giả.
- [ ] Dựng fingerprint ổn định theo offerId/buyerId/quantity; orderId cũ khác fingerprint → 409 RESERVATION_PAYLOAD_MISMATCH, giữ nguyên tồn.
- [ ] Allocation lần đầu kiểm offer tồn tại, PUBLISHED, saleStartAt <= now < pickupStartAt; kiểm quantity/tổng tiền an toàn.
- [ ] Trong transaction, cập nhật có điều kiện remainingQuantity >= quantity và ghi reservation ALLOCATED với snapshot. Không dùng read-then-decrement ngoài transaction.
- [ ] Nếu gặp unique conflict do request cùng orderId, rollback toàn bộ lần thua và đọc reservation đã commit; không trừ thêm.
- [ ] Lưu terminal business rejection và response tương ứng để replay cùng orderId ổn định. Không persist ALLOCATED khi SQL tồn thất bại.
- [ ] Replay ALLOCATED trả đúng snapshot cũ kể cả offer đã hết giờ hoặc remaining về 0. Không kiểm lại BR05 cho allocation đã thành công.
- [ ] Replay RELEASED trả RESERVATION_RELEASED, không cấp lại tồn.
- [ ] Mô phỏng lỗi trong transaction: toàn bộ tồn/reservation rollback, không có trạng thái nửa chừng.
- [ ] Cập nhật OpenAPI internal và fixtures response cho Hiếu/Dương; commit allocation.

## Task L3 — release cho Dương và fault hook

- [ ] Viết tests release trùng tuần tự/đồng thời, release không tồn tại, release ALLOCATED và replay sau cutoff.
- [ ] Trong transaction khóa reservation, chỉ ALLOCATED→RELEASED mới được cộng quantity về offer; response replay 200 không cộng tiếp.
- [ ] Không kiểm deadline tại release: Order đã chấp nhận yêu cầu hủy hợp lệ trước khi gọi. Release được tiếp tục sau thời hạn khi phục hồi lỗi.
- [ ] Không expire reservation bằng cron/TTL; pickup không release allocation.
- [ ] Bổ sung fault hook theo cấu hình Hưng thống nhất: FAULT_AFTER_RESERVE_DELAY_MS mặc định 0; delay **sau commit** và trước response cho allocation/replay.
- [ ] Hook không có route bật tắt public, không giữ DB transaction trong thời gian delay. Dương điều khiển bằng Compose override.
- [ ] Commit release/fault support; bàn giao G2.

## Review focus

1. Concurrent allocation cùng orderId có unique constraint nhưng vẫn bị trừ hai lần nếu không rollback request thua.
2. Read-check-update tồn tách rời có thể bán vượt khi hai buyer tranh một suất.
3. Replay thành công sau cutoff phải trả snapshot cũ, không đổi thành OFFER_NOT_AVAILABLE.
4. Release replay/worker trùng chỉ cộng tồn một lần, kể cả response lần đầu bị mất.
5. Offer bị merchant khác truy cập để sửa/publish phải 404; JWT MERCHANT không tự cho quyền mọi offer.

## Xác minh và G2

- [ ] Unit và integration HTTP cho đủ endpoint/error của Catalog.
- [ ] PostgreSQL thật chứng minh remaining không âm, một suất cuối chỉ một allocation thành công, không nhân bản reservation.
- [ ] Schema OpenAPI kiểm được cả public/internal responses; health có server override đúng.
- [ ] Dùng scripts theo workspace @frc/catalog do Hưng dựng: `npm run typecheck --workspace @frc/catalog`, `npm run lint --workspace @frc/catalog`, `npm run build --workspace @frc/catalog`, `npm run test:unit --workspace @frc/catalog`, `npm run test:integration --workspace @frc/catalog`.
- [ ] `npm run openapi:check` đạt; gửi Hưng đề xuất package changes nếu cần, không sửa root trực tiếp.
- [ ] Bàn giao migration/seed, OpenAPI và ví dụ ALLOCATED/REJECTED/RELEASED/error; lưu kết quả lệnh. Không tuyên bố toàn bộ Order đã đạt vì Catalog đạt.
