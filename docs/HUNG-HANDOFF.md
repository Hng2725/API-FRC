# Bàn giao phần Hưng — G1

Trạng thái thực thi và kết quả được cập nhật sau kiểm tra cuối. Kế hoạch gốc vẫn ở PLAN.md và Phân chia/01-Hung.md; không đánh dấu toàn project hoàn thành.

## Phạm vi đã triển khai

- Workspace độc lập @frc/common, @frc/identity, @frc/catalog, @frc/order, @frc/gateway; Node 22.x, strict TypeScript/ESM, lockfile.
- Common: envelope/error/validation/requestId, log JSON, JWT/role guard, Clock, HTTP timeout/retry và shutdown.
- Identity: bốn API, email normalized unique tại PostgreSQL, bcrypt, JWT, migration version/checksum và seed idempotent.
- Gateway: allowlist 14 route nghiệp vụ, JWT, header allowlist, URL từ env, chính sách retry/timeout, Swagger UI và ba specs OpenAPI 3.0.3.
- Catalog/Order: skeleton kiểm DB thật, guards và trả 501 rõ ràng; migrations runner riêng, không có nghiệp vụ giả.
- Order contracts: AllocationInput/Snapshot, BusinessRejection, CatalogClient outcomes, LifecycleDeps/router/reconciler signatures.
- Bốn Dockerfile, ba DB demo/volume riêng, profile ba DB test riêng, một Gateway public :8080.

## Phần chưa thuộc G1

- Catalog offers/reservations, stock transaction, seed offers: Lâm.
- Order placement/queries/worker/client/schema: Hiếu.
- Order lifecycle/cancellation worker: Dương, tích hợp cùng Hiếu.
- Postman, hai thí nghiệm fault có allocation thật, E2E đặt/hủy/nhận: G4 sau khi ba người hoàn thành nghiệp vụ.
- compose.fault-delay.yml là cấu hình chờ dùng, chưa có post-commit fault hook thật.
- Hưng nhận thay đổi tích hợp root/common/Gateway về sau; không tự sửa module đang thuộc owner khác.

## Kết quả đã quan sát trước rà soát cuối

| Kiểm tra | Kết quả |
| --- | --- |
| Typecheck production và tests | Đạt trên Node 22.16.0 |
| Lint | Đạt |
| Build 5 workspaces | Đạt |
| Unit/HTTP policy tests | 31/31 đạt |
| PostgreSQL integration tests | 6/6 đạt, ba DB test riêng |
| OpenAPI | Ba specs 3.0.3 hợp lệ; 4/5/5 operation nghiệp vụ |
| Docker startup | Bốn app và ba database demo healthy |
| HTTP smoke | 16/16 checks qua Gateway đạt |
| Runtime dependency audit | 0 vulnerabilities tại lần kiểm tra 23/11/2026 |

Các kết quả cuối, kiểm tra persistence, code review và hạn chế còn lại được bổ sung dưới đây sau khi chạy. Bằng chứng chi tiết không chứa token/password ở tests/evidence/hung-g1/ (gitignored).

## Quyết định triển khai

- Làm tại Git root BTL_API trên branch feat/hung-foundation theo phạm vi người dùng; không tạo worktree ở thư mục khác.
- Docker dùng Node 22 hiện hành trong nhánh 22.x; source vẫn build/test được trên Node host 22.16.0. Lockfile giữ versions dependencies thực tế.
- Không cài script giả pass cho test:e2e/test:postman/fault:* khi nghiệp vụ của các owner chưa tồn tại. Root đã có test:smoke cho phần Hưng và test:integration cho G1.
- Vitest cần quyền tạo worker/esbuild trên máy đang chạy; sandbox chặn spawn EPERM thì chạy kiểm tra với quyền được công cụ xét duyệt, không sửa code né lỗi môi trường.

## Điểm nhận việc cho thành viên tiếp theo

1. Đọc rules và đúng kế hoạch cá nhân.
2. Chạy npm ci, typecheck/lint/build/unit/openapi:check; có Docker thì chạy integration.
3. Thay skeleton 501 bằng implementation theo ownership. Giữ guard/envelope/health và cập nhật tests skeleton tương ứng; không để test cũ buộc API đã làm vẫn trả 501.
4. Không thay giao diện contracts một phía. Đặc biệt giữ buyerId/quantity/snapshot fields, keys và các terminal/unknown outcome đã chốt.
5. Sau thay đổi, báo đúng cổng đã đạt; G1 không chứng minh BR02–08 hoặc luồng đặt/hủy/nhận đã chạy.
