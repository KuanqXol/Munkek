import { orderService } from '../services/orderService.ts';
import { productService } from '../services/productService.ts';
import { customerService } from '../services/customerService.ts';
import { inventoryService } from '../services/inventoryService.ts';
import { InsufficientStockError } from '../models/Inventory.ts';
import {
  type Order,
  type OrderItem,
  type DiscountType,
  type OrderStockMode,
  calculateOrderDiscountAndTotal,
  isUnnamedCustomer,
  normalizeDiscountType,
} from '../models/Order.ts';
import {
  type Product,
  getProductCategoryLabel,
  getProductUnitLabel,
} from '../models/Product.ts';
import type { Customer } from '../models/Customer.ts';
import {
  getTodayString,
  formatCurrency,
  formatDateTime,
  splitSoldDateTime,
  escapeHtml,
} from '../utils/formatters.ts';
import { validateOrderForm, type OrderFormData } from '../utils/validators.ts';
import { showConfirmModal } from '../components/ConfirmModal.ts';
import { toast } from '../components/Toast.ts';
import { icons } from '../utils/icons.ts';

export class OrderFormPage {
  private container: HTMLElement;
  private onNavigate: (page: string, param?: string) => void;
  private editOrderId?: string;
  private existingOrder?: Order;

  private availableProducts: Product[] = [];
  private distinctProductNames: string[] = [];
  private cartItems: OrderItem[] = [];
  private discountType: 'none' | 'percent' | 'fixed' | 'final' = 'none';
  private discountValue = 0;
  private discountNote = '';
  private depositInputValue = '';
  private selectedCustomerId?: string;
  private excludeFromStock = false;
  private isDirty = false;
  private isSubmitting = false;
  private boundOutsideClick?: (e: MouseEvent) => void;

  constructor(
    container: HTMLElement,
    onNavigate: (page: string, param?: string) => void,
    editOrderId?: string
  ) {
    this.container = container;
    this.onNavigate = onNavigate;
    this.editOrderId = editOrderId;
  }

  public async render(): Promise<void> {
    await inventoryService.init();
    this.availableProducts = await productService.getAllProducts();
    const allOrders = await orderService.getAllOrders();

    const nameSet = new Set<string>();
    this.availableProducts.forEach((p) => nameSet.add(p.name));
    allOrders.forEach((o) => {
      if (o.items) o.items.forEach((it) => nameSet.add(it.productName));
      else if (o.productName) nameSet.add(o.productName);
    });
    this.distinctProductNames = Array.from(nameSet);

    if (this.editOrderId) {
      this.existingOrder = await orderService.getOrderById(this.editOrderId);
      if (!this.existingOrder) {
        toast.show('Lỗi', `Không tìm thấy đơn hàng mã ${this.editOrderId}`, 'error');
        this.onNavigate('orders');
        return;
      }
      this.cartItems = (this.existingOrder.items || []).map((it) => {
        const price = it.unitPrice ?? it.customPrice ?? it.originalPrice ?? 0;
        return {
          ...it,
          unitPrice: price,
          originalPrice: it.originalPrice ?? price,
          lineTotal: (it.quantity || 1) * price,
        };
      });
      this.discountType = normalizeDiscountType(this.existingOrder.discountType);
      this.discountValue = this.existingOrder.discountValue || 0;
      this.discountNote = (this.existingOrder.discountNote as string) || '';
      this.depositInputValue =
        this.existingOrder.deposit !== undefined ? String(this.existingOrder.deposit) : '';
      this.selectedCustomerId = this.existingOrder.customerId;
    } else if (this.cartItems.length === 0) {
      const first = this.availableProducts[0];
      const price = first ? first.unitPrice : 0;
      this.cartItems.push({
        productId: first ? first.id : undefined,
        productName: first ? first.name : '',
        productCategory: first ? getProductCategoryLabel(first) : undefined,
        unit: first ? getProductUnitLabel(first) || undefined : undefined,
        quantity: 1,
        unitPrice: price,
        lineTotal: price,
        originalPrice: price,
      });
    }

    this.renderForm();
  }

