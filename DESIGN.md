# DESIGN.md — MunKek Sổ Bán Hàng

## 1. Visual Theme & Atmosphere

**Hướng thiết kế**: *Modern Boutique Ledger* (Sổ bán hàng hiện đại trên nền giấy ngà ấm).

- **Đối tượng sử dụng**: Chủ shop bán đa nhóm hàng (Bánh Trung Thu, Hoa, Son và các mặt hàng tự thêm), thao tác trực tiếp trên máy tính Windows mỗi ngày để ghi đơn nhanh, tra cứu lịch sử bán và bổ sung thông tin về sau.
- **Cảm giác thị giác**: Gọn gàng, tinh tế, ấm áp và đáng tin cậy như một cuốn sổ bán hàng đặt trên bàn gỗ sáng — đủ nhận diện cửa hàng để thấy thân thiện nhưng tuyệt đối không rườm rà hay rối mắt.
- **Điểm nhấn nhận diện**:
  1. **Cụm giỏ hàng & tổng tiền** ở màn hình Tạo đơn: mặt giấy trắng sắc nét tách biệt khỏi nền giấy ngà, dải đầu bảng và tổng thanh toán nhấn bằng sắc **đỏ mận sâu**.
  2. **Tiêu đề nhóm theo ngày** trong Sổ đơn hàng: mỗi ngày bán được gom thành một khối có ngày, số đơn và tổng giá trị ngày, giúp chủ shop quét lịch sử chỉ trong 1 giây.
  3. **Ảnh sản phẩm & số tiền**: ảnh tỷ lệ đồng nhất (kèm ảnh mặc định trung tính phù hợp bánh, hoa và son), con số VNĐ căn phải, dùng `tabular-nums` để thẳng cột kể cả với giá trị hàng chục triệu đồng.

---

## 2. Color Palette & Roles

