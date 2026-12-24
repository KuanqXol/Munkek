# DESIGN.md — MunKek Sổ Bán Hàng

## 1. Visual Theme & Atmosphere

**Hướng thiết kế**: Web bán hàng hiện đại gọn gàng trên nền sáng giấy ngà ấm, ưu tiên tốc độ ghi đơn và độ tin cậy của sổ sách bán hàng cho chủ shop đa nhóm hàng (Bánh Trung Thu, Hoa, Son và các nhóm tự đặt).

- **Nhận diện thị giác**: Nền giấy ngà trung tính (`#FAF7F2`), thẻ trắng sắc nét (`#FFFFFF`), chữ mực đậm rõ (`#1F1A17`), và một màu nhấn **đỏ mận sâu (`#7A1F38`)** dùng tập trung cho thao tác chính, sản phẩm đang được chọn và tổng tiền thanh toán.
- **Ảnh và minh họa sản phẩm**. Mọi thẻ có cùng khung ảnh 4:3, thu về 8:5 trong cửa sổ thấp. Ảnh tải lên hiển thị trọn khung hình với `object-fit: contain`. Khi thiếu ảnh hoặc ảnh lỗi, dùng một trong bốn hình mặc định **Bánh, Son, Hoa, Khác**. Nhãn nhóm, tên và giá nằm dưới ảnh.
- **Form sản phẩm**. Luôn có năm ô chọn hình. Bốn ô minh họa là Bánh, Son, Hoa, Khác. Ô thứ năm chọn ảnh riêng của sản phẩm. Khi lưu, ảnh riêng được tham chiếu bằng đường dẫn `images/...` trong bản ghi sản phẩm. Chọn lại một ô mặc định sẽ dùng mẫu đó.

---

## 2. Color Palette & Roles

| Vai trò | Token | Giá trị | Mục đích |
|---|---|---|---|
| Nền ứng dụng | `--bg-app` | `#FAF7F2` | Nền giấy ngà ấm, dễ nhìn cả ngày |
| Nền sidebar | `--bg-sidebar` | `#F3EDE4` | Phân tách thanh điều hướng trái |
| Nền thẻ / bảng | `--bg-card` | `#FFFFFF` | Thẻ sản phẩm, giỏ hàng, bảng sổ đơn, biểu đồ |
| Nền phụ / nhóm | `--bg-surface-muted` | `#F6F1EA` | Đầu bảng, đầu khối nhóm ngày, thanh công cụ phụ |
| Chữ chính | `--text-primary` | `#1F1A17` | Tiêu đề, tên sản phẩm, số liệu (độ tương phản > 13:1) |
| Chữ phụ | `--text-secondary` | `#544C46` | Nội dung bảng, nhãn biểu mẫu |
| Chữ mờ | `--text-muted` | `#7A7068` | Chú thích, mã sản phẩm, ngày chưa ghi giờ |
| Nhấn chính (Đỏ mận) | `--primary` | `#7A1F38` | Nút Tạo đơn, thẻ đang chọn, tổng tiền, cột biểu đồ |
| Nhấn hover | `--primary-hover` | `#5F162A` | Trạng thái hover/nhấn |
| Tint nhấn | `--primary-light` | `#FBEFF2` | Vùng tổng tiền, phản hồi món vừa thêm, tab đang chọn |
| Thành công | `--success` | `#1E6B45` | Giảm giá, lưu thành công, lãi dương |
| Cảnh báo | `--warning` | `#A15512` | Lưu ý dữ liệu cọc / hẹn giao |
| Nguy hiểm / Lỗ | `--danger` | `#B4232C` | Nút xóa, thông báo lỗi, giá trị âm |

Nhận diện nhẹ theo nhóm hàng (`.cat-tone-*`): Son (mận), Hoa (hồng đất), Bánh nướng (hổ phách ấm), Bánh dẻo (xanh lá trầm), Vỏ hộp (xanh xám), nhóm khác (trung tính).

---

## 3. Typography Rules