  private renderForm(): void {
    const isEdit = !!this.existingOrder;
    const today = getTodayString();

    const rawName = this.existingOrder?.customer?.name || this.existingOrder?.customerName || '';
    const customerName = isUnnamedCustomer(rawName) ? '' : rawName;
    const phone = this.existingOrder?.customer?.phone || this.existingOrder?.phone || '';
    const address = this.existingOrder?.customer?.address || this.existingOrder?.address || '';

    const soldSplit = this.existingOrder
      ? splitSoldDateTime(this.existingOrder.soldAt, this.existingOrder.orderDate)
      : { date: today, time: this.getCurrentHHmm(), hasTime: true };

    const deliveryDate = this.existingOrder?.deliveryDate || '';
    const status = this.existingOrder?.status || '';
    const note = this.existingOrder?.note || '';

    const hasLegacyExtra = Boolean(deliveryDate || status || this.depositInputValue !== '' || this.excludeFromStock);
    const stockImpactBanner = this.renderOrderStockImpactBanner();

    this.container.innerHTML = `
      <div class="order-form-container">
        <!-- Top bar: Back & Heading -->
        <div class="order-form-header">
          <div style="display: flex; align-items: center; gap: 12px;">
            <button class="btn btn-secondary btn-sm" id="form-btn-back" type="button">
              ← Quay lại Sổ đơn
            </button>
            <div>
              <h2 class="page-heading" style="font-size: 20px;">
                ${isEdit ? `Chỉnh sửa đơn ${escapeHtml(this.existingOrder?.id)}` : 'Ghi nhận đơn hàng mới'}
              </h2>
              <p class="page-subheading">
                ${
                  isEdit && this.existingOrder?.createdAt
                    ? `Tạo bản ghi lúc: ${escapeHtml(formatDateTime(this.existingOrder.createdAt))} (giữ nguyên khi sửa thời điểm bán)`
                    : 'Bổ sung hoặc chỉnh sửa thông tin giao dịch linh hoạt'
                }
              </p>
            </div>
          </div>
        </div>

        <datalist id="product-name-suggestions">
          ${this.distinctProductNames.map((name) => `<option value="${escapeHtml(name)}"></option>`).join('')}
        </datalist>

        <form id="order-form" novalidate>
          ${stockImpactBanner}
          <!-- Section 1: Sale Time & Customer (Optional) -->
          <div class="card order-form-card">
            <div class="form-card-title">
              <span class="form-card-icon">${icons.calendar}</span>
              <h3>Thời điểm bán & Người mua</h3>
            </div>

            <div class="form-grid-3" style="margin-bottom: 14px;">
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="orderDate">Ngày bán <span class="required">*</span></label>
                <input
                  type="date"
                  id="orderDate"
                  name="orderDate"
                  class="form-control"
                  value="${escapeHtml(soldSplit.date || today)}"
                />
                <div class="form-error" id="err-orderDate"></div>
              </div>

              <div class="form-group" style="margin-bottom: 0;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                  <label class="form-label" for="soldTime" style="margin-bottom: 0;">Giờ bán (tùy chọn)</label>
                  <button type="button" class="link-btn-sm" id="btn-fill-now-time">Lấy giờ hiện tại</button>
                </div>
                <input
                  type="time"
                  id="soldTime"
                  name="soldTime"
                  class="form-control"
                  value="${escapeHtml(soldSplit.time)}"
                />
                ${
                  isEdit && !soldSplit.hasTime
                    ? `<div class="field-hint">Đơn cũ chưa ghi giờ — để trống nếu muốn giữ nguyên.</div>`
                    : ''
                }
              </div>

              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="customerName">Tên khách hàng (tùy chọn)</label>
                <div class="autocomplete-wrap" style="position: relative;">
                  <input
                    type="text"
                    id="customerName"
                    name="customerName"
                    class="form-control"
                    placeholder="Để trống nếu chưa ghi tên khách..."
                    value="${escapeHtml(customerName)}"
                    autocomplete="off"
                  />
                  <div class="autocomplete-dropdown" id="edit-customer-dropdown" style="display: none;"></div>
                </div>
              </div>
            </div>

            <div class="form-grid-2">
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="phone">Số điện thoại (tùy chọn)</label>
                <input
                  type="tel"
                  id="phone"
                  name="phone"
                  class="form-control"
                  placeholder="VD: 0912 345 678"
                  value="${escapeHtml(phone)}"
                />
              </div>

              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="address">Địa chỉ / Điểm nhận (tùy chọn)</label>
                <input
                  type="text"
                  id="address"
                  name="address"
                  class="form-control"
                  placeholder="VD: Lấy tại shop, giao tới..."
                  value="${escapeHtml(address)}"
                />
              </div>
            </div>
          </div>

          <!-- Section 2: Products in Order -->
          <div class="card order-form-card">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px;">
              <div class="form-card-title" style="margin-bottom: 0;">
                <span class="form-card-icon">${icons.orders}</span>
                <h3>Danh sách sản phẩm</h3>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-add-item-row">
                ${icons.plus} <span>Thêm sản phẩm</span>
              </button>
            </div>

            <div id="cart-items-container"></div>
            <div class="form-error" id="err-items" style="margin-top: 8px;"></div>
            <div id="order-form-stock-shortcut" style="margin-top: 8px;"></div>
          </div>

          <!-- Section 3: Discount & Summary -->
          <div class="card order-form-card">
            <div class="form-card-title">
              <span class="form-card-icon">${icons.cash}</span>
              <h3>Giảm giá & Tổng thanh toán</h3>
            </div>

            <div class="form-grid-2">
              <div>
                <label class="form-label">Hình thức giảm giá</label>
                <div class="discount-radio-list">
                  <label class="discount-radio-item">
                    <input type="radio" name="discountRadio" value="none" ${this.discountType === 'none' ? 'checked' : ''} />
                    <span>Không giảm giá</span>
                  </label>
                  <label class="discount-radio-item">
                    <input type="radio" name="discountRadio" value="percent" ${this.discountType === 'percent' ? 'checked' : ''} />
                    <span>Giảm theo phần trăm (%)</span>
                  </label>
                  <label class="discount-radio-item">
                    <input type="radio" name="discountRadio" value="fixed" ${this.discountType === 'fixed' ? 'checked' : ''} />
                    <span>Giảm một số tiền (VNĐ)</span>
                  </label>
                  <label class="discount-radio-item">
                    <input type="radio" name="discountRadio" value="final" ${this.discountType === 'final' ? 'checked' : ''} />
                    <span>Nhập giá chốt thỏa thuận (VNĐ)</span>
                  </label>
                </div>

                <div id="discount-inputs-wrap" style="display: ${this.discountType === 'none' ? 'none' : 'block'}; margin-top: 12px;">
                  <div class="form-group" style="margin-bottom: 10px;">
                    <label class="form-label" id="discount-value-label">${this.getDiscountValueLabel()}</label>
                    <input
                      type="number"
                      id="discountValue"
                      class="form-control"
                      min="0"
                      value="${this.discountValue || 0}"
                    />
                    <div class="form-error" id="err-discountValue"></div>
                  </div>
                  <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label" for="discountNote">Lý do giảm giá (tùy chọn)</label>
                    <input
                      type="text"
                      id="discountNote"
                      class="form-control"
                      placeholder="VD: Khách quen, bớt tiền lẻ..."
                      value="${escapeHtml(this.discountNote)}"
                    />
                  </div>
                </div>
              </div>

              <div class="order-summary-box">
                <div class="detail-finance-row">
                  <span style="color: var(--text-muted);">Tạm tính:</span>
                  <strong id="summary-subtotal" class="tabular-num">0 ₫</strong>
                </div>
                <div class="detail-finance-row" style="color: var(--success);" id="summary-discount-row">
                  <span>Tiền giảm:</span>
                  <strong id="summary-discount" class="tabular-num">-0 ₫</strong>
                </div>
                <div class="detail-finance-total">
                  <span>Tổng thanh toán:</span>
                  <span id="summary-total" class="tabular-num" style="color: var(--primary);">0 ₫</span>
                </div>
                <div class="form-group" style="margin-top: 14px; margin-bottom: 0;">
                  <label class="form-label" for="note">Ghi chú đơn hàng (tùy chọn)</label>
                  <textarea
                    id="note"
                    name="note"
                    class="form-control"
                    rows="3"
                    placeholder="VD: Gói giấy lụa kem, thiệp chúc mừng, khách lấy buổi chiều..."
                  >${escapeHtml(note)}</textarea>
                </div>
              </div>
            </div>
          </div>

          <!-- Section 4: Optional Legacy/Delivery Tracking -->
          <div class="card order-form-card">
            <details class="extra-fields-details" ${hasLegacyExtra ? 'open' : ''}>
              <summary>Thông tin bổ sung (tiền cọc, ngày hẹn giao, tình trạng giao nhận)</summary>

              <div class="form-grid-3" style="margin-top: 14px;">
                <div class="form-group" style="margin-bottom: 0;">
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                    <label class="form-label" for="deposit" style="margin-bottom: 0;">Tiền đã thu / cọc</label>
                    <div style="display: flex; gap: 4px;">
                      <button type="button" class="btn btn-secondary btn-sm" id="btn-quick-dep-0" style="padding: 2px 6px; font-size: 11px;">0đ</button>
                      <button type="button" class="btn btn-secondary btn-sm" id="btn-quick-dep-50" style="padding: 2px 6px; font-size: 11px;">50%</button>
                      <button type="button" class="btn btn-secondary btn-sm" id="btn-quick-dep-full" style="padding: 2px 6px; font-size: 11px;">Đủ</button>
                    </div>
                  </div>
                  <input
                    type="number"
                    id="deposit"
                    name="deposit"
                    class="form-control"
                    min="0"
                    step="1000"
                    placeholder="Để trống nếu đã thu đủ"
                    value="${escapeHtml(this.depositInputValue)}"
                  />
                  <div class="form-error" id="err-deposit"></div>
                </div>

                <div class="form-group" style="margin-bottom: 0;">
                  <label class="form-label" for="deliveryDate">Ngày hẹn giao (tùy chọn)</label>
                  <input
                    type="date"
                    id="deliveryDate"
                    name="deliveryDate"
                    class="form-control"
                    value="${escapeHtml(deliveryDate)}"
                  />
                  <div class="form-error" id="err-deliveryDate"></div>
                </div>

                <div class="form-group" style="margin-bottom: 0;">
                  <label class="form-label" for="status">Tình trạng (tùy chọn)</label>
                  <select id="status" name="status" class="filter-select">
                    <option value="" ${status === '' ? 'selected' : ''}>Mặc định (Đã ghi bán)</option>
                    <option value="pending" ${status === 'pending' ? 'selected' : ''}>Chờ giao / Đặt trước</option>
                    <option value="preparing" ${status === 'preparing' ? 'selected' : ''}>Đang chuẩn bị</option>
                    <option value="completed" ${status === 'completed' ? 'selected' : ''}>Hoàn tất</option>
                    <option value="cancelled" ${status === 'cancelled' ? 'selected' : ''}>Đã hủy</option>
                  </select>
                </div>
              </div>

              <div class="remaining-preview-bar" id="extra-remaining-bar" style="display: none;">
                <span>Số tiền còn lại phải thu:</span>
                <strong id="summary-remaining" class="tabular-num">0 ₫</strong>
              </div>

              ${
                !isEdit
                  ? `
                <label class="pos-stock-mode-check" style="margin-top: 12px;">
                  <input type="checkbox" id="order-check-exclude-stock" ${this.excludeFromStock ? 'checked' : ''} />
                  <span>
                    <strong>Ghi bổ sung đơn cũ đã tính vào tồn</strong>
                    <span class="pos-stock-mode-hint">Đơn vẫn vào sổ bán theo ngày bán, không trừ tồn kho lần nữa.</span>
                  </span>
                </label>
              `
                  : ''
              }
            </details>
          </div>

          <!-- Bottom Action Buttons -->
          <div style="display: flex; justify-content: flex-end; gap: 12px;">
            <button type="button" class="btn btn-secondary" id="form-btn-cancel">
              Hủy bỏ
            </button>
            <button type="submit" class="btn btn-primary btn-lg" id="form-btn-submit" ${inventoryService.isCorrupted() ? 'disabled' : ''}>
              ${icons.check} <span>${isEdit ? 'Lưu thay đổi' : 'Lưu đơn hàng'}</span>
            </button>
          </div>
        </form>
      </div>
    `;

    this.renderCartRows();
    this.updateCalculationSummary();
    this.attachEvents();
  }

