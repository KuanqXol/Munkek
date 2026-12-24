# MunKek — Sổ Bán Hàng & Kho Hàng Offline

Ứng dụng quản lý bán hàng, danh mục đa nhóm hàng (bánh, hoa, son, nhóm tự đặt), nhập hàng và tồn kho chạy offline trên Windows bằng Tauri 2 (có bản xem trước trình duyệt).

## Cấu trúc dữ liệu & Sao lưu

Thư mục dữ liệu của MunKek lưu đồng bộ các tệp sau:

- `orders.json` — Sổ đơn hàng (kèm mốc tính kho `stockTimestamp` và chế độ `stockMode` cho đơn ghi bổ sung).
- `products.json` — Danh mục sản phẩm và tham chiếu ảnh (`images/...`).
- `customers.json` — Danh sách khách hàng.
- `inventory.json` — Sổ kho hàng có phiên bản schema (`schemaVersion: 1`), gồm cấu hình theo dõi tồn (`trackedProducts`), phiếu nhập (`receipts`) và bản ghi điều chỉnh tồn (`adjustments`).
- `images/` — Ảnh riêng do chủ shop tải lên.

### Công thức tồn kho nguồn

Với từng sản phẩm đã bật theo dõi tồn:

`Tồn hiện tại = Tồn lúc bắt đầu + Tổng lượng từ phiếu nhập hiệu lực + Tổng điều chỉnh có dấu − Tổng lượng từ các đơn được tính tồn`

- Nếu thiếu `inventory.json` khi nâng cấp từ v1.0.1, MunKek khởi chạy ở trạng thái chưa bật theo dõi kho và vẫn đọc đủ dữ liệu cũ.
- Nếu `inventory.json` bị lỗi hoặc có `schemaVersion` mới hơn bản app hỗ trợ, MunKek giữ nguyên tệp gốc không ghi đè và khóa các thao tác làm thay đổi tồn cho tới khi xử lý.

### Sao lưu, khôi phục và chuyển thư mục

- **Sao lưu trọn bộ (khuyên dùng khi đã bật Kho hàng):** Sao chép nguyên thư mục dữ liệu (gồm `orders.json`, `products.json`, `customers.json`, `inventory.json` và `images/`). Trong **Dữ liệu & Cài đặt**, nút **Chuyển & sao chép sang thư mục mới** sẽ sao chép đồng bộ toàn bộ tệp và thư mục `images/`, kiểm tra tính hợp lệ bản đích rồi mới chuyển cấu hình.
- **Sao lưu đơn hàng (JSON):** Chỉ xuất danh sách đơn hàng. Khi vùng dữ liệu đang có theo dõi kho, MunKek **chặn ghi đè đơn hàng** từ file JSON chỉ chứa đơn để tránh lệch sổ tồn. Để xem hoặc phục hồi một file JSON đơn cũ, hãy dùng **Mở thư mục dữ liệu khác** chọn một thư mục dữ liệu trống riêng rồi phục hồi tại đó. Khi chưa bật theo dõi kho, định dạng JSON đơn cũ vẫn tương thích bình thường.