- **Phông chữ**: **Be Vietnam Pro** đóng gói offline (`400 / 500 / 600 / 700`, subset `vietnamese` + `latin` trong `public/fonts/` và [src/styles/fonts.css](file:///D:/clone/Munkek/src/styles/fonts.css)).
- **Thứ bậc cỡ chữ**:
  - Tiêu đề top bar: `17px`, weight `700` (mỗi trang chỉ có **1 tiêu đề duy nhất**, không lặp trong nội dung).
  - Tên sản phẩm trên lưới POS: `14.5px`, weight `700`, tối đa 2 dòng.
  - Giá sản phẩm trên lưới POS: `15.5px`, weight `700`, `tabular-nums`.
  - Nội dung bảng & biểu mẫu: `14px` (cửa sổ hẹp `12.5–13.5px`).
  - Tổng thanh toán giỏ hàng & chỉ số KPI chính: `21px–24px`, weight `700`, `tabular-nums`.
- Mọi giá trị VNĐ dùng `.tabular-num` (`font-variant-numeric: tabular-nums; white-space: nowrap;`) để số tiền dài luôn thẳng cột và không gãy dòng.

---

## 4. Layout, Components & Interactions

- **Tạo đơn (Split-screen POS — tham chiếu Shopify POS & Square)**:
  - Lưới sản phẩm bên trái, mỗi cột từ `190px` ở cửa sổ rộng và `168px` ở cửa sổ hẹp. Giỏ hàng bên phải rộng `376px`, co còn `312px` ở `≤1080px`.
  - Bấm thẻ hoặc nút `+` cạnh giá để thêm vào giỏ. Khi đã chọn, nút thêm chuyển thành bộ chỉnh số lượng `− SL +`.
  - Giỏ trống hiển thị khung hướng dẫn ngắn gọn, không bỏ trống mảng trắng lớn. Món vừa thêm có phản hồi flash màu mận nhạt (`.is-just-added`).
  - Tổng thanh toán và nút **TẠO ĐƠN HÀNG** neo cố định ở chân khung giỏ nên luôn với tới được ở `900 × 600` và khi giỏ dài.
- **Đơn hàng, Sản phẩm, Khách hàng (tham chiếu Carbon Data Table)**:
  - Tìm kiếm, lọc, đặt lại và nút thao tác chính nằm trên cùng một thanh công cụ.
  - Sổ đơn gom nhóm theo ngày bán mới nhất trước; cột tiền căn phải; nút Xem / Sửa / Xóa không tràn ngang ở cả `1280 × 800` và `900 × 600`.
- **Thống kê (tham chiếu Shopify Analytics & ONS)**:
  - 3 chỉ số chính đối soát được (**Giá trị đơn sau giảm**, **Số đơn đã ghi**, **Trung bình mỗi đơn**) + số lượng tách đúng đơn vị.
  - Biểu đồ xu hướng dạng cột từ trục 0 (tự gộp ngày/tuần/tháng, chuyển đổi giữa Giá trị đơn và Số đơn, đi kèm bảng số đọc bằng bàn phím).
  - So sánh nhóm hàng bằng thanh ngang từ trục 0 theo giá trị sau giảm; bảng sản phẩm xếp theo giá trị sau giảm, tổng chi tiết khớp tuyệt đối tổng kỳ.
  - Tiền cọc đã ghi và lợi nhuận gộp (nếu có giá vốn đáng tin) tách riêng vào khối phụ trung thực, không suy diễn thu đủ khi thiếu dữ liệu.
  - Tab **Nhập hàng & tồn kho** bổ sung tối đa 3 chỉ số nổi bật (**Tiền nhập đã ghi**, **Số phiếu nhập**, **Mặt hàng cần nhập — Hiện tại**) cùng danh sách cần nhập có ảnh và nút Nhập thêm.
- **Kho hàng (Tồn kho & Phiếu nhập)**:
  - Một mục **Kho hàng** ngay sau **Sản phẩm** trên sidebar, mở tab **Tồn kho** và tab **Phiếu nhập** cùng một nút chính **Nhập hàng**.
  - Bảng tồn kho hiển thị thumbnail `object-fit: contain` (kèm 4 mẫu mặc định), tên/mã, tồn theo đúng đơn vị hoặc **Chưa theo dõi**, giá nhập gần nhất có giá và thao tác Chi tiết / Nhập thêm.
  - Form tạo/sửa phiếu nhập chạy ngay trong trang (không chồng 2 modal), có ô tìm sản phẩm điều hướng bằng bàn phím, gợi ý giá nhập trước đó chỉ điền khi chọn, ô tồn có sẵn cho hàng chưa theo dõi và chân trang neo cố định tổng tiền cùng nút **Ghi nhận nhập hàng**.
- **Accessibility (WCAG 2.2)**:
  - Trạng thái rỗng, không tìm thấy, đang lưu, lỗi và thành công luôn có cả chữ và màu rõ ràng.
  - Phím `Tab` hiển thị focus ring 2 lớp tương phản cao (`:focus-visible`); `Escape` đóng modal; hỗ trợ bàn phím cho toàn bộ biểu đồ (qua bảng số liệu đi kèm).