  private renderOrderStockImpactBanner(): string {
    if (inventoryService.isCorrupted()) {
      return `
        <div class="inventory-alert-banner is-error" role="alert" style="margin-bottom: 14px;">
          <strong>Dữ liệu kho đang bị lỗi:</strong> Hệ thống tạm khóa lưu/sửa đơn để tránh lệch tồn kho.
        </div>
      `;
    }
    if (!this.existingOrder) return '';
    const order = this.existingOrder;
    let text = '';
    if (order.status === 'cancelled') {
      text = 'Đơn này đang ở trạng thái Đã hủy (không trừ tồn). Nếu chuyển lại sang hiệu lực, hệ thống sẽ kiểm tra và trừ tồn theo số lượng hiện tại.';
    } else if (order.stockMode === 'excluded_opening') {
      text = 'Đơn ghi bổ sung đã tính vào tồn — không trừ tồn kho khi lưu hoặc sửa số lượng.';
    } else if (!order.stockTimestamp) {
      text = 'Đơn cũ ghi trước khi bật theo dõi kho — giữ nguyên doanh số và không trừ vào tồn bắt đầu.';
    } else {
      text = 'Đơn có tham gia tính tồn kho cho các sản phẩm đã theo dõi tại thời điểm tạo đơn. Khi sửa số lượng, tồn kho sẽ tự động cộng/trừ đúng phần chênh lệch.';
    }
    return `
      <div class="inventory-info-strip" style="margin-bottom: 14px;">
        <strong>Tác động kho:</strong> ${escapeHtml(text)}
      </div>
    `;
  }

