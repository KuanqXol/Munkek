import { productService } from '../services/productService.ts';
import { orderService } from '../services/orderService.ts';
import { customerService } from '../services/customerService.ts';
import { DEFAULT_PRODUCT_PLACEHOLDER, imageService } from '../services/imageService.ts';
import {
  type Product,
  formatProductSpecialtyMeta,
  getProductCategoryLabel,
  getProductUnitLabel,
} from '../models/Product.ts';
import type { OrderItem, DiscountType } from '../models/Order.ts';
import type { Customer } from '../models/Customer.ts';
import { formatCurrency, escapeHtml, removeVietnameseTones } from '../utils/formatters.ts';
import { icons } from '../utils/icons.ts';
import { toast } from '../components/Toast.ts';

function getCategoryBadgeTone(category: string): string {
  const clean = removeVietnameseTones(category);
  if (clean.includes('son')) return 'cat-tone-plum';
  if (clean.includes('hoa')) return 'cat-tone-rose';
  if (clean.includes('deo')) return 'cat-tone-sage';
  if (clean.includes('hop') || clean.includes('tui') || clean.includes('qua')) return 'cat-tone-slate';
  if (clean.includes('nuong') || clean.includes('banh')) return 'cat-tone-amber';
  return 'cat-tone-neutral';
}

export class MainPosPage {
  private container: HTMLElement;
  private onNavigate: (page: string, param?: string) => void;

  private products: Product[] = [];
  private resolvedImages: Map<string, string> = new Map();
  private brokenImageIds: Set<string> = new Set();

  // Cart state: map of productId -> quantity
  private cart: Map<string, number> = new Map();
  private lastTouchedProductId: string | null = null;

  // Filtering state
  private searchQuery = '';
  private selectedCategory = 'all';

  // Discount state
  private discountType: DiscountType = 'none';
  private discountValue = 0;

  // Optional customer state
  private customerName = '';
  private customerPhone = '';
  private customerAddress = '';
  private orderNote = '';
  private selectedCustomerId?: string;

  // UI state
  private isSubmitting = false;
  private showCustomerDetails = false;
  private boundOutsideClick?: (e: MouseEvent) => void;

  constructor(
    container: HTMLElement,
    onNavigate: (page: string, param?: string) => void,
    initialCustomerName?: string
  ) {
    this.container = container;
    this.onNavigate = onNavigate;
    if (initialCustomerName) {
      this.customerName = initialCustomerName.trim();
      this.showCustomerDetails = true;
    }
  }

  public async render(): Promise<void> {
    this.products = await productService.getVisibleProducts();
    this.resolvedImages.clear();
    this.brokenImageIds.clear();

    if (this.customerName && !this.customerPhone) {
      const customers = await customerService.getAllCustomers();
      const found = customers.find((c) => c.name.toLowerCase() === this.customerName.toLowerCase());
      if (found) {
        this.customerPhone = found.phone || '';
        this.customerAddress = found.address || '';
        this.selectedCustomerId = found.id;
      }
    }

    for (const p of this.products) {
      if (!p.imageUrl?.trim()) continue;
      const url = await imageService.resolveImageUrl(p.imageUrl);
      if (url !== DEFAULT_PRODUCT_PLACEHOLDER) {
        this.resolvedImages.set(p.id, url);
      }
    }

    this.renderLayout();
    this.renderProductsGrid();
    this.updateSummaryPanel();
  }