Mọi màu được khai báo tập trung qua CSS custom properties trong [src/styles/main.css](file:///D:/clone/Munkek/src/styles/main.css):

| Vai trò | Token | Giá trị | Mục đích sử dụng |
|---|---|---|---|
| **Nền ứng dụng** | `--bg-app` | `#FAF7F2` | Nền giấy ngà ấm dịu mắt khi nhìn lâu |
| **Nền thanh điều hướng** | `--bg-sidebar` | `#F3EDE4` | Tách nhẹ sidebar với vùng làm việc chính |
| **Nền thẻ / sổ** | `--bg-card` | `#FFFFFF` | Thẻ sản phẩm, bảng sổ đơn, hộp giỏ hàng, modal |
| **Nền phụ / hover** | `--bg-surface-muted` | `#F6F1EA` | Ô thông tin phụ, hàng zebra, thanh nhóm ngày |
| **Chữ chính** | `--text-primary` | `#1F1A17` | Tiêu đề, tên sản phẩm, số tiền, nhãn chính (độ tương phản > 13:1 trên nền trắng) |
| **Chữ phụ** | `--text-secondary` | `#544C46` | Nội dung bảng, mô tả, nhãn biểu mẫu |
| **Chữ mờ** | `--text-muted` | `#7A7068` | Chú thích, mã phụ, ngày chưa ghi giờ |
| **Màu nhấn chính (Đỏ mận)** | `--primary` | `#7A1F38` | Nút lưu đơn, trạng thái đang chọn, tổng tiền nổi bật, focus ring |
| **Đỏ mận hover** | `--primary-hover` | `#5F162A` | Trạng thái di chuột / nhấn nút chính |
| **Nền nhấn nhẹ** | `--primary-light` | `#FBEFF2` | Nền badge đang chọn, viền nhấn thẻ đang có trong giỏ |
| **Màu nhấn phụ (Trầm ấm)** | `--accent` | `#A14B23` | Điểm nhấn phụ nhẹ ở biểu đồ/KPI |
| **Đường viền chuẩn** | `--border-color` | `#E6DED3` | Viền thẻ, đường kẻ bảng, ô nhập liệu |
| **Thành công** | `--success` | `#1E6B45` | Tiền đã thu, giảm giá, thông báo lưu thành công |
| **Cảnh báo** | `--warning` | `#A15512` | Khoản còn lại phải thu, đơn hẹn giao gấp |
| **Nguy hiểm / Xóa** | `--danger` | `#B4232C` | Nút xóa đơn, báo lỗi validation |

---

## 3. Typography Rules

- **Phông chữ chính**: **Be Vietnam Pro** (đóng gói offline 400 / 500 / 600 / 700 trong `public/fonts/` và khai báo tại [src/styles/fonts.css](file:///D:/clone/Munkek/src/styles/fonts.css)), fallback `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`.
- **Tối ưu tiếng Việt**: Dấu thanh và chữ ghép tiếng Việt hiển thị sắc nét ngay từ cỡ `12px–13px`.
- **Thứ bậc cỡ chữ**:
  - Tiêu đề trang (top bar / heading): `18px–21px`, weight `700`, letter-spacing `-0.02em`.
  - Tiêu đề khối / nhóm ngày: `14px–15px`, weight `700`.
  - Nội dung chính / ô bảng / tên sản phẩm: `13.5px–14px`, line-height `1.45`.
  - Nhãn phụ / metadata / đơn vị: `12px`, weight `500–600`.
  - Tổng thanh toán giỏ hàng: `22px–24px`, weight `700`, `font-variant-numeric: tabular-nums`.
- **Số tiền VNĐ dài**: Mọi cột tiền và tổng tiền áp dụng `.tabular-num` (`font-variant-numeric: tabular-nums; white-space: nowrap;`) để không vỡ dòng và thẳng hàng dọc.

---

## 4. Layout, Spacing & Responsive Rules

- **Đơn vị khoảng cách**: Hệ 4px (`4 / 8 / 12 / 16 / 20 / 24px`).
- **Khung desktop chuẩn (`1280 × 800`)**:
  - Sidebar trái: `216px` gọn gàng.
  - Top bar: `56px`, giữ 1 tiêu đề duy nhất và 1 nút thao tác ngữ cảnh (không lặp lại nút/tiêu đề trong nội dung trang).
  - Màn hình **Tạo đơn (POS)**: bố cục 2 cột `1fr` (lưới sản phẩm) + `372px` (khung giỏ hàng & tổng tiền cố định trên cùng màn hình).
- **Khung cửa sổ hẹp (tối thiểu `900 × 600` theo `tauri.conf.json`)**:
  - Dưới `1080px`: sidebar thu gọn còn `180px`, panel giỏ hàng thu còn `320px`, lưới sản phẩm tự co về 2 cột cân đối, thẻ sản phẩm giảm chiều cao ảnh để stepper `− / SL / +` **không bao giờ bị cắt dọc** và panel giỏ hàng **không bao giờ tràn mép phải**.
  - Các nút lọc nhóm hàng (`pos-category-pills`) tự xuống dòng (`flex-wrap: wrap`) thay vì tạo thanh cuộn ngang cắt mất chữ.
  - Bảng Sổ đơn gọn 5 cột thiết yếu nên không tràn ngang ở cả `1280 × 800` lẫn `900 × 600`.

---

## 5. Component Styling & Interaction

### Thẻ sản phẩm & Giỏ hàng (Tạo đơn)
- Mỗi thẻ sản phẩm có ảnh tỷ lệ `16 / 10` (`object-fit: cover`), nhãn nhóm hàng góc trên trái gọn gàng, tên tối đa 2 dòng có chiều cao cố định để các hàng thẳng nhau, giá bán kèm `/ đơn vị`, và cụm stepper `− / SL / +` ở chân thẻ.
- Khi sản phẩm đã có trong giỏ: viền đỏ mận `1.5px` + nền tint nhẹ ở thanh stepper để chủ shop nhìn phát biết ngay.
- Khung giỏ hàng bên phải có phần đầu màu giấy ngà nhạt, danh sách món cuộn độc lập, khu vực giảm giá 4 tab (Không giảm / Giảm % / Giảm tiền / Giảm còn) nổi rõ tab đang chọn bằng nền đỏ mận nhẹ + chữ đỏ mận đậm, khối tổng thanh toán nổi bật và nút **TẠO ĐƠN HÀNG** đỏ mận toàn chiều rộng (trạng thái disabled có độ tương phản chữ dễ đọc, không bị mờ trắng trên nền nhạt).

### Bảng Sổ đơn hàng (tham khảo mật độ sạch kiểu Tabler)
- Gom nhóm theo từng ngày bán với thanh đầu khối màu ngà ấm (`--bg-surface-muted`) hiển thị ngày, số đơn và tổng giá trị ngày.
- 5 cột cố định thứ bậc: `Thời gian / Mã` → `Khách hàng` → `Sản phẩm & Số lượng` → `Tổng tiền` (căn phải) → `Thao tác` (`Xem`, `Sửa`, xóa).
- Hover nhẹ cả dòng để mở nhanh Chi tiết đơn; nút `Sửa` và `Xem` luôn nằm trọn trong khung nhìn.

### Nút bấm & Phím Focus (Accessibility)
- Mọi phần tử tương tác (`button`, `input`, `select`, `textarea`, `summary`) đều có trạng thái `:focus-visible` rõ ràng (`outline: 2px solid var(--primary); outline-offset: 2px;`) phục vụ thao tác bàn phím (`Tab` / `Enter` / `Escape`).
- Nút chính (`.btn-primary`): nền `--primary` (`#7A1F38`), chữ trắng, bán kính `8px`, padding đủ lớn để bấm nhanh không trượt.
- Nút phụ (`.btn-secondary`): nền trắng, viền `--border-color`, chữ `--text-primary`, hover chuyển nền ngà ấm.