  private getCurrentHHmm(): string {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  private getDiscountValueLabel(): string {
    if (this.discountType === 'percent') return 'Tỷ lệ giảm (%)';
    if (this.discountType === 'fixed') return 'Số tiền giảm trực tiếp (VNĐ)';
    if (this.discountType === 'final') return 'Giá chốt thỏa thuận (VNĐ)';
    return 'Giá trị giảm';
  }

  private renderCartRows(): void {
    const container = this.container.querySelector('#cart-items-container');
    if (!container) return;

    container.innerHTML = this.cartItems
      .map((item, index) => {
        const price = item.unitPrice ?? item.customPrice ?? item.originalPrice ?? 0;
        const lineTotal = (item.quantity || 1) * price;

        return `
        <div class="edit-cart-row" data-index="${index}">
          <div class="edit-cart-name">
            <label class="mini-field-label">TÊN SẢN PHẨM</label>
            <input
              type="text"
              class="form-control item-name-input"
              data-index="${index}"
              list="product-name-suggestions"
              placeholder="Chọn hoặc gõ tên sản phẩm..."
              value="${escapeHtml(item.productName)}"
            />
          </div>

          <div class="edit-cart-unit">
            <label class="mini-field-label">ĐƠN VỊ</label>
            <input
              type="text"
              class="form-control item-unit-input"
              data-index="${index}"
              placeholder="cái, bó, thỏi..."
              value="${escapeHtml(item.unit || '')}"
            />
          </div>

          <div class="edit-cart-qty">
            <label class="mini-field-label">SỐ LƯỢNG</label>
            <input
              type="number"
              class="form-control item-qty-input"
              data-index="${index}"
              min="1"
              value="${item.quantity || 1}"
              style="text-align: center;"
            />
          </div>

          <div class="edit-cart-price">
            <label class="mini-field-label">ĐƠN GIÁ BÁN (VNĐ)</label>
            <input
              type="number"
              class="form-control item-price-input"
              data-index="${index}"
              min="0"
              step="1000"
              placeholder="0"
              value="${price}"
            />
          </div>

          <div class="edit-cart-total">
            <label class="mini-field-label" style="text-align: right;">THÀNH TIỀN</label>
            <div class="edit-line-total tabular-num" data-line-total-index="${index}">
              ${formatCurrency(lineTotal)}
            </div>
          </div>

          <div class="edit-cart-del">
            <button
              type="button"
              class="btn btn-secondary btn-sm btn-remove-item"
              data-index="${index}"
              title="Xóa dòng này"
              aria-label="Xóa dòng sản phẩm"
              ${this.cartItems.length <= 1 ? 'disabled' : ''}
            >
              ${icons.close}
            </button>
          </div>
        </div>
      `;
      })
      .join('');

    this.attachCartEvents();
  }

  private attachCartEvents(): void {
    const container = this.container.querySelector('#cart-items-container');
    if (!container) return;

    container.querySelectorAll('.item-name-input').forEach((input) => {
      input.addEventListener('change', (e) => {
        this.isDirty = true;
        const idx = parseInt((e.target as HTMLElement).getAttribute('data-index') || '0', 10);
        const name = (e.target as HTMLInputElement).value.trim();
        this.cartItems[idx].productName = name;

        const matched = this.availableProducts.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (matched) {
          const changedProduct = this.cartItems[idx].productId !== matched.id;
          this.cartItems[idx].productId = matched.id;
          this.cartItems[idx].productCategory = getProductCategoryLabel(matched);
          if (changedProduct || !this.cartItems[idx].unit) {
            this.cartItems[idx].unit = getProductUnitLabel(matched) || undefined;
          }
          if (changedProduct) {
            this.cartItems[idx].costPrice = matched.costPrice;
          }
          if (!this.cartItems[idx].unitPrice || this.cartItems[idx].unitPrice === 0 || changedProduct) {
            this.cartItems[idx].unitPrice = matched.unitPrice;
            this.cartItems[idx].originalPrice = matched.unitPrice;
            this.cartItems[idx].lineTotal = this.cartItems[idx].quantity * matched.unitPrice;
          }
        } else {
          // Manual free-text line: clear productId so it stays outside inventory
          this.cartItems[idx].productId = undefined;
        }
        this.renderCartRows();
        this.updateCalculationSummary();
      });
    });

    container.querySelectorAll('.item-unit-input').forEach((input) => {
      input.addEventListener('input', (e) => {
        this.isDirty = true;
        const idx = parseInt((e.target as HTMLElement).getAttribute('data-index') || '0', 10);
        this.cartItems[idx].unit = (e.target as HTMLInputElement).value.trim() || undefined;
      });
    });

    container.querySelectorAll('.item-qty-input').forEach((input) => {
      input.addEventListener('input', (e) => {
        this.isDirty = true;
        const idx = parseInt((e.target as HTMLElement).getAttribute('data-index') || '0', 10);
        const qty = Math.max(1, parseInt((e.target as HTMLInputElement).value || '1', 10));
        this.cartItems[idx].quantity = qty;
        const price = this.cartItems[idx].unitPrice ?? 0;
        this.cartItems[idx].lineTotal = qty * price;
        this.updateRowTotalDisplay(idx);
        this.updateCalculationSummary();
      });
    });

    container.querySelectorAll('.item-price-input').forEach((input) => {
      input.addEventListener('input', (e) => {
        this.isDirty = true;
        const idx = parseInt((e.target as HTMLElement).getAttribute('data-index') || '0', 10);
        const price = Math.max(0, parseInt((e.target as HTMLInputElement).value || '0', 10));
        this.cartItems[idx].unitPrice = price;
        this.cartItems[idx].customPrice = price;
        if (this.cartItems[idx].originalPrice === undefined) {
          this.cartItems[idx].originalPrice = price;
        }
        this.cartItems[idx].lineTotal = (this.cartItems[idx].quantity || 1) * price;
        this.updateRowTotalDisplay(idx);
        this.updateCalculationSummary();
      });
    });

    container.querySelectorAll('.btn-remove-item').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        if (this.cartItems.length <= 1) return;
        this.isDirty = true;
        const idx = parseInt((e.currentTarget as HTMLElement).getAttribute('data-index') || '0', 10);
        this.cartItems.splice(idx, 1);
        this.renderCartRows();
        this.updateCalculationSummary();
      });
    });
  }

  private updateRowTotalDisplay(idx: number): void {
    const el = this.container.querySelector(`[data-line-total-index="${idx}"]`);
    const item = this.cartItems[idx];
    if (el && item) {
      el.textContent = formatCurrency((item.quantity || 1) * (item.unitPrice ?? 0));
    }
  }

  private getCurrentTotals(): { subtotal: number; discountAmount: number; finalTotal: number } {
    const subtotal = this.cartItems.reduce(
      (sum, it) => sum + (it.quantity || 1) * (it.unitPrice ?? it.customPrice ?? it.originalPrice ?? 0),
      0
    );
    const { discountAmount, finalTotal } = calculateOrderDiscountAndTotal(
      subtotal,
      this.discountType,
      this.discountValue
    );
    return { subtotal, discountAmount, finalTotal };
  }

  private updateCalculationSummary(): void {
    const { subtotal, discountAmount, finalTotal } = this.getCurrentTotals();

    const subtotalEl = this.container.querySelector('#summary-subtotal');
    const discountEl = this.container.querySelector('#summary-discount');
    const discountRow = this.container.querySelector('#summary-discount-row') as HTMLElement;
    const totalEl = this.container.querySelector('#summary-total');
    const remainingBar = this.container.querySelector('#extra-remaining-bar') as HTMLElement | null;
    const remainingEl = this.container.querySelector('#summary-remaining');

    if (subtotalEl) subtotalEl.textContent = formatCurrency(subtotal);
    if (discountEl) discountEl.textContent = `-${formatCurrency(discountAmount)}`;
    if (discountRow) discountRow.style.display = discountAmount > 0 ? 'flex' : 'none';
    if (totalEl) totalEl.textContent = formatCurrency(finalTotal);

    if (remainingBar && remainingEl) {
      if (this.depositInputValue.trim() !== '') {
        const dep = Math.max(0, Number(this.depositInputValue) || 0);
        const rem = Math.max(0, finalTotal - dep);
        remainingBar.style.display = 'flex';
        remainingEl.textContent = formatCurrency(rem);
      } else {
        remainingBar.style.display = 'none';
      }
    }
  }

  private attachEvents(): void {
    const form = this.container.querySelector('#order-form') as HTMLFormElement;
    if (!form) return;

    form.addEventListener('input', () => {
      this.isDirty = true;
    });

    this.container.querySelector('#btn-fill-now-time')?.addEventListener('click', () => {
      const timeInput = form.querySelector('#soldTime') as HTMLInputElement;
      if (timeInput) {
        timeInput.value = this.getCurrentHHmm();
        this.isDirty = true;
      }
    });

    // Customer autocomplete
    const nameInput = form.querySelector('#customerName') as HTMLInputElement;
    const phoneInput = form.querySelector('#phone') as HTMLInputElement;
    const addressInput = form.querySelector('#address') as HTMLInputElement;
    const dropdown = form.querySelector('#edit-customer-dropdown') as HTMLElement;

    const showSuggestions = (query: string) => {
      const list = customerService.searchCustomers(query, 5);
      this.renderCustomerAutocomplete(list, dropdown, nameInput, phoneInput, addressInput);
    };

    nameInput?.addEventListener('input', () => {
      this.selectedCustomerId = undefined;
      showSuggestions(nameInput.value);
    });

    nameInput?.addEventListener('focus', () => {
      if (nameInput.value.trim()) showSuggestions(nameInput.value);
    });

    if (this.boundOutsideClick) {
      document.removeEventListener('click', this.boundOutsideClick);
    }
    this.boundOutsideClick = (e: MouseEvent) => {
      if (dropdown && !dropdown.contains(e.target as Node) && e.target !== nameInput) {
        dropdown.style.display = 'none';
      }
    };
    document.addEventListener('click', this.boundOutsideClick);

    this.container.querySelector('#btn-add-item-row')?.addEventListener('click', () => {
      this.isDirty = true;
      this.cartItems.push({
        productId: undefined,
        productName: '',
        quantity: 1,
        unitPrice: 0,
        lineTotal: 0,
        originalPrice: 0,
      });
      this.renderCartRows();
      this.updateCalculationSummary();
    });

    const handleBack = async () => {
      if (this.isDirty) {
        const confirm = await showConfirmModal({
          title: 'Hủy bỏ thay đổi?',
          message: 'Bạn có thông tin đơn hàng chưa lưu. Rời khỏi trang sẽ bỏ qua các chỉnh sửa vừa nhập.',
          confirmText: 'Rời đi',
          cancelText: 'Tiếp tục sửa',
          isDanger: true,
        });
        if (!confirm) return;
      }
      if (this.boundOutsideClick) {
        document.removeEventListener('click', this.boundOutsideClick);
      }
      this.onNavigate('orders');
    };

    this.container.querySelector('#form-btn-back')?.addEventListener('click', handleBack);
    this.container.querySelector('#form-btn-cancel')?.addEventListener('click', handleBack);

    // Discount radio handlers
    this.container.querySelectorAll('input[name="discountRadio"]').forEach((radio) => {
      radio.addEventListener('change', (e) => {
        this.isDirty = true;
        this.discountType = normalizeDiscountType((e.target as HTMLInputElement).value);

        const inputsWrap = this.container.querySelector('#discount-inputs-wrap') as HTMLElement;
        const label = this.container.querySelector('#discount-value-label') as HTMLElement;
        const valInput = this.container.querySelector('#discountValue') as HTMLInputElement;

        if (this.discountType === 'none') {
          if (inputsWrap) inputsWrap.style.display = 'none';
          this.discountValue = 0;
          if (valInput) valInput.value = '0';
        } else {
          if (inputsWrap) inputsWrap.style.display = 'block';
          if (label) label.textContent = this.getDiscountValueLabel();
          if (this.discountType === 'final' && this.discountValue === 0) {
            const { subtotal } = this.getCurrentTotals();
            this.discountValue = subtotal;
            if (valInput) valInput.value = String(subtotal);
          }
        }
        this.updateCalculationSummary();
      });
    });

    const discountValInput = this.container.querySelector('#discountValue') as HTMLInputElement;
    discountValInput?.addEventListener('input', () => {
      this.isDirty = true;
      this.discountValue = Math.max(0, parseInt(discountValInput.value || '0', 10));
      this.updateCalculationSummary();
    });

    const discountNoteInput = this.container.querySelector('#discountNote') as HTMLInputElement;
    discountNoteInput?.addEventListener('input', () => {
      this.isDirty = true;
      this.discountNote = discountNoteInput.value;
    });

    const depositInput = this.container.querySelector('#deposit') as HTMLInputElement;
    depositInput?.addEventListener('input', () => {
      this.isDirty = true;
      this.depositInputValue = depositInput.value;
      this.updateCalculationSummary();
    });

    this.container.querySelector('#btn-quick-dep-0')?.addEventListener('click', () => {
      this.isDirty = true;
      this.depositInputValue = '0';
      if (depositInput) depositInput.value = '0';
      this.updateCalculationSummary();
    });

    this.container.querySelector('#btn-quick-dep-50')?.addEventListener('click', () => {
      this.isDirty = true;
      const { finalTotal } = this.getCurrentTotals();
      const half = Math.round(finalTotal / 2);
      this.depositInputValue = String(half);
      if (depositInput) depositInput.value = String(half);
      this.updateCalculationSummary();
    });

    this.container.querySelector('#btn-quick-dep-full')?.addEventListener('click', () => {
      this.isDirty = true;
      const { finalTotal } = this.getCurrentTotals();
      this.depositInputValue = String(finalTotal);
      if (depositInput) depositInput.value = String(finalTotal);
      this.updateCalculationSummary();
    });

    const excludeStockCheck = this.container.querySelector('#order-check-exclude-stock') as HTMLInputElement | null;
    excludeStockCheck?.addEventListener('change', () => {
      this.excludeFromStock = excludeStockCheck.checked;
      this.isDirty = true;
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.handleSubmit(form);
    });
  }

  private renderCustomerAutocomplete(
    suggestions: Customer[],
    dropdown: HTMLElement,
    nameInput: HTMLInputElement,
    phoneInput: HTMLInputElement,
    addressInput: HTMLInputElement
  ): void {
    if (!dropdown) return;
    if (suggestions.length === 0) {
      dropdown.style.display = 'none';
      return;
    }

    dropdown.innerHTML = suggestions
      .map(
        (c) => `
        <div class="autocomplete-item" data-id="${escapeHtml(c.id)}">
          <div style="font-weight: 700; color: var(--text-primary);">${escapeHtml(c.name)}</div>
          <div style="font-size: 11px; color: var(--text-muted);">
            ${c.phone ? `SĐT: ${escapeHtml(c.phone)}` : ''}
            ${c.address ? ` • ${escapeHtml(c.address)}` : ''}
          </div>
        </div>
      `
      )
      .join('');

    dropdown.style.display = 'block';
    dropdown.querySelectorAll('.autocomplete-item').forEach((item) => {
      item.addEventListener('click', () => {
        const id = item.getAttribute('data-id');
        const cust = suggestions.find((c) => c.id === id);
        if (cust) {
          this.selectedCustomerId = cust.id;
          if (nameInput) nameInput.value = cust.name;
          if (phoneInput) phoneInput.value = cust.phone || '';
          if (addressInput) addressInput.value = cust.address || '';
          dropdown.style.display = 'none';
          this.isDirty = true;
        }
      });
    });
  }

  private async handleSubmit(form: HTMLFormElement): Promise<void> {
    if (this.isSubmitting) return;

    form.querySelectorAll('.form-error').forEach((el) => (el.textContent = ''));

    const customerName = (form.querySelector('#customerName') as HTMLInputElement).value.trim();
    const phone = (form.querySelector('#phone') as HTMLInputElement).value.trim();
    const address = (form.querySelector('#address') as HTMLInputElement).value.trim();
    const orderDate = (form.querySelector('#orderDate') as HTMLInputElement).value.trim();
    const soldTime = (form.querySelector('#soldTime') as HTMLInputElement).value.trim();
    const deliveryDate = (form.querySelector('#deliveryDate') as HTMLInputElement).value.trim();
    const status = (form.querySelector('#status') as HTMLSelectElement).value.trim();
    const note = (form.querySelector('#note') as HTMLTextAreaElement).value.trim();
    const depositRaw = (form.querySelector('#deposit') as HTMLInputElement).value.trim();
    const depositVal = depositRaw !== '' ? Math.max(0, Number(depositRaw)) : undefined;

    const formData: OrderFormData = {
      customerName,
      phone,
      address,
      items: this.cartItems,
      discountType: this.discountType as DiscountType,
      discountValue: this.discountValue,
      discountNote: this.discountNote,
      deposit: depositRaw,
      orderDate,
      soldTime,
      deliveryDate,
      status,
      note,
    };

    const validation = validateOrderForm(formData);
    if (!validation.isValid) {
      for (const [field, msg] of Object.entries(validation.errors)) {
        const errEl = form.querySelector(`#err-${field}`) as HTMLElement;
        if (errEl) errEl.textContent = msg;
      }
      toast.show('Chưa đủ thông tin', 'Vui lòng kiểm tra lại các mục báo đỏ.', 'error');
      return;
    }

    const soldAt = soldTime ? `${orderDate}T${soldTime}` : undefined;

    const submitBtn = form.querySelector('#form-btn-submit') as HTMLButtonElement;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang lưu...';
    this.isSubmitting = true;

    try {
      const payload = {
        customer: {
          id: this.selectedCustomerId,
          name: customerName,
          phone: phone || undefined,
          address: address || undefined,
        },
        items: this.cartItems,
        orderDate,
        soldAt,
        deliveryDate: deliveryDate || undefined,
        discountType: this.discountType as DiscountType,
        discountValue: this.discountValue,
        discountNote: this.discountNote.trim() || undefined,
        deposit: depositVal,
        status: status || undefined,
        note: note || undefined,
        stockMode: (!this.existingOrder && this.excludeFromStock ? 'excluded_opening' : undefined) as OrderStockMode | undefined,
      };

      if (this.existingOrder) {
        await orderService.updateOrder(this.existingOrder.id, payload);
        toast.show('Đã lưu', `Đã cập nhật đơn hàng ${this.existingOrder.id}.`, 'success');
      } else {
        const created = await orderService.addOrder(payload);
        toast.show('Đã lưu', `Đã tạo đơn hàng mới ${created.id}.`, 'success');
      }

      this.isDirty = false;
      if (this.boundOutsideClick) {
        document.removeEventListener('click', this.boundOutsideClick);
      }
      this.onNavigate('orders');
    } catch (err) {
      if (err instanceof InsufficientStockError) {
        const errItems = form.querySelector('#err-items') as HTMLElement | null;
        if (errItems) errItems.textContent = err.message;
        const shortcutWrap = form.querySelector('#order-form-stock-shortcut') as HTMLElement | null;
        const firstShortage = err.shortages[0];
        if (shortcutWrap && firstShortage) {
          shortcutWrap.innerHTML = `
            <div class="pos-stock-alert" role="alert">
              <div class="pos-stock-alert-text">Bạn có thể nhập thêm hàng cho <strong>${escapeHtml(firstShortage.productName)}</strong> rồi quay lại cập nhật đơn.</div>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-orderform-restock">Nhập thêm</button>
            </div>
          `;
          shortcutWrap.querySelector('#btn-orderform-restock')?.addEventListener('click', () => {
            this.onNavigate('inventory', `new-receipt|${firstShortage.productId}`);
          });
        }
      }
      toast.show('Lỗi lưu đơn hàng', err instanceof Error ? err.message : String(err), 'error');
      submitBtn.disabled = false;
      submitBtn.innerHTML = `${icons.check} <span>${this.existingOrder ? 'Lưu thay đổi' : 'Lưu đơn hàng'}</span>`;
      this.isSubmitting = false;
    }
  }
}
