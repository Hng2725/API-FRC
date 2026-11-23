# Bàn giao phần Hưng — G1

**G1 của Hưng đã đạt kiểm tra ngày 23/11/2026.** Kế hoạch gốc vẫn ở PLAN.md và Phân chia/01-Hung.md; không đánh dấu toàn project hoàn thành. Xác minh tự động: `npm run verify:hung`; bản summary được lưu kèm ở `HUNG-VERIFICATION.json`.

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

## Kết quả xác minh cuối

| Kiểm tra | Kết quả |
| --- | --- |
| Typecheck production và tests | Đạt trên Node 22.16.0 |
| Lint | Đạt |
| Build 5 workspaces | Đạt |
| Unit/HTTP policy tests | 41/41 đạt, gồm regression tests sau review |
| PostgreSQL integration tests | 6/6 đạt, ba DB test riêng |
| OpenAPI | Ba specs 3.0.3 hợp lệ; 4/5/5 operation nghiệp vụ |
| Docker startup | Bốn app và ba database demo healthy |
| HTTP smoke | 16/16 checks qua Gateway đạt |
| Restart Identity | Password, user ID và displayName còn nguyên; migration/seed không reset |
| Runtime dependency audit | 0 vulnerabilities tại lần kiểm tra 23/11/2026 |

Lượt cuối chạy lại từ npm ci và build images của mã đã sửa. Cả 15 bước có exit code 0. Ba DB test đã dừng, bảy containers demo vẫn đang chạy; chỉ Gateway public ở 127.0.0.1:8080. Bằng chứng chi tiết không chứa token/password ở tests/evidence/hung-g1/ (gitignored); summary không chứa secret được lưu trong docs để mang theo Git.

## Review độc lập và các sửa chữa

Review đọc mã tại 60604ca phát hiện các điểm sau; đã xử lý trong một lượt và xác minh lại, không ghi nhận là reviewer đã tái phê duyệt:

1. Gateway có thể lấy origin từ absolute-form request: tái hiện bằng raw HTTP (200 sai trước sửa), sau sửa trả 400 và không gọi host ngoài; chặn cả dot-path bị canonicalize sang route khác.
2. Gateway chấp nhận JSON ngoài envelope: nay kiểm success/error theo status và requestId phải khớp; malformed/null/ID lệch/sai loại response đều 503 UPSTREAM_INVALID_RESPONSE. Không thêm luật nghiệp vụ vào Gateway.
3. Startup nuốt mất nguyên nhân: nay log phase, mã SQLSTATE/network an toàn và lý do whitelist như tên biến thiếu hoặc migration đổi checksum; tests chứng minh không lộ password/connection string.
4. Image build phụ thuộc mã các service khác: mỗi Dockerfile nay chỉ build common và workspace đích; root build vẫn kiểm toàn bộ.
5. Tests expiry/audience trước đó thiếu iat: đã assertion chính xác claim lỗi, quan sát RED do iat, sau đó sửa fixture hợp lệ để kiểm đúng exp/aud và GREEN.

Quyết định review: coi build độc lập và test JWT đúng nguyên nhân là cần sửa trước bàn giao vì tác động trực tiếp tới thành viên làm song song và bảo vệ auth. Chi phí là thêm kiểm chứng build/tests; không thêm tính năng sản phẩm. Không còn finding nào bị để lại từ lượt review này.

## Quyết định triển khai

- Làm tại Git root BTL_API trên branch feat/hung-foundation theo phạm vi người dùng; không tạo worktree ở thư mục khác.
- Docker dùng Node 22 hiện hành trong nhánh 22.x; source vẫn build/test được trên Node host 22.16.0. Lockfile giữ versions dependencies thực tế.
- Không cài script giả pass cho test:e2e/test:postman/fault:* khi nghiệp vụ của các owner chưa tồn tại. Root đã có test:smoke cho phần Hưng và test:integration cho G1.
- Giữ branch feat/hung-foundation tại chính BTL_API theo yêu cầu; repo mới không có base branch/remote để merge hoặc mở PR.
- Vitest cần quyền tạo worker/esbuild trên máy đang chạy; sandbox chặn spawn EPERM thì chạy kiểm tra với quyền được công cụ xét duyệt, không sửa code né lỗi môi trường.

## Điểm nhận việc cho thành viên tiếp theo

1. Đọc rules và đúng kế hoạch cá nhân.
2. Chạy npm ci, typecheck/lint/build/unit/openapi:check; có Docker thì chạy integration.
3. Thay skeleton 501 bằng implementation theo ownership. Giữ guard/envelope/health và cập nhật tests skeleton tương ứng; không để test cũ buộc API đã làm vẫn trả 501.
4. Không thay giao diện contracts một phía. Đặc biệt giữ buyerId/quantity/snapshot fields, keys và các terminal/unknown outcome đã chốt.
5. Sau thay đổi, báo đúng cổng đã đạt; G1 không chứng minh BR02–08 hoặc luồng đặt/hủy/nhận đã chạy.