  private renderLayout(): void {
    const categories = this.extractCategories();

    this.container.innerHTML = `
      <div class="pos-layout">
        <!-- Left: Product Selection Area -->
        <section class="pos-products-section" aria-label="Danh mục chọn sản phẩm">
          <div class="pos-toolbar">
            <div class="search-input-wrap pos-search">
              <span class="search-icon">${icons.search}</span>
              <input
                type="text"
                id="pos-search-input"
                class="form-control"
                placeholder="Tìm theo tên, nhóm hoặc mã sản phẩm…"
                value="${escapeHtml(this.searchQuery)}"
                autocomplete="off"
                aria-label="Tìm sản phẩm"
              />
              <button
                class="btn-clear-search"
                id="pos-btn-clear-search"
                type="button"
                title="Xóa từ khóa"
                aria-label="Xóa từ khóa tìm kiếm"
                style="display: ${this.searchQuery ? 'flex' : 'none'};"
              >✕</button>
            </div>

            <!-- Category Filter Pills -->
            <div class="pos-category-pills" role="tablist" aria-label="Lọc theo nhóm hàng">
              <button
                type="button"
                role="tab"
                aria-selected="${this.selectedCategory === 'all'}"
                class="pos-cat-pill ${this.selectedCategory === 'all' ? 'active' : ''}"
                data-cat="all"
              >
                Tất cả <span class="pill-count">${this.products.length}</span>
              </button>
              ${categories
                .map(
                  (cat) => `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${this.selectedCategory === cat.key}"
                  class="pos-cat-pill ${this.selectedCategory === cat.key ? 'active' : ''}"
                  data-cat="${escapeHtml(cat.key)}"
                >
                  ${escapeHtml(cat.label)} <span class="pill-count">${cat.count}</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>

          <!-- Product Grid -->
          <div class="pos-grid-container" id="pos-grid-container"></div>
        </section>

        <!-- Right: Active Cart & Order Summary Panel -->
        <aside class="pos-summary-panel" aria-label="Đơn hàng đang tạo">
          <div class="pos-summary-header">
            <div class="pos-summary-title">
              <h3>Giỏ đơn hàng</h3>
              <span class="pos-total-items-badge" id="pos-total-items-badge">0 món</span>
            </div>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              id="pos-btn-reset-cart"
              title="Xóa tất cả món trong giỏ"
              disabled
            >
              Xóa giỏ
            </button>
          </div>

          <!-- Cart Items Scrollable List -->
          <div class="pos-cart-items" id="pos-cart-items"></div>

          <!-- Order Summary & Actions (always anchored in viewport) -->
          <div class="pos-summary-footer">
            <div class="pos-price-row">
              <span class="label">Tạm tính</span>
              <span class="value tabular-num" id="pos-subtotal-val">0 ₫</span>
            </div>

            <!-- Discount Controls (3 flexible modes) -->
            <div class="pos-discount-box">
              <div class="pos-discount-tabs" role="group" aria-label="Chế độ giảm giá">
                <button type="button" class="discount-tab-btn ${this.discountType === 'none' ? 'active' : ''}" data-type="none">
                  Không giảm
                </button>
                <button type="button" class="discount-tab-btn ${this.discountType === 'percent' ? 'active' : ''}" data-type="percent">
                  Giảm %
                </button>
                <button type="button" class="discount-tab-btn ${this.discountType === 'amount' ? 'active' : ''}" data-type="amount">
                  Giảm tiền
                </button>
                <button type="button" class="discount-tab-btn ${this.discountType === 'target_total' ? 'active' : ''}" data-type="target_total">
                  Giá chốt
                </button>
              </div>

              <div id="pos-discount-input-area" class="pos-discount-input-area" style="${this.discountType === 'none' ? 'display: none;' : ''}">
                <div class="pos-discount-field-row">
                  <input
                    type="number"
                    id="pos-discount-input"
                    class="form-control pos-discount-input"
                    placeholder="${this.getDiscountPlaceholder()}"
                    value="${this.discountValue > 0 ? this.discountValue : ''}"
                    min="0"
                    aria-label="Giá trị giảm giá"
                  />
                  <span class="pos-discount-unit" id="pos-discount-unit">${this.getDiscountUnit()}</span>
                </div>
                <div class="pos-quick-discount-chips" id="pos-quick-chips">
                  ${this.renderQuickDiscountChips()}
                </div>
              </div>

              <div class="pos-price-row discount-row" id="pos-discount-applied-row" style="${this.discountType === 'none' ? 'display: none;' : ''}">
                <span class="label">Giảm giá</span>
                <span class="value text-danger tabular-num" id="pos-discount-amount-val">-0 ₫</span>
              </div>
            </div>

            <!-- Final Total -->
            <div class="pos-final-total-row">
              <div>
                <div class="total-label">Tổng thanh toán</div>
                <div class="total-subtext" id="pos-savings-subtext"></div>
              </div>
              <div class="total-amount tabular-num" id="pos-final-total-val">0 ₫</div>
            </div>

            <!-- Optional Customer Info & Note -->
            <div class="pos-customer-section">
              <button
                type="button"
                class="pos-customer-toggle-btn"
                id="pos-btn-toggle-customer"
                aria-expanded="${this.showCustomerDetails}"
              >
                <span id="pos-customer-toggle-label">
                  ${icons.customer}
                  <span>${this.customerName ? `Khách: <strong>${escapeHtml(this.customerName)}</strong>` : 'Thông tin khách & ghi chú (tùy chọn)'}</span>
                </span>
                <span class="arrow-icon" id="pos-customer-arrow">${this.showCustomerDetails ? '▲' : '▼'}</span>
              </button>

              <div class="pos-customer-form" id="pos-customer-form" style="${this.showCustomerDetails ? 'display: block;' : 'display: none;'}">
                <div class="autocomplete-wrap" style="position: relative;">
                  <input
                    type="text"
                    id="pos-input-customer-name"
                    class="form-control form-control-sm"
                    placeholder="Tên khách hàng (gõ để gợi ý khách cũ)..."
                    value="${escapeHtml(this.customerName)}"
                    autocomplete="off"
                  />
                  <div class="autocomplete-dropdown" id="pos-customer-dropdown" style="display: none;"></div>
                </div>

                <div class="pos-customer-inline-grid">
                  <input
                    type="text"
                    id="pos-input-customer-phone"
                    class="form-control form-control-sm"
                    placeholder="Số điện thoại..."
                    value="${escapeHtml(this.customerPhone)}"
                  />
                  <input
                    type="text"
                    id="pos-input-customer-address"
                    class="form-control form-control-sm"
                    placeholder="Địa chỉ..."
                    value="${escapeHtml(this.customerAddress)}"
                  />
                </div>

                <div style="margin-top: 6px;">
                  <input
                    type="text"
                    id="pos-input-order-note"
                    class="form-control form-control-sm"
                    placeholder="Ghi chú đơn hàng (nếu có)..."
                    value="${escapeHtml(this.orderNote)}"
                  />
                </div>
              </div>
            </div>

            <!-- Primary Submit CTA -->
            <div class="pos-action-btn-wrap">
              <button type="button" class="btn btn-primary btn-pos-create" id="pos-btn-create-order" disabled>
                ${icons.check} <span>TẠO ĐƠN HÀNG</span>
              </button>
            </div>
          </div>
        </aside>
      </div>
    `;

    this.attachEvents();
  }

  private extractCategories(): Array<{ key: string; label: string; count: number }> {
    const map = new Map<string, number>();
    for (const p of this.products) {
      const cat = getProductCategoryLabel(p);
      map.set(cat, (map.get(cat) || 0) + 1);
    }
    return Array.from(map.entries()).map(([label, count]) => ({
      key: label,
      label,
      count,
    }));
  }

  private renderProductsGrid(): void {
    const gridContainer = this.container.querySelector('#pos-grid-container');
    if (!gridContainer) return;

    const filtered = this.getFilteredProducts();

    if (filtered.length === 0) {
      const hasProducts = this.products.length > 0;
      gridContainer.innerHTML = `
        <div class="empty-state card" style="grid-column: 1 / -1; margin: 24px auto; max-width: 440px;">
          <div class="empty-state-icon">${icons.search}</div>
          <div class="empty-state-title">${hasProducts ? 'Không tìm thấy sản phẩm phù hợp' : 'Danh mục đang trống'}</div>
          <p class="empty-state-desc">
            ${
              hasProducts
                ? 'Thử đổi từ khóa tìm kiếm hoặc chọn nhóm "Tất cả".'
                : 'Thêm sản phẩm vào danh mục để bắt đầu ghi đơn.'
            }
          </p>
          ${
            hasProducts
              ? `<button type="button" class="btn btn-secondary btn-sm" id="pos-empty-btn-reset">Xem tất cả sản phẩm</button>`
              : `<button type="button" class="btn btn-primary btn-sm" id="pos-empty-btn-go-products">Mở danh mục sản phẩm</button>`
          }
        </div>
      `;
      gridContainer.querySelector('#pos-empty-btn-reset')?.addEventListener('click', () => {
        this.searchQuery = '';
        this.selectedCategory = 'all';
        this.render();
      });
      gridContainer.querySelector('#pos-empty-btn-go-products')?.addEventListener('click', () => {
        this.onNavigate('products');
      });
      return;
    }

    gridContainer.innerHTML = filtered
      .map((p) => {
        const qty = this.cart.get(p.id) || 0;
        const isSelected = qty > 0;
        const imgUrl = !this.brokenImageIds.has(p.id) ? this.resolvedImages.get(p.id) : undefined;
        const catLabel = getProductCategoryLabel(p);
        const catTone = getCategoryBadgeTone(catLabel);
        const unitLabel = getProductUnitLabel(p);
        const specialtyMeta = formatProductSpecialtyMeta(p);

        return `
          <article
            class="pos-product-card ${catTone} ${isSelected ? 'selected' : ''}"
            data-product-id="${escapeHtml(p.id)}"
          >
            <div class="pos-card-media">
              <div class="pos-card-art" aria-hidden="true"><span class="pos-card-mark"></span></div>
              ${imgUrl ? `
                <img
                  src="${escapeHtml(imgUrl)}"
                  alt=""
                  class="pos-card-img"
                  data-img-pid="${escapeHtml(p.id)}"
                  loading="lazy"
                  decoding="async"
                />
              ` : ''}
            </div>

            <div class="pos-card-body">
              <span class="pos-card-category" title="${escapeHtml(catLabel)}">${escapeHtml(catLabel)}</span>
              <h4 class="pos-card-title" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</h4>
              ${
                specialtyMeta.length > 0
                  ? `<div class="pos-card-meta">${escapeHtml(specialtyMeta.join(' • '))}</div>`
                  : ''
              }
            </div>

            <div class="pos-card-bottom">
              <div class="pos-card-price">
                <span class="tabular-num">${formatCurrency(p.unitPrice)}</span>
                ${unitLabel ? `<span class="pos-card-unit">/ ${escapeHtml(unitLabel)}</span>` : ''}
              </div>
              <div class="pos-card-footer">${this.renderCardActionControls(p, qty)}</div>
            </div>
          </article>
        `;
      })
      .join('');

    gridContainer.querySelectorAll<HTMLImageElement>('img[data-img-pid]').forEach((img) => {
      const showImage = () => img.classList.add('is-loaded');
      const showFallback = () => {
        const productId = img.dataset.imgPid;
        if (productId) this.brokenImageIds.add(productId);
        img.remove();
      };

      if (img.complete) {
        if (img.naturalWidth > 0) showImage();
        else showFallback();
      } else {
        img.addEventListener('load', showImage, { once: true });
        img.addEventListener('error', showFallback, { once: true });
      }
    });

    // Attach card click & stepper events
    gridContainer.querySelectorAll('.pos-product-card').forEach((card) => {
      const id = card.getAttribute('data-product-id');
      if (!id) return;
      card.addEventListener('click', (event) => {
        if (!(event.target as Element).closest('.pos-card-footer')) this.incrementProduct(id);
      });
    });

    this.attachCardFooterEvents(gridContainer);
  }

  private renderCardActionControls(p: Product, qty: number): string {
    if (qty === 0) {
      return `
        <button
          type="button"
          class="pos-quick-add-btn btn-inc"
          data-id="${escapeHtml(p.id)}"
          aria-label="Thêm ${escapeHtml(p.name)}"
          title="Thêm vào đơn"
        >
          <span aria-hidden="true">+</span>
        </button>
      `;
    }

    return `
      <div class="pos-card-stepper-inner">
        <button
          type="button"
          class="stepper-btn btn-dec"
          data-id="${escapeHtml(p.id)}"
          aria-label="Giảm số lượng ${escapeHtml(p.name)}"
        >
          −
        </button>
        <span class="stepper-count active tabular-num">${qty}</span>
        <button
          type="button"
          class="stepper-btn btn-inc"
          data-id="${escapeHtml(p.id)}"
          aria-label="Tăng số lượng ${escapeHtml(p.name)}"
        >
          +
        </button>
      </div>
    `;
  }

  private attachCardFooterEvents(scope: Element): void {
    scope.querySelectorAll('.btn-inc').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = (btn as HTMLElement).getAttribute('data-id');
        if (id) this.incrementProduct(id);
      });
    });

    scope.querySelectorAll('.btn-dec').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = (btn as HTMLElement).getAttribute('data-id');
        if (id) this.decrementProduct(id);
      });
    });
  }

  private getFilteredProducts(): Product[] {
    let list = this.products;

    if (this.selectedCategory !== 'all') {
      list = list.filter((p) => getProductCategoryLabel(p) === this.selectedCategory);
    }

    if (this.searchQuery.trim()) {
      const clean = removeVietnameseTones(this.searchQuery.trim());
      list = list.filter((p) => {
        const nameClean = removeVietnameseTones(p.name);
        const idClean = p.id.toLowerCase();
        const catClean = removeVietnameseTones(getProductCategoryLabel(p));
        const unitClean = removeVietnameseTones(getProductUnitLabel(p));
        return (
          nameClean.includes(clean) ||
          idClean.includes(clean) ||
          catClean.includes(clean) ||
          unitClean.includes(clean)
        );
      });
    }

    return list;
  }

  private incrementProduct(productId: string): void {
    const current = this.cart.get(productId) || 0;
    this.cart.set(productId, current + 1);
    this.lastTouchedProductId = productId;
    this.updateCardUi(productId);
    this.updateSummaryPanel();
  }

  private decrementProduct(productId: string): void {
    const current = this.cart.get(productId) || 0;
    if (current <= 1) {
      this.cart.delete(productId);
      this.lastTouchedProductId = null;
    } else {
      this.cart.set(productId, current - 1);
      this.lastTouchedProductId = productId;
    }
    this.updateCardUi(productId);
    this.updateSummaryPanel();
  }

  private setProductQuantity(productId: string, qty: number): void {
    if (qty <= 0) {
      this.cart.delete(productId);
      this.lastTouchedProductId = null;
    } else {
      this.cart.set(productId, qty);
      this.lastTouchedProductId = productId;
    }
    this.updateCardUi(productId);
    this.updateSummaryPanel();
  }

  private updateCardUi(productId: string): void {
    const card = this.container.querySelector(`.pos-product-card[data-product-id="${CSS.escape(productId)}"]`);
    if (!card) return;

    const prod = this.products.find((p) => p.id === productId);
    if (!prod) return;

    const qty = this.cart.get(productId) || 0;
    card.classList.toggle('selected', qty > 0);

    const footer = card.querySelector('.pos-card-footer');
    if (footer) {
      const focusedControl = footer.contains(document.activeElement) ? document.activeElement : null;
      footer.innerHTML = this.renderCardActionControls(prod, qty);
      this.attachCardFooterEvents(footer);
      if (focusedControl) {
        const control = focusedControl.classList.contains('btn-dec') && qty > 0 ? '.btn-dec' : '.btn-inc';
        footer.querySelector<HTMLButtonElement>(control)?.focus({ preventScroll: true });
      }
    }
  }

  private updateSummaryPanel(): void {
    const cartItemsEl = this.container.querySelector('#pos-cart-items');
    const badgeEl = this.container.querySelector('#pos-total-items-badge');
    const resetCartBtn = this.container.querySelector('#pos-btn-reset-cart') as HTMLButtonElement | null;
    const subtotalEl = this.container.querySelector('#pos-subtotal-val');
    const discountAmountEl = this.container.querySelector('#pos-discount-amount-val');
    const finalTotalEl = this.container.querySelector('#pos-final-total-val');
    const savingsEl = this.container.querySelector('#pos-savings-subtext') as HTMLElement | null;
    const createBtn = this.container.querySelector('#pos-btn-create-order') as HTMLButtonElement;
    const discountAppliedRow = this.container.querySelector('#pos-discount-applied-row') as HTMLElement;

    const items: Array<{ product: Product; quantity: number }> = [];
    let totalCount = 0;
    let subtotal = 0;

    for (const [pId, qty] of this.cart.entries()) {
      const prod = this.products.find((p) => p.id === pId);
      if (prod && qty > 0) {
        items.push({ product: prod, quantity: qty });
        totalCount += qty;
        subtotal += prod.unitPrice * qty;
      }
    }

    if (badgeEl) {
      badgeEl.textContent = `${totalCount} món`;
    }
    if (resetCartBtn) {
      resetCartBtn.disabled = items.length === 0;
    }

    if (cartItemsEl) {
      cartItemsEl.classList.toggle('is-empty', items.length === 0);

      if (items.length === 0) {
        cartItemsEl.innerHTML = `
          <div class="pos-cart-empty-compact">
            <span class="pos-cart-empty-icon" aria-hidden="true">${icons.orders}</span>
            <div class="pos-cart-empty-title">Chưa có sản phẩm trong đơn</div>
            <p class="pos-cart-empty-hint">Chọn sản phẩm để bắt đầu tạo đơn.</p>
          </div>
        `;
      } else {
        cartItemsEl.innerHTML = items
          .map(({ product, quantity }) => {
            const lineTotal = product.unitPrice * quantity;
            const unitLabel = getProductUnitLabel(product);
            const unitSuffix = unitLabel ? ` / ${escapeHtml(unitLabel)}` : '';
            const justAdded = this.lastTouchedProductId === product.id;

            return `
              <div class="pos-cart-row ${justAdded ? 'is-just-added' : ''}" data-cart-id="${escapeHtml(product.id)}">
                <div class="pos-cart-row-info">
                  <div class="pos-cart-row-name" title="${escapeHtml(product.name)}">${escapeHtml(product.name)}</div>
                  <button
                    type="button"
                    class="btn-cart-del"
                    data-id="${escapeHtml(product.id)}"
                    title="Bỏ sản phẩm này"
                    aria-label="Bỏ ${escapeHtml(product.name)}"
                  >✕</button>
                </div>

                <div class="pos-cart-row-controls">
                  <span class="pos-cart-row-price tabular-num">${formatCurrency(product.unitPrice)}${unitSuffix}</span>

                  <div class="pos-cart-row-stepper">
                    <button type="button" class="btn-cart-dec" data-id="${escapeHtml(product.id)}" aria-label="Giảm ${escapeHtml(product.name)}">−</button>
                    <span class="cart-qty tabular-num">${quantity}</span>
                    <button type="button" class="btn-cart-inc" data-id="${escapeHtml(product.id)}" aria-label="Tăng ${escapeHtml(product.name)}">+</button>
                  </div>

                  <div class="pos-cart-row-total tabular-num">
                    ${formatCurrency(lineTotal)}
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

        // Scroll newly touched item into view gently when cart is long
        if (this.lastTouchedProductId) {
          const touchedEl = cartItemsEl.querySelector(`[data-cart-id="${this.lastTouchedProductId}"]`);
          touchedEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }

        cartItemsEl.querySelectorAll('.btn-cart-inc').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = (btn as HTMLElement).getAttribute('data-id');
            if (id) this.incrementProduct(id);
          });
        });

        cartItemsEl.querySelectorAll('.btn-cart-dec').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = (btn as HTMLElement).getAttribute('data-id');
            if (id) this.decrementProduct(id);
          });
        });

        cartItemsEl.querySelectorAll('.btn-cart-del').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = (btn as HTMLElement).getAttribute('data-id');
            if (id) this.setProductQuantity(id, 0);
          });
        });
      }
    }

    // Calculate discount & final total
    let discountAmount = 0;
    let finalTotal = subtotal;

    if (this.discountType === 'percent') {
      const pct = Math.min(100, Math.max(0, this.discountValue));
      discountAmount = Math.round((subtotal * pct) / 100);
      finalTotal = Math.max(0, subtotal - discountAmount);
    } else if (this.discountType === 'amount') {
      discountAmount = Math.min(subtotal, Math.max(0, this.discountValue));
      finalTotal = Math.max(0, subtotal - discountAmount);
    } else if (this.discountType === 'target_total') {
      if (this.discountValue > 0 && this.discountValue < subtotal) {
        discountAmount = subtotal - this.discountValue;
        finalTotal = this.discountValue;
      } else if (this.discountValue === 0 && (this.container.querySelector('#pos-discount-input') as HTMLInputElement)?.value === '0') {
        discountAmount = subtotal;
        finalTotal = 0;
      } else {
        discountAmount = 0;
        finalTotal = subtotal;
      }
    }

    if (subtotalEl) subtotalEl.textContent = formatCurrency(subtotal);
    if (finalTotalEl) finalTotalEl.textContent = formatCurrency(finalTotal);
    if (discountAmountEl) discountAmountEl.textContent = `-${formatCurrency(discountAmount)}`;

    if (discountAppliedRow) {
      discountAppliedRow.style.display = this.discountType !== 'none' && discountAmount > 0 ? 'flex' : 'none';
    }

    if (savingsEl) {
      if (discountAmount > 0) {
        savingsEl.textContent = `Đã giảm ${formatCurrency(discountAmount)}`;
        savingsEl.style.display = 'block';
      } else {
        savingsEl.style.display = 'none';
      }
    }

    if (createBtn) {
      createBtn.disabled = items.length === 0 || this.isSubmitting;
    }

    // Sync active highlight on quick discount chips strictly to current discountValue
    this.container.querySelectorAll('#pos-quick-chips .quick-chip').forEach((chip) => {
      const chipVal = Number((chip as HTMLElement).getAttribute('data-val')) || 0;
      chip.classList.toggle('active', this.discountValue > 0 && this.discountValue === chipVal);
    });
  }

  private renderQuickDiscountChips(): string {
    if (this.discountType === 'percent') {
      return `
        <button type="button" class="quick-chip" data-val="5">5%</button>
        <button type="button" class="quick-chip" data-val="10">10%</button>
        <button type="button" class="quick-chip" data-val="15">15%</button>
        <button type="button" class="quick-chip" data-val="20">20%</button>
      `;
    }
    if (this.discountType === 'amount') {
      return `
        <button type="button" class="quick-chip" data-val="10000">10k</button>
        <button type="button" class="quick-chip" data-val="20000">20k</button>
        <button type="button" class="quick-chip" data-val="50000">50k</button>
        <button type="button" class="quick-chip" data-val="100000">100k</button>
      `;
    }
    if (this.discountType === 'target_total') {
      return `<span class="field-hint" style="margin-top: 0;">Nhập tổng giá chốt muốn thu</span>`;
    }
    return '';
  }

  private getDiscountPlaceholder(): string {
    if (this.discountType === 'percent') return 'VD: 10';
    if (this.discountType === 'amount') return 'VD: 30000';
    if (this.discountType === 'target_total') return 'VD: 300000';
    return '';
  }

  private getDiscountUnit(): string {
    if (this.discountType === 'percent') return '%';
    if (this.discountType === 'amount' || this.discountType === 'target_total') return '₫';
    return '';
  }

  private attachEvents(): void {
    const searchInput = this.container.querySelector('#pos-search-input') as HTMLInputElement;
    const clearBtn = this.container.querySelector('#pos-btn-clear-search') as HTMLElement | null;

    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      if (clearBtn) clearBtn.style.display = this.searchQuery ? 'flex' : 'none';
      this.renderProductsGrid();
    });

    clearBtn?.addEventListener('click', () => {
      this.searchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      if (clearBtn) clearBtn.style.display = 'none';
      this.renderProductsGrid();
    });

    // Category pills
    this.container.querySelectorAll('.pos-cat-pill').forEach((pill) => {
      pill.addEventListener('click', (e) => {
        const cat = (e.currentTarget as HTMLElement).getAttribute('data-cat') || 'all';
        this.selectedCategory = cat;

        this.container.querySelectorAll('.pos-cat-pill').forEach((p) => {
          const isActive = p === e.currentTarget;
          p.classList.toggle('active', isActive);
          p.setAttribute('aria-selected', String(isActive));
        });

        this.renderProductsGrid();
      });
    });

    // Reset cart
    this.container.querySelector('#pos-btn-reset-cart')?.addEventListener('click', () => {
      if (this.cart.size === 0) return;
      this.cart.clear();
      this.lastTouchedProductId = null;
      this.discountType = 'none';
      this.discountValue = 0;
      this.renderLayout();
      this.renderProductsGrid();
      this.updateSummaryPanel();
      toast.show('Đã xóa giỏ', 'Giỏ đơn hàng đã được đặt lại.', 'info');
    });

    // Discount tabs
    this.container.querySelectorAll('.discount-tab-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const type = (e.currentTarget as HTMLElement).getAttribute('data-type') as DiscountType;
        if (!type) return;

        this.discountType = type;
        this.discountValue = 0;

        this.container.querySelectorAll('.discount-tab-btn').forEach((b) => b.classList.remove('active'));
        (e.currentTarget as HTMLElement).classList.add('active');

        const inputArea = this.container.querySelector('#pos-discount-input-area') as HTMLElement;
        const input = this.container.querySelector('#pos-discount-input') as HTMLInputElement;
        const unit = this.container.querySelector('#pos-discount-unit');
        const chipsArea = this.container.querySelector('#pos-quick-chips');

        if (type === 'none') {
          if (inputArea) inputArea.style.display = 'none';
        } else {
          if (inputArea) inputArea.style.display = 'flex';
          if (input) {
            input.value = '';
            input.placeholder = this.getDiscountPlaceholder();
            input.focus();
          }
          if (unit) unit.textContent = this.getDiscountUnit();
          if (chipsArea) {
            chipsArea.innerHTML = this.renderQuickDiscountChips();
            this.attachChipEvents();
          }
        }

        this.updateSummaryPanel();
      });
    });

    const discountInput = this.container.querySelector('#pos-discount-input') as HTMLInputElement;
    discountInput?.addEventListener('input', () => {
      this.discountValue = Math.max(0, Number(discountInput.value) || 0);
      this.updateSummaryPanel();
    });

    this.attachChipEvents();

    // Customer section toggle
    const toggleCustomerBtn = this.container.querySelector('#pos-btn-toggle-customer');
    const customerForm = this.container.querySelector('#pos-customer-form') as HTMLElement;
    const customerArrow = this.container.querySelector('#pos-customer-arrow');

    toggleCustomerBtn?.addEventListener('click', () => {
      this.showCustomerDetails = !this.showCustomerDetails;
      toggleCustomerBtn.setAttribute('aria-expanded', String(this.showCustomerDetails));
      if (customerForm) customerForm.style.display = this.showCustomerDetails ? 'block' : 'none';
      if (customerArrow) customerArrow.textContent = this.showCustomerDetails ? '▲' : '▼';
    });

    const nameInput = this.container.querySelector('#pos-input-customer-name') as HTMLInputElement;
    const phoneInput = this.container.querySelector('#pos-input-customer-phone') as HTMLInputElement;
    const addressInput = this.container.querySelector('#pos-input-customer-address') as HTMLInputElement;
    const noteInput = this.container.querySelector('#pos-input-order-note') as HTMLInputElement;
    const dropdown = this.container.querySelector('#pos-customer-dropdown') as HTMLElement;

    const refreshCustomerToggleLabel = () => {
      const lbl = this.container.querySelector('#pos-customer-toggle-label span');
      if (lbl) {
        lbl.innerHTML = this.customerName.trim()
          ? `Khách: <strong>${escapeHtml(this.customerName.trim())}</strong>`
          : 'Thông tin khách & ghi chú (tùy chọn)';
      }
    };

    nameInput?.addEventListener('input', () => {
      this.customerName = nameInput.value;
      this.selectedCustomerId = undefined;
      refreshCustomerToggleLabel();
      const suggestions = customerService.searchCustomers(this.customerName, 5);
      this.renderCustomerAutocomplete(suggestions, dropdown, phoneInput, addressInput, refreshCustomerToggleLabel);
    });

    nameInput?.addEventListener('focus', () => {
      if (this.customerName.trim()) {
        const suggestions = customerService.searchCustomers(this.customerName, 5);
        this.renderCustomerAutocomplete(suggestions, dropdown, phoneInput, addressInput, refreshCustomerToggleLabel);
      }
    });

    phoneInput?.addEventListener('input', () => {
      this.customerPhone = phoneInput.value;
      if (!this.customerName) {
        const suggestions = customerService.searchCustomers(this.customerPhone, 5);
        this.renderCustomerAutocomplete(suggestions, dropdown, phoneInput, addressInput, refreshCustomerToggleLabel);
      }
    });

    addressInput?.addEventListener('input', () => {
      this.customerAddress = addressInput.value;
    });

    noteInput?.addEventListener('input', () => {
      this.orderNote = noteInput.value;
    });

    if (this.boundOutsideClick) {
      document.removeEventListener('click', this.boundOutsideClick);
    }
    this.boundOutsideClick = (e: MouseEvent) => {
      if (dropdown && !dropdown.contains(e.target as Node) && e.target !== nameInput && e.target !== phoneInput) {
        dropdown.style.display = 'none';
      }
    };
    document.addEventListener('click', this.boundOutsideClick);

    this.container.querySelector('#pos-btn-create-order')?.addEventListener('click', () => {
      this.handleCreateOrder();
    });
  }

  private attachChipEvents(): void {
    const chipsArea = this.container.querySelector('#pos-quick-chips');
    if (!chipsArea) return;

    chipsArea.querySelectorAll('.quick-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = Number((chip as HTMLElement).getAttribute('data-val')) || 0;
        this.discountValue = val;
        const discountInput = this.container.querySelector('#pos-discount-input') as HTMLInputElement;
        if (discountInput) discountInput.value = String(val);
        this.updateSummaryPanel();
      });
    });
  }

  private renderCustomerAutocomplete(
    suggestions: Customer[],
    dropdown: HTMLElement,
    phoneInput: HTMLInputElement,
    addressInput: HTMLInputElement,
    onSelected?: () => void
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
          <div style="font-size: 11.5px; color: var(--text-muted);">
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
          this.customerName = cust.name;
          this.customerPhone = cust.phone || '';
          this.customerAddress = cust.address || '';

          const nameInput = this.container.querySelector('#pos-input-customer-name') as HTMLInputElement;
          if (nameInput) nameInput.value = cust.name;
          if (phoneInput) phoneInput.value = cust.phone || '';
          if (addressInput) addressInput.value = cust.address || '';

          dropdown.style.display = 'none';
          onSelected?.();
          toast.show('Đã chọn khách cũ', cust.name, 'info');
        }
      });
    });
  }

  private async handleCreateOrder(): Promise<void> {
    if (this.isSubmitting) return;

    const orderItems: OrderItem[] = [];
    for (const [pId, qty] of this.cart.entries()) {
      const prod = this.products.find((p) => p.id === pId);
      if (prod && qty > 0) {
        orderItems.push({
          productId: prod.id,
          productName: prod.name,
          productCategory: getProductCategoryLabel(prod),
          unit: getProductUnitLabel(prod) || undefined,
          quantity: qty,
          unitPrice: prod.unitPrice,
          originalPrice: prod.unitPrice,
          lineTotal: prod.unitPrice * qty,
          costPrice: prod.costPrice,
        });
      }
    }

    if (orderItems.length === 0) {
      toast.show('Chưa chọn sản phẩm', 'Vui lòng chọn ít nhất một sản phẩm.', 'warning');
      return;
    }

    const createBtn = this.container.querySelector('#pos-btn-create-order') as HTMLButtonElement | null;

    try {
      this.isSubmitting = true;
      if (createBtn) {
        createBtn.disabled = true;
        createBtn.innerHTML = `<span>Đang lưu đơn...</span>`;
      }

      const newOrder = await orderService.addOrder({
        items: orderItems,
        discountType: this.discountType,
        discountValue: this.discountValue,
        customerName: this.customerName.trim() || undefined,
        phone: this.customerPhone.trim() || undefined,
        address: this.customerAddress.trim() || undefined,
        customer: this.customerName.trim()
          ? {
              id: this.selectedCustomerId,
              name: this.customerName.trim(),
              phone: this.customerPhone.trim() || undefined,
              address: this.customerAddress.trim() || undefined,
            }
          : undefined,
        note: this.orderNote.trim() || undefined,
      });

      toast.show(
        'Đã lưu đơn hàng',
        `Đơn ${newOrder.id} • ${formatCurrency(newOrder.finalTotal)} đã được ghi vào sổ.`,
        'success'
      );

      this.cart.clear();
      this.lastTouchedProductId = null;
      this.discountType = 'none';
      this.discountValue = 0;
      this.customerName = '';
      this.customerPhone = '';
      this.customerAddress = '';
      this.orderNote = '';
      this.selectedCustomerId = undefined;
      this.showCustomerDetails = false;

      await this.render();
    } catch (err) {
      console.error('Lỗi khi tạo đơn hàng:', err);
      toast.show('Lỗi lưu đơn', err instanceof Error ? err.message : String(err), 'error');
      if (createBtn) {
        createBtn.disabled = false;
        createBtn.innerHTML = `${icons.check} <span>TẠO ĐƠN HÀNG</span>`;
      }
    } finally {
      this.isSubmitting = false;
    }
  }
}
