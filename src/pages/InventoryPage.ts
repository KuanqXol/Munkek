import { inventoryService, type InitialTrackingInput, type ReceiptLineInput } from '../services/inventoryService.ts';
import { productService } from '../services/productService.ts';
import { orderService } from '../services/orderService.ts';
import { imageService, showProductPhotos } from '../services/imageService.ts';
import {
  type ProductStockSummary,
  type PurchaseReceipt,
  type StockImpactPreviewItem,
  NegativeStockError,
  computeReceiptTotals,
  formatReceiptCostSummary,
  formatReceiptDateTime,
  formatStockQuantity,
} from '../models/Inventory.ts';
import {
  type Product,
  PRODUCT_IMAGE_PRESETS,
  getProductCategoryLabel,
  getProductImagePreset,
  getProductUnitLabel,
} from '../models/Product.ts';
import {
  escapeHtml,
  formatCurrency,
  formatDate,
  formatDateTime,
  getTodayString,
  removeVietnameseTones,
} from '../utils/formatters.ts';
import { openProductFormModal } from '../components/ProductFormModal.ts';
import { showConfirmModal } from '../components/ConfirmModal.ts';
import { showOrderDetailsModal } from '../components/OrderDetailsModal.ts';
import { toast } from '../components/Toast.ts';
import { icons } from '../utils/icons.ts';

type InventoryView = 'stock-list' | 'receipts-list' | 'product-detail' | 'receipt-form' | 'receipt-detail';

interface DraftReceiptLine {
  uid: string;
  id?: string;
  productId: string;
  productName: string;
  unit: string;
  quantity: string;
  unitCost: string; // '' means unrecorded, '0' means explicit 0 VND
}

interface DraftReceiptState {
  mode: 'create' | 'edit';
  receiptId: string; // Stable ID preserved across retries
  editingReceipt?: PurchaseReceipt;
  receiptDate: string;
  receiptTime: string;
  supplierName: string;
  note: string;
  lines: DraftReceiptLine[];
  openingStocks: Record<string, string>; // productId -> opening stock string for untracked products
  isDirty: boolean;
  returnTarget?: 'pos' | 'stock-list' | 'receipts-list' | 'product-detail' | 'receipt-detail';
  returnProductId?: string;
}

const ADJUSTMENT_REASON_SUGGESTIONS = ['Kiểm lại hàng', 'Hỏng / mất', 'Ghi nhầm'];

export class InventoryPage {
  private container: HTMLElement;
  private onNavigate: (page: string, param?: string) => void;

  private view: InventoryView = 'stock-list';
  private activeProductId?: string;
  private activeReceiptId?: string;
  private draft?: DraftReceiptState;

  // Data caches
  private products: Product[] = [];
  private productsMap: Map<string, Product> = new Map();
  private stockMap: Map<string, ProductStockSummary> = new Map();
  private imageCache: Map<string, string> = new Map();

  // Stock tab filters
  private stockSearch = '';
  private stockCategory = 'all';
  private stockStatusFilter: 'all' | 'need_restock' | 'out_of_stock' | 'low_stock' | 'in_stock' | 'untracked' = 'all';

  // Receipts tab filters
  private receiptSearch = '';
  private receiptStartDate = '';
  private receiptEndDate = '';
  private receiptProductId = 'all';
  private receiptStatusFilter: 'active' | 'all' | 'cancelled' = 'active';

  // Receipt product search dropdown state
  private prodSearchQuery = '';
  private prodSearchHighlight = 0;
  private isSubmitting = false;

  constructor(
    container: HTMLElement,
    onNavigate: (page: string, param?: string) => void,
    initialParam?: string
  ) {
    this.container = container;
    this.onNavigate = onNavigate;
    this.parseInitialParam(initialParam);
  }

  private parseInitialParam(param?: string): void {
    if (!param) return;
    const parts = param.split('|');
    const head = parts[0];

    if (head === 'receipts') {
      this.view = 'receipts-list';
      if (parts[1]) this.receiptStartDate = parts[1];
      if (parts[2]) this.receiptEndDate = parts[2];
    } else if (head === 'stock') {
      this.view = 'stock-list';
      if (parts[1] === 'low') this.stockStatusFilter = 'need_restock';
    } else if (head === 'product' && parts[1]) {
      this.view = 'product-detail';
      this.activeProductId = parts[1];
    } else if (head === 'receipt' && parts[1]) {
      this.view = 'receipt-detail';
      this.activeReceiptId = parts[1];
    } else if (head === 'new-receipt') {
      this.view = 'receipt-form';
      const preselectId = parts[1] && !parts[1].startsWith('return:') ? parts[1] : undefined;
      const returnPart = parts.find((p) => p.startsWith('return:'));
      const returnTarget = returnPart === 'return:pos' ? 'pos' : 'stock-list';
      this.pendingPreselectProductId = preselectId;
      this.pendingReturnTarget = returnTarget;
    }
  }

  private pendingPreselectProductId?: string;
  private pendingReturnTarget?: 'pos' | 'stock-list' | 'receipts-list' | 'product-detail' | 'receipt-detail';

  public async render(): Promise<void> {
    await this.reloadData();

    if (this.view === 'receipt-form' && !this.draft) {
      this.startNewReceiptDraft(this.pendingPreselectProductId, this.pendingReturnTarget || 'stock-list');
      this.pendingPreselectProductId = undefined;
      this.pendingReturnTarget = undefined;
    }

    this.renderCurrentView();
  }

  private async reloadData(): Promise<void> {
    await inventoryService.init();
    const [products, orders] = await Promise.all([
      productService.getAllProducts(),
      orderService.getAllOrders(),
    ]);

    this.products = products;
    this.productsMap = new Map(products.map((p) => [p.id, p]));
    this.stockMap = await inventoryService.getAllStockSummaries(products, orders);

    for (const p of products) {
      if (!p.imageUrl || this.imageCache.has(p.id)) continue;
      const url = await imageService.resolveImageUrl(p.imageUrl);
      if (url) this.imageCache.set(p.id, url);
    }
  }

  private renderCorruptedBanner(): string {
    if (!inventoryService.isCorrupted()) return '';
    return `
      <div class="inventory-alert-banner is-error" role="alert">
        <div>
          <strong>Không thể đọc tệp kho hàng (inventory.json):</strong>
          <span>${escapeHtml(inventoryService.getErrorMessage())}</span>
        </div>
        <div class="inventory-alert-sub">
          Tệp gốc được giữ nguyên không ghi đè. Các thao tác nhập hàng, điều chỉnh tồn và ghi/sửa đơn đang tạm khóa cho tới khi xử lý.
        </div>
      </div>
    `;
  }

  private renderMainHeader(): string {
    const isStockTab = this.view === 'stock-list';
    const isReceiptsTab = this.view === 'receipts-list';
    const isCorrupted = inventoryService.isCorrupted();

    return `
      <div class="inventory-top-bar">
        <div class="inventory-tabs" role="tablist" aria-label="Chế độ xem kho hàng">
          <button
            type="button"
            role="tab"
            aria-selected="${isStockTab}"
            class="inventory-tab-btn ${isStockTab ? 'active' : ''}"
            data-inv-tab="stock-list"
          >
            Tồn kho
          </button>
          <button
            type="button"
            role="tab"
            aria-selected="${isReceiptsTab}"
            class="inventory-tab-btn ${isReceiptsTab ? 'active' : ''}"
            data-inv-tab="receipts-list"
          >
            Phiếu nhập
          </button>
        </div>

        <button
          type="button"
          class="btn btn-primary btn-sm"
          id="inv-btn-new-receipt"
          ${isCorrupted ? 'disabled' : ''}
        >
          ${icons.plus} <span>Nhập hàng</span>
        </button>
      </div>
    `;
  }

  private attachMainHeaderEvents(): void {
    this.container.querySelectorAll('.inventory-tab-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tab = (e.currentTarget as HTMLElement).getAttribute('data-inv-tab') as InventoryView;
        if (tab && tab !== this.view) {
          this.view = tab;
          this.renderCurrentView();
        }
      });
    });

    this.container.querySelector('#inv-btn-new-receipt')?.addEventListener('click', () => {
      if (inventoryService.isCorrupted()) return;
      this.startNewReceiptDraft(undefined, this.view === 'receipts-list' ? 'receipts-list' : 'stock-list');
      this.view = 'receipt-form';
      this.renderCurrentView();
    });
  }

  private renderCurrentView(): void {
    switch (this.view) {
      case 'stock-list':
        this.renderStockListView();
        break;
      case 'receipts-list':
        this.renderReceiptsListView();
        break;
      case 'product-detail':
        this.renderProductDetailView();
        break;
      case 'receipt-form':
        this.renderReceiptFormView();
        break;
      case 'receipt-detail':
        this.renderReceiptDetailView();
        break;
    }
  }

  private renderProductThumbHtml(product: Partial<Product> | undefined, productId: string, sizeClass = 'table-prod-thumb'): string {
    const preset = PRODUCT_IMAGE_PRESETS[getProductImagePreset(product ?? {})];
    const photo = this.imageCache.get(productId);
    return `
      <div class="${sizeClass}">
        <img class="product-preset-art" src="${preset.url}" alt="" loading="lazy" />
        ${photo ? `<img class="product-photo" src="${escapeHtml(photo)}" alt="" data-img-pid="${escapeHtml(productId)}" loading="lazy" />` : ''}
      </div>
    `;
  }

  private renderStockStatusLabel(summary: ProductStockSummary): string {
    if (!summary.tracked) return '';
    if (summary.status === 'out_of_stock') {
      return `<span class="stock-state-text is-out">Hết hàng</span>`;
    }
    if (summary.status === 'low_stock') {
      return `<span class="stock-state-text is-low">Sắp hết</span>`;
    }
    return `<span class="stock-state-text is-ok">Còn hàng</span>`;
  }

  // =========================================================================
  // VIEW 1: STOCK LIST TAB (TỒN KHO)
  // =========================================================================

  private renderStockListView(): void {
    const categories = productService.getDistinctCategories();
    if (this.stockCategory !== 'all' && !categories.includes(this.stockCategory)) {
      this.stockCategory = 'all';
    }

    this.container.innerHTML = `
      <div class="inventory-page">
        ${this.renderCorruptedBanner()}
        ${this.renderMainHeader()}

        <div class="filter-bar inventory-filter-bar">
          <div class="search-input-wrap">
            <span class="search-icon">${icons.search}</span>
            <input
              type="text"
              id="inv-stock-search"
              class="form-control"
              placeholder="Tìm tên sản phẩm, mã hàng hoặc đơn vị..."
              value="${escapeHtml(this.stockSearch)}"
              aria-label="Tìm sản phẩm trong kho"
            />
          </div>

          <select id="inv-stock-category" class="filter-select" aria-label="Lọc theo nhóm hàng">
            <option value="all" ${this.stockCategory === 'all' ? 'selected' : ''}>Tất cả nhóm hàng</option>
            ${categories
              .map(
                (c) =>
                  `<option value="${escapeHtml(c)}" ${this.stockCategory === c ? 'selected' : ''}>${escapeHtml(c)}</option>`
              )
              .join('')}
          </select>

          <select id="inv-stock-status" class="filter-select" aria-label="Lọc theo trạng thái tồn">
            <option value="all" ${this.stockStatusFilter === 'all' ? 'selected' : ''}>Tất cả trạng thái</option>
            <option value="need_restock" ${this.stockStatusFilter === 'need_restock' ? 'selected' : ''}>Cần nhập (Hết / Sắp hết)</option>
            <option value="out_of_stock" ${this.stockStatusFilter === 'out_of_stock' ? 'selected' : ''}>Hết hàng</option>
            <option value="low_stock" ${this.stockStatusFilter === 'low_stock' ? 'selected' : ''}>Sắp hết</option>
            <option value="in_stock" ${this.stockStatusFilter === 'in_stock' ? 'selected' : ''}>Còn hàng</option>
            <option value="untracked" ${this.stockStatusFilter === 'untracked' ? 'selected' : ''}>Chưa theo dõi</option>
          </select>

          <button type="button" class="btn btn-secondary btn-sm" id="inv-stock-reset" title="Đặt lại bộ lọc">
            ${icons.refresh} <span>Đặt lại</span>
          </button>
        </div>

        <div id="inv-stock-table-wrap"></div>
      </div>
    `;

    this.attachMainHeaderEvents();

    const searchEl = this.container.querySelector('#inv-stock-search') as HTMLInputElement;
    const catEl = this.container.querySelector('#inv-stock-category') as HTMLSelectElement;
    const statusEl = this.container.querySelector('#inv-stock-status') as HTMLSelectElement;

    searchEl?.addEventListener('input', () => {
      this.stockSearch = searchEl.value;
      this.renderStockTableBody();
    });

    catEl?.addEventListener('change', () => {
      this.stockCategory = catEl.value;
      this.renderStockTableBody();
    });

    statusEl?.addEventListener('change', () => {
      this.stockStatusFilter = statusEl.value as typeof this.stockStatusFilter;
      this.renderStockTableBody();
    });

    this.container.querySelector('#inv-stock-reset')?.addEventListener('click', () => {
      this.stockSearch = '';
      this.stockCategory = 'all';
      this.stockStatusFilter = 'all';
      if (searchEl) searchEl.value = '';
      if (catEl) catEl.value = 'all';
      if (statusEl) statusEl.value = 'all';
      this.renderStockTableBody();
    });

    this.renderStockTableBody();
  }

  private renderStockTableBody(): void {
    const wrap = this.container.querySelector('#inv-stock-table-wrap');
    if (!wrap) return;

    if (this.products.length === 0) {
      wrap.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">${icons.inventory}</div>
          <div class="empty-state-title">Chưa có sản phẩm nào trong kho</div>
          <p class="empty-state-desc">
            Thêm sản phẩm hoặc tạo phiếu nhập đầu tiên để bắt đầu theo dõi số lượng tồn kho.
          </p>
          <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
            <button type="button" class="btn btn-primary" id="inv-empty-start-receipt" ${inventoryService.isCorrupted() ? 'disabled' : ''}>
              ${icons.plus} <span>Nhập hàng ngay</span>
            </button>
            <button type="button" class="btn btn-secondary" id="inv-empty-add-prod">
              Thêm sản phẩm mới
            </button>
          </div>
        </div>
      `;
      wrap.querySelector('#inv-empty-start-receipt')?.addEventListener('click', () => {
        this.startNewReceiptDraft(undefined, 'stock-list');
        this.view = 'receipt-form';
        this.renderCurrentView();
      });
      wrap.querySelector('#inv-empty-add-prod')?.addEventListener('click', async () => {
        const created = await openProductFormModal();
        if (created) {
          await this.reloadData();
          this.renderStockListView();
        }
      });
      return;
    }

    const qClean = removeVietnameseTones(this.stockSearch.trim());
    const filtered = this.products.filter((p) => {
      if (this.stockCategory !== 'all' && getProductCategoryLabel(p) !== this.stockCategory) {
        return false;
      }
      const summary = this.stockMap.get(p.id);
      if (this.stockStatusFilter === 'need_restock') {
        if (!summary || !summary.tracked || (summary.status !== 'out_of_stock' && summary.status !== 'low_stock')) {
          return false;
        }
      } else if (this.stockStatusFilter !== 'all') {
        const st = summary?.status || 'untracked';
        if (st !== this.stockStatusFilter) return false;
      }

      if (qClean) {
        const nameClean = removeVietnameseTones(p.name);
        const idClean = p.id.toLowerCase();
        const catClean = removeVietnameseTones(getProductCategoryLabel(p));
        const unitClean = removeVietnameseTones(summary?.unit || getProductUnitLabel(p));
        if (!nameClean.includes(qClean) && !idClean.includes(qClean) && !catClean.includes(qClean) && !unitClean.includes(qClean)) {
          return false;
        }
      }
      return true;
    });

    // Sort: out_of_stock -> low_stock -> in_stock -> untracked, then name
    const statusRank: Record<string, number> = {
      out_of_stock: 0,
      low_stock: 1,
      in_stock: 2,
      untracked: 3,
    };
    filtered.sort((a, b) => {
      const sa = this.stockMap.get(a.id)?.status || 'untracked';
      const sb = this.stockMap.get(b.id)?.status || 'untracked';
      return (statusRank[sa] - statusRank[sb]) || a.name.localeCompare(b.name, 'vi');
    });

    if (filtered.length === 0) {
      wrap.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">${icons.search}</div>
          <div class="empty-state-title">Không tìm thấy sản phẩm khớp bộ lọc</div>
          <p class="empty-state-desc">Thử xóa từ khóa hoặc đặt lại bộ lọc trạng thái / nhóm hàng.</p>
          <button type="button" class="btn btn-secondary btn-sm" id="inv-empty-reset-stock">
            Xem tất cả sản phẩm
          </button>
        </div>
      `;
      wrap.querySelector('#inv-empty-reset-stock')?.addEventListener('click', () => {
        this.stockSearch = '';
        this.stockCategory = 'all';
        this.stockStatusFilter = 'all';
        this.renderStockListView();
      });
      return;
    }

    const trackedCount = this.products.filter((p) => this.stockMap.get(p.id)?.tracked).length;
    const untrackedBanner =
      trackedCount === 0
        ? `
      <div class="inventory-info-strip" style="margin-bottom: 12px;">
        <strong>Chưa bật theo dõi tồn kho:</strong> Chọn <strong>Nhập hàng</strong> để vừa bật theo dõi vừa ghi phiếu nhập, hoặc mở <strong>Chi tiết</strong> từng mặt hàng để khai báo tồn hiện tại.
      </div>
    `
        : '';

    wrap.innerHTML = `
      ${untrackedBanner}
      <div class="table-container">
        <table class="data-table inventory-stock-table">
          <thead>
            <tr>
              <th>Sản phẩm</th>
              <th style="width: 175px;">Tồn hiện tại</th>
              <th class="col-num" style="width: 168px;">Giá nhập gần nhất</th>
              <th class="col-actions" style="width: 176px;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((p) => this.renderStockRow(p)).join('')}
          </tbody>
        </table>
      </div>
      <div class="table-footer-meta">
        <span>Hiển thị <strong>${filtered.length}</strong> mặt hàng (${trackedCount} đang theo dõi tồn)</span>
      </div>
    `;

    showProductPhotos(wrap, (pid) => this.imageCache.delete(pid));

    wrap.querySelectorAll('.inv-stock-row').forEach((row) => {
      row.addEventListener('click', () => {
        const pid = row.getAttribute('data-pid');
        if (pid) {
          this.activeProductId = pid;
          this.view = 'product-detail';
          this.renderCurrentView();
        }
      });
    });

    wrap.querySelectorAll('.btn-inv-detail').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = (e.currentTarget as HTMLElement).getAttribute('data-pid');
        if (pid) {
          this.activeProductId = pid;
          this.view = 'product-detail';
          this.renderCurrentView();
        }
      });
    });

    wrap.querySelectorAll('.btn-inv-restock').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (inventoryService.isCorrupted()) return;
        const pid = (e.currentTarget as HTMLElement).getAttribute('data-pid');
        if (pid) {
          this.startNewReceiptDraft(pid, 'stock-list');
          this.view = 'receipt-form';
          this.renderCurrentView();
        }
      });
    });
  }

  private renderStockRow(p: Product): string {
    const summary = this.stockMap.get(p.id) || {
      productId: p.id,
      tracked: false,
      unit: getProductUnitLabel(p, ''),
      currentStock: null,
      openingStock: 0,
      totalReceived: 0,
      totalAdjusted: 0,
      totalSold: 0,
      status: 'untracked' as const,
      latestCost: null,
    };
    const catLabel = getProductCategoryLabel(p);
    const isHidden = p.isVisible === false;

    const stockCellHtml =
      summary.tracked && summary.currentStock !== null
        ? `
          <div class="stock-qty-line tabular-num">
            <strong>${escapeHtml(formatStockQuantity(summary.currentStock, summary.unit))}</strong>
          </div>
          <div>${this.renderStockStatusLabel(summary)}</div>
        `
        : `<span class="stock-untracked-label">Chưa theo dõi</span>`;

    const costCellHtml = summary.latestCost
      ? `
        <div class="money-primary tabular-num">${formatCurrency(summary.latestCost.unitCost)}</div>
        <div class="cell-sub-meta">${escapeHtml(formatDate(summary.latestCost.receiptDate))}</div>
      `
      : `<span class="cell-muted">Chưa có</span>`;

    return `
      <tr class="inv-stock-row" data-pid="${escapeHtml(p.id)}">
        <td>
          <div class="inv-product-cell">
            ${this.renderProductThumbHtml(p, p.id)}
            <div class="inv-product-cell-text">
              <div class="inv-product-title-line">
                <span class="cell-primary-title">${escapeHtml(p.name)}</span>
                <span class="code-text" style="font-size: 11px;">${escapeHtml(p.id)}</span>
              </div>
              <div class="cell-sub-meta">
                ${escapeHtml(catLabel)}${isHidden ? ' • Đang ẩn khỏi Tạo đơn' : ''}
              </div>
            </div>
          </div>
        </td>
        <td>${stockCellHtml}</td>
        <td class="col-num">${costCellHtml}</td>
        <td class="col-actions" onclick="event.stopPropagation();">
          <div class="row-actions">
            <button type="button" class="btn btn-secondary btn-sm btn-inv-detail" data-pid="${escapeHtml(p.id)}">
              Chi tiết
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-sm btn-inv-restock"
              data-pid="${escapeHtml(p.id)}"
              ${inventoryService.isCorrupted() ? 'disabled' : ''}
            >
              Nhập thêm
            </button>
          </div>
        </td>
      </tr>
    `;
  }

  // =========================================================================
  // VIEW 2: PRODUCT STOCK DETAIL & HISTORY
  // =========================================================================

  private async renderProductDetailView(): Promise<void> {
    if (!this.activeProductId) {
      this.view = 'stock-list';
      this.renderStockListView();
      return;
    }

    const product = this.productsMap.get(this.activeProductId);
    const summary = this.stockMap.get(this.activeProductId) || (await inventoryService.getStockSummary(this.activeProductId));
    const history = summary.tracked ? await inventoryService.getProductHistory(this.activeProductId) : [];
    const displayName = product?.name || this.activeProductId;
    const catLabel = product ? getProductCategoryLabel(product) : 'Không rõ nhóm';
    const unitLabel = summary.unit || (product ? getProductUnitLabel(product, '') : '');
    const isCorrupted = inventoryService.isCorrupted();

    this.container.innerHTML = `
      <div class="inventory-page">
        ${this.renderCorruptedBanner()}

        <div class="inv-subview-header">
          <button type="button" class="btn btn-secondary btn-sm" id="inv-detail-back">
            ← Quay lại Tồn kho
          </button>
          <div style="display: flex; gap: 8px; flex-wrap: wrap;">
            ${
              summary.tracked
                ? `<button type="button" class="btn btn-secondary btn-sm" id="inv-btn-adjust-stock" ${isCorrupted ? 'disabled' : ''}>
                     Điều chỉnh tồn
                   </button>`
                : ''
            }
            <button type="button" class="btn btn-primary btn-sm" id="inv-detail-restock" ${isCorrupted ? 'disabled' : ''}>
              ${icons.plus} <span>Nhập thêm</span>
            </button>
          </div>
        </div>

        <!-- Product Summary Card -->
        <div class="card inv-product-detail-card">
          <div class="inv-detail-hero">
            ${this.renderProductThumbHtml(product, this.activeProductId, 'inv-detail-thumb')}
            <div class="inv-detail-main">
              <div class="inv-detail-title-row">
                <h2 class="inv-detail-name">${escapeHtml(displayName)}</h2>
                <span class="code-text">${escapeHtml(this.activeProductId)}</span>
              </div>
              <div class="cell-sub-meta" style="margin-top: 4px;">
                Nhóm: <strong>${escapeHtml(catLabel)}</strong>
                ${unitLabel ? ` • Đơn vị tồn: <strong>${escapeHtml(unitLabel)}</strong>` : ''}
                ${product?.isVisible === false ? ' • Đang ẩn khỏi Tạo đơn' : ''}
              </div>

              <div class="inv-detail-metrics">
                <div class="inv-detail-metric">
                  <div class="inv-metric-label">Tồn hiện tại</div>
                  <div class="inv-metric-value tabular-num">
                    ${
                      summary.tracked && summary.currentStock !== null
                        ? escapeHtml(formatStockQuantity(summary.currentStock, summary.unit))
                        : '<span class="stock-untracked-label">Chưa theo dõi</span>'
                    }
                  </div>
                  <div>${this.renderStockStatusLabel(summary)}</div>
                </div>

                <div class="inv-detail-metric">
                  <div class="inv-metric-label">Giá nhập gần nhất có giá</div>
                  <div class="inv-metric-value tabular-num">
                    ${summary.latestCost ? formatCurrency(summary.latestCost.unitCost) : '<span class="cell-muted">Chưa có</span>'}
                  </div>
                  ${
                    summary.latestCost
                      ? `<div class="cell-sub-meta">Ngày ${escapeHtml(formatDate(summary.latestCost.receiptDate))} (${escapeHtml(summary.latestCost.receiptId)})</div>`
                      : ''
                  }
                </div>
              </div>
            </div>
          </div>

          ${
            !summary.tracked
              ? `
            <div class="inv-enable-tracking-box">
              <div class="inv-enable-title">Bắt đầu theo dõi tồn cho mặt hàng này</div>
              <p class="cell-sub-meta" style="margin-bottom: 10px;">
                Nhập số lượng thực tế đang có sẵn hiện tại. Các đơn bán cũ trước mốc này sẽ không bị trừ lại.
              </p>
              <form id="inv-enable-tracking-form" class="inv-enable-form">
                <div class="form-group" style="margin-bottom: 0; max-width: 180px;">
                  <label class="form-label" for="inv-opening-input">Số đếm hiện tại ${unitLabel ? `(${escapeHtml(unitLabel)})` : ''}</label>
                  <input type="number" id="inv-opening-input" class="form-control" min="0" step="1" placeholder="VD: 4" required />
                </div>
                <button type="button" class="btn btn-secondary btn-sm" id="inv-btn-start-zero">Bắt đầu từ 0</button>
                <button type="submit" class="btn btn-primary btn-sm" ${isCorrupted ? 'disabled' : ''}>
                  ${icons.check} <span>Xác nhận bật theo dõi</span>
                </button>
              </form>
              <div class="form-error" id="inv-enable-error"></div>
            </div>
          `
              : `
            <div class="inv-threshold-bar">
              <form id="inv-threshold-form" class="inv-threshold-form">
                <label class="form-label" for="inv-threshold-input" style="margin-bottom: 0;">
                  Sắp hết khi còn từ
                </label>
                <input
                  type="number"
                  id="inv-threshold-input"
                  class="form-control form-control-sm"
                  style="width: 92px;"
                  min="0"
                  step="1"
                  placeholder="Để trống"
                  value="${summary.lowStockThreshold !== undefined ? summary.lowStockThreshold : ''}"
                />
                <span class="cell-muted">${escapeHtml(summary.unit || 'đơn vị')} trở xuống</span>
                <button type="submit" class="btn btn-secondary btn-sm" ${isCorrupted ? 'disabled' : ''}>Lưu ngưỡng</button>
              </form>
              <div class="cell-sub-meta">Nếu để trống ngưỡng, hệ thống chỉ cảnh báo khi tồn bằng 0.</div>
            </div>
          `
          }
        </div>

        <!-- Stock History Ledger -->
        ${
          summary.tracked
            ? `
          <div class="card" style="padding: 0; overflow: hidden;">
            <div class="panel-header">
              <div>
                <h3 class="panel-title">Lịch sử tồn kho</h3>
                <p class="panel-subtitle">
                  Đối soát theo chứng từ hiện tại: Bắt đầu ${summary.openingStock} + Nhập ${summary.totalReceived} ${summary.totalAdjusted >= 0 ? `+ Điều chỉnh ${summary.totalAdjusted}` : `− Điều chỉnh ${Math.abs(summary.totalAdjusted)}`} − Bán ${summary.totalSold} = <strong>${summary.currentStock}</strong>${summary.unit ? ` ${escapeHtml(summary.unit)}` : ''}
                </p>
              </div>
            </div>

            ${
              history.length === 0
                ? `<div class="empty-state" style="padding: 28px;"><div class="empty-state-desc">Chưa có biến động tồn kho.</div></div>`
                : `
              <div class="table-container" style="border: none; border-radius: 0;">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th style="width: 165px;">Loại giao dịch</th>
                      <th class="col-num" style="width: 130px;">Biến động</th>
                      <th style="width: 150px;">Ngày ghi nhận</th>
                      <th>Chứng từ / Ghi chú</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${history
                      .map((entry) => {
                        const sign = entry.delta > 0 ? '+' : entry.delta < 0 ? '−' : '';
                        const deltaClass =
                          entry.type === 'opening'
                            ? ''
                            : entry.delta > 0
                              ? 'delta-positive'
                              : entry.delta < 0
                                ? 'delta-negative'
                                : '';
                        const dateStr = formatDate(entry.recordedDate);
                        const timePart = entry.recordedTime ? ` • ${entry.recordedTime}` : '';
                        const refHtml = entry.referenceId
                          ? `<button type="button" class="link-btn-sm inv-history-ref-btn" data-ref-type="${entry.referenceType}" data-ref-id="${escapeHtml(entry.referenceId)}">${escapeHtml(entry.referenceId)}</button>`
                          : `<span class="code-text" style="font-size: 11.5px; color: var(--text-muted);">${escapeHtml(entry.id)}</span>`;
                        return `
                          <tr>
                            <td><strong>${escapeHtml(entry.label)}</strong></td>
                            <td class="col-num tabular-num">
                              <span class="${deltaClass}">${sign}${Math.abs(entry.delta)}${entry.unit ? ` ${escapeHtml(entry.unit)}` : ''}</span>
                            </td>
                            <td class="cell-muted tabular-num">${escapeHtml(dateStr + timePart)}</td>
                            <td>
                              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                                ${refHtml}
                                ${entry.note ? `<span class="cell-sub-meta" style="margin: 0;">${escapeHtml(entry.note)}</span>` : ''}
                              </div>
                            </td>
                          </tr>
                        `;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>
            `
            }
          </div>
        `
            : ''
        }
      </div>
    `;

    showProductPhotos(this.container, (pid) => this.imageCache.delete(pid));

    this.container.querySelector('#inv-detail-back')?.addEventListener('click', () => {
      this.view = 'stock-list';
      this.renderCurrentView();
    });

    this.container.querySelector('#inv-detail-restock')?.addEventListener('click', () => {
      if (!this.activeProductId || isCorrupted) return;
      this.startNewReceiptDraft(this.activeProductId, 'product-detail');
      this.view = 'receipt-form';
      this.renderCurrentView();
    });

    this.container.querySelector('#inv-btn-adjust-stock')?.addEventListener('click', () => {
      if (!this.activeProductId || !summary.tracked || summary.currentStock === null) return;
      this.openAdjustStockModal(this.activeProductId, displayName, summary.unit, summary.currentStock);
    });

    // Enable tracking form
    const enableForm = this.container.querySelector('#inv-enable-tracking-form') as HTMLFormElement | null;
    const openingInput = this.container.querySelector('#inv-opening-input') as HTMLInputElement | null;
    const enableErr = this.container.querySelector('#inv-enable-error') as HTMLElement | null;

    this.container.querySelector('#inv-btn-start-zero')?.addEventListener('click', () => {
      if (openingInput) {
        openingInput.value = '0';
        openingInput.focus();
      }
    });

    enableForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!this.activeProductId || !openingInput) return;
      if (enableErr) enableErr.textContent = '';
      try {
        await inventoryService.enableTracking(this.activeProductId, openingInput.value);
        toast.show('Đã bật theo dõi tồn', `Đã bật theo dõi tồn cho "${displayName}".`, 'success');
        await this.reloadData();
        this.renderProductDetailView();
      } catch (err) {
        if (enableErr) enableErr.textContent = err instanceof Error ? err.message : String(err);
      }
    });

    // Save threshold form
    const thresholdForm = this.container.querySelector('#inv-threshold-form') as HTMLFormElement | null;
    thresholdForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!this.activeProductId) return;
      const input = this.container.querySelector('#inv-threshold-input') as HTMLInputElement;
      try {
        await inventoryService.updateLowStockThreshold(this.activeProductId, input.value);
        toast.show('Đã lưu ngưỡng', 'Đã cập nhật ngưỡng cảnh báo sắp hết.', 'success');
        await this.reloadData();
        this.renderProductDetailView();
      } catch (err) {
        toast.show('Lỗi', err instanceof Error ? err.message : String(err), 'error');
      }
    });

    // History reference links
    this.container.querySelectorAll('.inv-history-ref-btn').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const refType = (e.currentTarget as HTMLElement).getAttribute('data-ref-type');
        const refId = (e.currentTarget as HTMLElement).getAttribute('data-ref-id');
        if (!refId) return;

        if (refType === 'receipt') {
          this.activeReceiptId = refId;
          this.view = 'receipt-detail';
          this.renderCurrentView();
        } else if (refType === 'order') {
          const order = await orderService.getOrderById(refId);
          if (order) {
            showOrderDetailsModal(order, (editId) => this.onNavigate('edit-order', editId));
          } else {
            toast.show('Không tìm thấy đơn', `Đơn ${refId} không còn tồn tại trong sổ đơn.`, 'info');
          }
        }
      });
    });
  }

  private openAdjustStockModal(
    productId: string,
    productName: string,
    unit: string,
    recordedStock: number
  ): void {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    const unitSuffix = unit ? ` ${escapeHtml(unit)}` : '';

    overlay.innerHTML = `
      <div class="modal-card" style="max-width: 460px;">
        <div class="modal-header">
          <div>
            <div class="modal-kicker">Điều chỉnh tồn kho</div>
            <h3 class="modal-title">${escapeHtml(productName)}</h3>
          </div>
          <button type="button" class="modal-close-btn" id="adj-close-x" aria-label="Đóng">✕</button>
        </div>

        <form id="adj-stock-form" novalidate>
          <div class="modal-body" style="display: flex; flex-direction: column; gap: 14px;">
            <div class="adj-preview-box">
              <div>
                <div class="inv-metric-label">Tồn đang ghi → Tồn thực tế</div>
                <div class="adj-preview-values tabular-num" id="adj-preview-values">
                  <span>${recordedStock}${unitSuffix}</span>
                  <span>→</span>
                  <strong id="adj-target-val">${recordedStock}${unitSuffix}</strong>
                </div>
              </div>
              <div class="adj-delta-badge" id="adj-delta-preview">Tồn đã khớp</div>
            </div>

            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="adj-actual-input">Tồn thực tế kiểm đếm <span class="required">*</span></label>
              <input
                type="number"
                id="adj-actual-input"
                class="form-control"
                min="0"
                step="1"
                value="${recordedStock}"
                required
              />
              <div class="form-error" id="adj-err-actual"></div>
            </div>

            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="adj-reason-input">Lý do điều chỉnh <span class="required">*</span></label>
              <input
                type="text"
                id="adj-reason-input"
                class="form-control"
                placeholder="VD: Kiểm lại hàng, hỏng / mất, ghi nhầm..."
                value="Kiểm lại hàng"
                required
              />
              <div class="quick-suggest-row">
                ${ADJUSTMENT_REASON_SUGGESTIONS.map(
                  (r) => `<button type="button" class="suggest-chip adj-reason-chip" data-reason="${escapeHtml(r)}">${escapeHtml(r)}</button>`
                ).join('')}
              </div>
              <div class="form-error" id="adj-err-reason"></div>
            </div>

            <div class="form-error" id="adj-err-general"></div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="adj-cancel-btn">Hủy</button>
            <button type="submit" class="btn btn-primary" id="adj-submit-btn">
              ${icons.check} <span>Lưu điều chỉnh</span>
            </button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(overlay);

    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      previousFocus?.focus?.();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);

    overlay.querySelector('#adj-close-x')?.addEventListener('click', close);
    overlay.querySelector('#adj-cancel-btn')?.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });

    const actualInput = overlay.querySelector('#adj-actual-input') as HTMLInputElement;
    const reasonInput = overlay.querySelector('#adj-reason-input') as HTMLInputElement;
    const targetValEl = overlay.querySelector('#adj-target-val') as HTMLElement;
    const deltaEl = overlay.querySelector('#adj-delta-preview') as HTMLElement;
    const errActual = overlay.querySelector('#adj-err-actual') as HTMLElement;
    const errReason = overlay.querySelector('#adj-err-reason') as HTMLElement;
    const errGeneral = overlay.querySelector('#adj-err-general') as HTMLElement;
    const submitBtn = overlay.querySelector('#adj-submit-btn') as HTMLButtonElement;

    setTimeout(() => {
      actualInput?.focus();
      actualInput?.select();
    }, 20);

    const updatePreview = () => {
      const raw = actualInput.value.trim();
      const val = Number(raw);
      if (raw === '' || !Number.isInteger(val) || val < 0) {
        targetValEl.textContent = '—';
        deltaEl.textContent = 'Chưa hợp lệ';
        deltaEl.className = 'adj-delta-badge';
        return;
      }
      targetValEl.textContent = formatStockQuantity(val, unit);
      const delta = val - recordedStock;
      if (delta === 0) {
        deltaEl.textContent = 'Tồn đã khớp';
        deltaEl.className = 'adj-delta-badge';
      } else if (delta > 0) {
        deltaEl.textContent = `+${formatStockQuantity(delta, unit)}`;
        deltaEl.className = 'adj-delta-badge is-pos';
      } else {
        deltaEl.textContent = `−${formatStockQuantity(Math.abs(delta), unit)}`;
        deltaEl.className = 'adj-delta-badge is-neg';
      }
    };

    actualInput.addEventListener('input', updatePreview);

    overlay.querySelectorAll('.adj-reason-chip').forEach((chip) => {
      chip.addEventListener('click', (e) => {
        const val = (e.currentTarget as HTMLElement).getAttribute('data-reason') || '';
        reasonInput.value = val;
        reasonInput.focus();
      });
    });

    const form = overlay.querySelector('#adj-stock-form') as HTMLFormElement;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errActual.textContent = '';
      errReason.textContent = '';
      errGeneral.textContent = '';

      const raw = actualInput.value.trim();
      const num = Number(raw);
      if (raw === '' || !Number.isSafeInteger(num) || num < 0) {
        errActual.textContent = 'Vui lòng nhập số nguyên từ 0 trở lên.';
        actualInput.focus();
        return;
      }

      if (num === recordedStock) {
        toast.show('Tồn đã khớp', `Số đếm thực tế trùng với tồn đang ghi (${formatStockQuantity(recordedStock, unit)}).`, 'info');
        close();
        return;
      }

      const reason = reasonInput.value.trim();
      if (!reason) {
        errReason.textContent = 'Vui lòng nhập lý do điều chỉnh.';
        reasonInput.focus();
        return;
      }

      submitBtn.disabled = true;
      try {
        const res = await inventoryService.adjustStock({
          productId,
          actualStock: num,
          reason,
          expectedCurrentStock: recordedStock,
        });
        toast.show(res.unchanged ? 'Tồn đã khớp' : 'Đã điều chỉnh tồn', res.message, res.unchanged ? 'info' : 'success');
        close();
        await this.reloadData();
        this.renderProductDetailView();
      } catch (err) {
        errGeneral.textContent = err instanceof Error ? err.message : String(err);
        submitBtn.disabled = false;
      }
    });
  }

  // =========================================================================
  // VIEW 3: RECEIPT CREATE / EDIT FORM
  // =========================================================================

  private startNewReceiptDraft(
    preselectProductId?: string,
    returnTarget: DraftReceiptState['returnTarget'] = 'stock-list'
  ): void {
    const receiptId = inventoryService.generateNextReceiptId();
    const draft: DraftReceiptState = {
      mode: 'create',
      receiptId,
      receiptDate: getTodayString(),
      receiptTime: '',
      supplierName: '',
      note: '',
      lines: [],
      openingStocks: {},
      isDirty: false,
      returnTarget,
      returnProductId: preselectProductId,
    };
    this.draft = draft;
    this.prodSearchQuery = '';
    this.prodSearchHighlight = 0;

    if (preselectProductId) {
      const prod = this.productsMap.get(preselectProductId);
      if (prod) {
        this.appendProductToDraft(prod);
      }
    }
  }

  private startEditReceiptDraft(receipt: PurchaseReceipt): void {
    this.draft = {
      mode: 'edit',
      receiptId: receipt.id,
      editingReceipt: receipt,
      receiptDate: receipt.receiptDate,
      receiptTime: receipt.receiptTime || '',
      supplierName: receipt.supplierName || '',
      note: receipt.note || '',
      lines: receipt.items.map((it, idx) => ({
        uid: `line-${idx}-${Date.now()}`,
        id: it.id,
        productId: it.productId,
        productName: it.productName,
        unit: it.unit,
        quantity: String(it.quantity),
        unitCost: it.unitCost !== undefined && it.unitCost !== null ? String(it.unitCost) : '',
      })),
      openingStocks: {},
      isDirty: false,
      returnTarget: 'receipt-detail',
    };
    this.prodSearchQuery = '';
    this.prodSearchHighlight = 0;
  }

  private appendProductToDraft(product: Product): DraftReceiptLine | null {
    if (!this.draft) return null;
    const summary = this.stockMap.get(product.id);
    const unit = summary?.tracked ? summary.unit : getProductUnitLabel(product, '');
    const line: DraftReceiptLine = {
      uid: `L-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      productId: product.id,
      productName: product.name,
      unit,
      quantity: '1',
      unitCost: '',
    };
    this.draft.lines.push(line);
    this.draft.isDirty = true;
    if (!inventoryService.isTracked(product.id) && !(product.id in this.draft.openingStocks)) {
      this.draft.openingStocks[product.id] = '';
    }
    return line;
  }

  private getDraftTotalsSummary() {
    if (!this.draft) {
      return computeReceiptTotals([]);
    }
    const items = this.draft.lines.map((line) => {
      const qty = parseInt(line.quantity, 10);
      const rawCost = line.unitCost.trim();
      const parsedCost = rawCost !== '' ? Number(rawCost) : undefined;
      return {
        quantity: Number.isSafeInteger(qty) && qty > 0 ? qty : 0,
        unitCost: parsedCost !== undefined && Number.isSafeInteger(parsedCost) && parsedCost >= 0 ? parsedCost : undefined,
        unit: line.unit,
      };
    });
    try {
      return computeReceiptTotals(items);
    } catch {
      return {
        recordedTotal: 0,
        pricedLineCount: 0,
        missingPriceLineCount: items.length,
        totalLineCount: items.length,
        quantityByUnit: [],
      };
    }
  }

  private renderReceiptFormView(focusTargetSelector?: string): void {
    if (!this.draft) {
      this.startNewReceiptDraft();
    }
    const draft = this.draft!;
    const isEdit = draft.mode === 'edit';
    const isBackdated = Boolean(draft.receiptDate && draft.receiptDate < getTodayString());
    const totals = this.getDraftTotalsSummary();
    const costSummaryText = formatReceiptCostSummary(totals);
    const qtyByUnitText =
      totals.quantityByUnit.length > 0
        ? totals.quantityByUnit.map((u) => `${u.quantity} ${u.unit}`).join(' · ')
        : 'Chưa có sản phẩm';

    // Distinct untracked products currently present in the receipt
    const untrackedIds = Array.from(
      new Set(draft.lines.map((l) => l.productId).filter((pid) => !inventoryService.isTracked(pid)))
    );

    this.container.innerHTML = `
      <div class="inventory-page receipt-form-page">
        ${this.renderCorruptedBanner()}

        <div class="inv-subview-header">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <button type="button" class="btn btn-secondary btn-sm" id="rf-btn-back">
              ← ${draft.returnTarget === 'pos' ? 'Quay lại Tạo đơn' : 'Quay lại'}
            </button>
            <div>
              <h2 class="inv-subview-title">
                ${isEdit ? `Sửa phiếu nhập ${escapeHtml(draft.receiptId)}` : `Tạo phiếu nhập hàng`}
              </h2>
              <div class="cell-sub-meta">Mã phiếu dự kiến: <span class="code-text">${escapeHtml(draft.receiptId)}</span></div>
            </div>
          </div>
        </div>

        <!-- Step 1: Product Search & Add -->
        <div class="card rf-search-card">
          <label class="form-label" for="rf-product-search">Tìm và thêm sản phẩm vào phiếu nhập</label>
          <div class="rf-search-row">
            <div class="search-input-wrap" style="flex: 1; position: relative;">
              <span class="search-icon">${icons.search}</span>
              <input
                type="text"
                id="rf-product-search"
                class="form-control"
                placeholder="Gõ tên hoặc mã sản phẩm (không dấu), dùng phím ↑ ↓ Enter để chọn..."
                value="${escapeHtml(this.prodSearchQuery)}"
                autocomplete="off"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="false"
                aria-controls="rf-product-suggestions"
              />
              <div class="rf-suggestions-dropdown" id="rf-product-suggestions" role="listbox" style="display: none;"></div>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="rf-btn-new-product" style="white-space: nowrap;">
              ${icons.plus} <span>Thêm sản phẩm</span>
            </button>
          </div>
        </div>

        <!-- Step 2: Receipt Lines Table -->
        <div class="card rf-lines-card">
          <div class="rf-section-head">
            <h3>Danh sách hàng nhập (${draft.lines.length} dòng)</h3>
            <span class="cell-sub-meta">Có thể thêm nhiều dòng cùng mã nếu khác giá nhập. Giá nhập có thể để trống hoặc ghi 0 ₫.</span>
          </div>

          <div id="rf-lines-container">
            ${
              draft.lines.length === 0
                ? `
              <div class="empty-state" style="padding: 28px 16px;">
                <div class="empty-state-title" style="font-size: 15px;">Chưa chọn sản phẩm nào</div>
                <p class="empty-state-desc" style="margin-bottom: 12px;">
                  Tìm sản phẩm ở ô phía trên để thêm dòng nhập, hoặc tạo sản phẩm mới nếu chưa có trong danh mục.
                </p>
                <button type="button" class="btn btn-secondary btn-sm" id="rf-empty-add-product">
                  ${icons.plus} <span>Thêm sản phẩm mới</span>
                </button>
              </div>
            `
                : this.renderReceiptLinesTable(draft)
            }
          </div>
          <div class="form-error" id="rf-err-lines" style="margin-top: 8px;"></div>
        </div>

        <!-- Step 3: Opening Stock for Untracked Products on this Receipt -->
        ${
          untrackedIds.length > 0
            ? `
          <div class="card rf-opening-card">
            <div class="rf-section-head">
              <h3>Bật theo dõi tồn cho sản phẩm mới theo dõi</h3>
              <span class="cell-sub-meta">Số này dành cho lượng có sẵn trước khi cộng phiếu nhập này.</span>
            </div>
            <div class="rf-opening-list">
              ${untrackedIds
                .map((pid) => {
                  const prod = this.productsMap.get(pid);
                  const unit = prod ? getProductUnitLabel(prod, '') : '';
                  const val = draft.openingStocks[pid] ?? '';
                  return `
                    <div class="rf-opening-row" data-opening-pid="${escapeHtml(pid)}">
                      <div class="rf-opening-info">
                        <strong>${escapeHtml(prod?.name || pid)}</strong>
                        <span class="code-text" style="font-size: 11px; margin-left: 6px;">${escapeHtml(pid)}</span>
                      </div>
                      <div class="rf-opening-controls">
                        <label class="filter-inline-label" for="rf-open-${escapeHtml(pid)}">Tồn có sẵn trước lần nhập này:</label>
                        <input
                          type="number"
                          id="rf-open-${escapeHtml(pid)}"
                          class="form-control form-control-sm rf-opening-input"
                          data-pid="${escapeHtml(pid)}"
                          min="0"
                          step="1"
                          placeholder="Nhập số đếm..."
                          value="${escapeHtml(val)}"
                          style="width: 116px;"
                        />
                        ${unit ? `<span class="cell-muted">${escapeHtml(unit)}</span>` : ''}
                        <button type="button" class="btn btn-secondary btn-sm rf-btn-open-zero" data-pid="${escapeHtml(pid)}">
                          Bắt đầu từ 0
                        </button>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
            <div class="form-error" id="rf-err-opening" style="margin-top: 8px;"></div>
          </div>
        `
            : ''
        }

        <!-- Step 4: Receipt Metadata -->
        <div class="card rf-meta-card">
          <div class="form-grid-3">
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="rf-date">Ngày nhập <span class="required">*</span></label>
              <input
                type="date"
                id="rf-date"
                class="form-control"
                value="${escapeHtml(draft.receiptDate)}"
              />
              <div id="rf-backdate-note" class="rf-backdate-note" style="${isBackdated ? '' : 'display: none;'}">
                Ghi bù theo ngày cũ: lượng trên phiếu này vẫn sẽ cộng vào tồn đang ghi hiện tại.
              </div>
            </div>

            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="rf-time">Giờ nhập (tùy chọn)</label>
              <input
                type="time"
                id="rf-time"
                class="form-control"
                value="${escapeHtml(draft.receiptTime)}"
              />
            </div>

            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="rf-supplier">Nhà cung cấp (tùy chọn)</label>
              <input
                type="text"
                id="rf-supplier"
                class="form-control"
                placeholder="VD: Chợ hoa Hồ Thị Kỷ, Chị Lan..."
                value="${escapeHtml(draft.supplierName)}"
              />
            </div>
          </div>

          <div class="form-group" style="margin-top: 12px; margin-bottom: 0;">
            <label class="form-label" for="rf-note">Ghi chú phiếu nhập (tùy chọn)</label>
            <input
              type="text"
              id="rf-note"
              class="form-control"
              placeholder="VD: Hàng tặng kèm 2 hộp, đợt nhập dịp lễ..."
              value="${escapeHtml(draft.note)}"
            />
          </div>
        </div>

        <div class="form-error" id="rf-err-general" role="alert" style="margin-bottom: 8px;"></div>

        <!-- Sticky Bottom Summary & Primary CTA -->
        <div class="rf-sticky-footer">
          <div class="rf-footer-summary">
            <div class="rf-footer-total-label">Tổng tiền nhập</div>
            <div class="rf-footer-total-value tabular-num" id="rf-total-summary">${escapeHtml(costSummaryText)}</div>
            <div class="rf-footer-qty-meta" id="rf-qty-summary">${escapeHtml(qtyByUnitText)}</div>
          </div>

          <div class="rf-footer-actions">
            <button type="button" class="btn btn-secondary" id="rf-btn-cancel">Hủy</button>
            <button
              type="button"
              class="btn btn-primary"
              id="rf-btn-submit"
              ${this.isSubmitting || inventoryService.isCorrupted() ? 'disabled' : ''}
            >
              ${icons.check} <span>${isEdit ? 'Lưu thay đổi phiếu' : 'Ghi nhận nhập hàng'}</span>
            </button>
          </div>
        </div>
      </div>
    `;

    showProductPhotos(this.container, (pid) => this.imageCache.delete(pid));
    this.attachReceiptFormEvents();

    if (focusTargetSelector) {
      const target = this.container.querySelector<HTMLElement>(focusTargetSelector);
      if (target) {
        target.focus();
        if (target instanceof HTMLInputElement) target.select();
      }
    } else if (!isEdit && draft.lines.length === 0) {
      this.container.querySelector<HTMLInputElement>('#rf-product-search')?.focus();
    }
  }

  private renderReceiptLinesTable(draft: DraftReceiptState): string {
    return `
      <div class="table-container rf-lines-table-wrap">
        <table class="data-table rf-lines-table">
          <thead>
            <tr>
              <th>Sản phẩm</th>
              <th style="width: 112px;">Số lượng</th>
              <th style="width: 196px;">Giá nhập / đơn vị</th>
              <th class="col-num" style="width: 136px;">Thành tiền</th>
              <th class="col-actions" style="width: 58px;">Xóa</th>
            </tr>
          </thead>
          <tbody>
            ${draft.lines
              .map((line, idx) => {
                const prod = this.productsMap.get(line.productId);
                const latestCost = inventoryService.getLatestPricedCostForProduct(line.productId);
                const qty = parseInt(line.quantity, 10);
                const rawCost = line.unitCost.trim();
                const hasCost = rawCost !== '' && Number.isSafeInteger(Number(rawCost)) && Number(rawCost) >= 0;
                const lineTotalDisplay =
                  hasCost && Number.isSafeInteger(qty) && qty > 0
                    ? formatCurrency(qty * Number(rawCost))
                    : '<span class="cell-muted">Chưa ghi</span>';

                return `
                  <tr data-line-uid="${escapeHtml(line.uid)}">
                    <td>
                      <div class="inv-product-cell">
                        ${this.renderProductThumbHtml(prod, line.productId)}
                        <div class="inv-product-cell-text">
                          <div class="cell-primary-title">${escapeHtml(line.productName)}</div>
                          <div class="cell-sub-meta">
                            <span class="code-text" style="font-size: 11px;">${escapeHtml(line.productId)}</span>
                            ${line.unit ? ` • Đơn vị: ${escapeHtml(line.unit)}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <label class="sr-only" for="rf-qty-${idx}">Số lượng ${escapeHtml(line.productName)}</label>
                      <input
                        type="number"
                        id="rf-qty-${idx}"
                        class="form-control form-control-sm rf-line-qty"
                        data-uid="${escapeHtml(line.uid)}"
                        min="1"
                        step="1"
                        value="${escapeHtml(line.quantity)}"
                        style="text-align: center;"
                      />
                    </td>
                    <td>
                      <label class="sr-only" for="rf-cost-${idx}">Giá nhập ${escapeHtml(line.productName)}</label>
                      <input
                        type="number"
                        id="rf-cost-${idx}"
                        class="form-control form-control-sm rf-line-cost"
                        data-uid="${escapeHtml(line.uid)}"
                        min="0"
                        step="1000"
                        placeholder="Chưa ghi (hoặc 0)"
                        value="${escapeHtml(line.unitCost)}"
                      />
                      ${
                        latestCost
                          ? `
                        <button
                          type="button"
                          class="link-btn-sm rf-use-last-cost"
                          data-uid="${escapeHtml(line.uid)}"
                          data-cost="${latestCost.unitCost}"
                          title="Áp dụng giá nhập gần nhất đã ghi"
                        >
                          Dùng giá ${formatCurrency(latestCost.unitCost)} (${escapeHtml(formatDate(latestCost.receiptDate).slice(0, 5))})
                        </button>
                      `
                          : ''
                      }
                    </td>
                    <td class="col-num tabular-num" data-rf-line-total="${escapeHtml(line.uid)}">
                      ${lineTotalDisplay}
                    </td>
                    <td class="col-actions">
                      <button
                        type="button"
                        class="btn btn-secondary btn-sm btn-icon-danger rf-line-remove"
                        data-uid="${escapeHtml(line.uid)}"
                        aria-label="Xóa dòng ${escapeHtml(line.productName)}"
                        title="Xóa dòng này"
                      >
                        ${icons.trash}
                      </button>
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  private refreshDraftFooterTotals(): void {
    const totals = this.getDraftTotalsSummary();
    const totalEl = this.container.querySelector('#rf-total-summary');
    const qtyEl = this.container.querySelector('#rf-qty-summary');
    if (totalEl) totalEl.textContent = formatReceiptCostSummary(totals);
    if (qtyEl) {
      qtyEl.textContent =
        totals.quantityByUnit.length > 0
          ? totals.quantityByUnit.map((u) => `${u.quantity} ${u.unit}`).join(' · ')
          : 'Chưa có sản phẩm';
    }
  }

  private attachReceiptFormEvents(): void {
    const draft = this.draft;
    if (!draft) return;

    const searchInput = this.container.querySelector('#rf-product-search') as HTMLInputElement;
    const dropdown = this.container.querySelector('#rf-product-suggestions') as HTMLElement;

    const getMatchingProducts = (query: string): Product[] => {
      const qClean = removeVietnameseTones(query.trim());
      if (!qClean) return this.products.slice(0, 10);
      return this.products
        .filter((p) => {
          return (
            removeVietnameseTones(p.name).includes(qClean) ||
            p.id.toLowerCase().includes(qClean) ||
            removeVietnameseTones(getProductCategoryLabel(p)).includes(qClean)
          );
        })
        .slice(0, 10);
    };

    const selectProduct = (prod: Product) => {
      const added = this.appendProductToDraft(prod);
      this.prodSearchQuery = '';
      this.prodSearchHighlight = 0;
      if (dropdown) dropdown.style.display = 'none';
      const newIdx = draft.lines.length - 1;
      this.renderReceiptFormView(added ? `#rf-qty-${newIdx}` : undefined);
    };

    const openCreateProductFromReceipt = async () => {
      const created = await openProductFormModal({ initialName: this.prodSearchQuery.trim() || undefined });
      if (created) {
        await this.reloadData();
        const fresh = this.productsMap.get(created.id) || created;
        selectProduct(fresh);
      }
    };

    const renderSuggestions = (open: boolean) => {
      if (!dropdown) return;
      if (!open) {
        dropdown.style.display = 'none';
        searchInput?.setAttribute('aria-expanded', 'false');
        return;
      }

      const matches = getMatchingProducts(this.prodSearchQuery);
      if (this.prodSearchHighlight >= matches.length) {
        this.prodSearchHighlight = Math.max(0, matches.length - 1);
      }

      dropdown.innerHTML = `
        ${
          matches.length === 0
            ? `<div class="rf-sugg-empty">Không tìm thấy sản phẩm khớp "${escapeHtml(this.prodSearchQuery.trim())}".</div>`
            : matches
                .map((p, idx) => {
                  const summary = this.stockMap.get(p.id);
                  const unit = summary?.tracked ? summary.unit : getProductUnitLabel(p, '');
                  const stockText =
                    summary?.tracked && summary.currentStock !== null
                      ? `Tồn: ${formatStockQuantity(summary.currentStock, summary.unit)}`
                      : 'Chưa theo dõi';
                  return `
                    <button
                      type="button"
                      role="option"
                      aria-selected="${idx === this.prodSearchHighlight}"
                      class="rf-sugg-item ${idx === this.prodSearchHighlight ? 'is-highlighted' : ''}"
                      data-sugg-pid="${escapeHtml(p.id)}"
                    >
                      ${this.renderProductThumbHtml(p, p.id, 'table-prod-thumb rf-sugg-thumb')}
                      <div class="rf-sugg-main">
                        <div class="rf-sugg-name">${escapeHtml(p.name)}</div>
                        <div class="rf-sugg-meta">
                          <span class="code-text" style="font-size: 11px;">${escapeHtml(p.id)}</span>
                          ${unit ? ` • ${escapeHtml(unit)}` : ''}
                          • ${escapeHtml(stockText)}
                        </div>
                      </div>
                    </button>
                  `;
                })
                .join('')
        }
        <button type="button" class="rf-sugg-create-btn" id="rf-sugg-create-prod">
          ${icons.plus} <span>Thêm sản phẩm mới${this.prodSearchQuery.trim() ? `: "${escapeHtml(this.prodSearchQuery.trim())}"` : ''}</span>
        </button>
      `;

      dropdown.style.display = 'block';
      searchInput?.setAttribute('aria-expanded', 'true');
      showProductPhotos(dropdown, (pid) => this.imageCache.delete(pid));

      dropdown.querySelectorAll('.rf-sugg-item').forEach((item) => {
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const pid = (e.currentTarget as HTMLElement).getAttribute('data-sugg-pid');
          const prod = pid ? this.productsMap.get(pid) : undefined;
          if (prod) selectProduct(prod);
        });
      });

      dropdown.querySelector('#rf-sugg-create-prod')?.addEventListener('mousedown', (e) => {
        e.preventDefault();
        renderSuggestions(false);
        openCreateProductFromReceipt();
      });
    };

    searchInput?.addEventListener('focus', () => renderSuggestions(true));
    searchInput?.addEventListener('input', () => {
      this.prodSearchQuery = searchInput.value;
      this.prodSearchHighlight = 0;
      renderSuggestions(true);
    });
    searchInput?.addEventListener('blur', () => {
      setTimeout(() => renderSuggestions(false), 120);
    });
    searchInput?.addEventListener('keydown', (e) => {
      const matches = getMatchingProducts(this.prodSearchQuery);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (matches.length > 0) {
          this.prodSearchHighlight = (this.prodSearchHighlight + 1) % matches.length;
          renderSuggestions(true);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (matches.length > 0) {
          this.prodSearchHighlight = (this.prodSearchHighlight - 1 + matches.length) % matches.length;
          renderSuggestions(true);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (matches[this.prodSearchHighlight]) {
          selectProduct(matches[this.prodSearchHighlight]);
        } else if (this.prodSearchQuery.trim()) {
          renderSuggestions(false);
          openCreateProductFromReceipt();
        }
      } else if (e.key === 'Escape') {
        renderSuggestions(false);
      }
    });

    this.container.querySelector('#rf-btn-new-product')?.addEventListener('click', openCreateProductFromReceipt);
    this.container.querySelector('#rf-empty-add-product')?.addEventListener('click', openCreateProductFromReceipt);

    // Line events
    this.container.querySelectorAll('.rf-line-qty').forEach((input) => {
      input.addEventListener('input', (e) => {
        const el = e.currentTarget as HTMLInputElement;
        const uid = el.getAttribute('data-uid');
        const line = draft.lines.find((l) => l.uid === uid);
        if (!line) return;
        line.quantity = el.value;
        draft.isDirty = true;
        this.updateReceiptLineTotalDom(line);
        this.refreshDraftFooterTotals();
      });
    });

    this.container.querySelectorAll('.rf-line-cost').forEach((input) => {
      input.addEventListener('input', (e) => {
        const el = e.currentTarget as HTMLInputElement;
        const uid = el.getAttribute('data-uid');
        const line = draft.lines.find((l) => l.uid === uid);
        if (!line) return;
        line.unitCost = el.value;
        draft.isDirty = true;
        this.updateReceiptLineTotalDom(line);
        this.refreshDraftFooterTotals();
      });
    });

    this.container.querySelectorAll('.rf-use-last-cost').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const el = e.currentTarget as HTMLElement;
        const uid = el.getAttribute('data-uid');
        const cost = el.getAttribute('data-cost');
        const line = draft.lines.find((l) => l.uid === uid);
        if (!line || cost === null) return;
        line.unitCost = cost;
        draft.isDirty = true;
        const costInput = this.container.querySelector<HTMLInputElement>(`.rf-line-cost[data-uid="${CSS.escape(uid!)}"]`);
        if (costInput) costInput.value = cost;
        this.updateReceiptLineTotalDom(line);
        this.refreshDraftFooterTotals();
      });
    });

    this.container.querySelectorAll('.rf-line-remove').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const uid = (e.currentTarget as HTMLElement).getAttribute('data-uid');
        const idx = draft.lines.findIndex((l) => l.uid === uid);
        if (idx !== -1) {
          draft.lines.splice(idx, 1);
          draft.isDirty = true;
          this.renderReceiptFormView();
        }
      });
    });

    // Opening stock inputs
    this.container.querySelectorAll('.rf-opening-input').forEach((input) => {
      input.addEventListener('input', (e) => {
        const el = e.currentTarget as HTMLInputElement;
        const pid = el.getAttribute('data-pid');
        if (!pid) return;
        draft.openingStocks[pid] = el.value;
        draft.isDirty = true;
      });
    });

    this.container.querySelectorAll('.rf-btn-open-zero').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const pid = (e.currentTarget as HTMLElement).getAttribute('data-pid');
        if (!pid) return;
        draft.openingStocks[pid] = '0';
        draft.isDirty = true;
        const input = this.container.querySelector<HTMLInputElement>(`#rf-open-${CSS.escape(pid)}`);
        if (input) input.value = '0';
      });
    });

    // Metadata inputs
    const dateEl = this.container.querySelector('#rf-date') as HTMLInputElement;
    const backdateNote = this.container.querySelector('#rf-backdate-note') as HTMLElement;
    dateEl?.addEventListener('input', () => {
      draft.receiptDate = dateEl.value;
      draft.isDirty = true;
      if (backdateNote) {
        backdateNote.style.display = draft.receiptDate && draft.receiptDate < getTodayString() ? 'block' : 'none';
      }
    });

    const timeEl = this.container.querySelector('#rf-time') as HTMLInputElement;
    timeEl?.addEventListener('input', () => {
      draft.receiptTime = timeEl.value;
      draft.isDirty = true;
    });

    const supplierEl = this.container.querySelector('#rf-supplier') as HTMLInputElement;
    supplierEl?.addEventListener('input', () => {
      draft.supplierName = supplierEl.value;
      draft.isDirty = true;
    });

    const noteEl = this.container.querySelector('#rf-note') as HTMLInputElement;
    noteEl?.addEventListener('input', () => {
      draft.note = noteEl.value;
      draft.isDirty = true;
    });

    // Back / Cancel with dirty check
    const handleLeave = async () => {
      if (draft.isDirty) {
        const ok = await showConfirmModal({
          title: 'Bỏ dở phiếu nhập?',
          message: 'Phiếu nhập đang soạn chưa được lưu. Rời khỏi màn hình sẽ hủy các dòng vừa nhập.',
          confirmText: 'Bỏ dở',
          cancelText: 'Tiếp tục soạn',
          isDanger: true,
        });
        if (!ok) return;
      }
      const target = draft.returnTarget;
      const returnPid = draft.returnProductId;
      this.draft = undefined;
      if (target === 'pos') {
        this.onNavigate('pos');
        return;
      }
      if (target === 'product-detail' && returnPid) {
        this.activeProductId = returnPid;
        this.view = 'product-detail';
      } else if (target === 'receipt-detail' && this.activeReceiptId) {
        this.view = 'receipt-detail';
      } else if (target === 'receipts-list') {
        this.view = 'receipts-list';
      } else {
        this.view = 'stock-list';
      }
      this.renderCurrentView();
    };

    this.container.querySelector('#rf-btn-back')?.addEventListener('click', handleLeave);
    this.container.querySelector('#rf-btn-cancel')?.addEventListener('click', handleLeave);

    // Submit receipt
    this.container.querySelector('#rf-btn-submit')?.addEventListener('click', () => {
      this.handleSubmitReceiptForm();
    });
  }

  private updateReceiptLineTotalDom(line: DraftReceiptLine): void {
    const cell = this.container.querySelector(`[data-rf-line-total="${CSS.escape(line.uid)}"]`);
    if (!cell) return;
    const qty = parseInt(line.quantity, 10);
    const rawCost = line.unitCost.trim();
    const parsedCost = rawCost !== '' ? Number(rawCost) : undefined;
    if (
      parsedCost !== undefined &&
      Number.isSafeInteger(parsedCost) &&
      parsedCost >= 0 &&
      Number.isSafeInteger(qty) &&
      qty > 0
    ) {
      cell.textContent = formatCurrency(qty * parsedCost);
    } else {
      cell.innerHTML = `<span class="cell-muted">Chưa ghi</span>`;
    }
  }

  private async handleSubmitReceiptForm(): Promise<void> {
    const draft = this.draft;
    if (!draft || this.isSubmitting) return;

    const errLines = this.container.querySelector('#rf-err-lines') as HTMLElement | null;
    const errOpening = this.container.querySelector('#rf-err-opening') as HTMLElement | null;
    const errGeneral = this.container.querySelector('#rf-err-general') as HTMLElement | null;
    if (errLines) errLines.textContent = '';
    if (errOpening) errOpening.textContent = '';
    if (errGeneral) errGeneral.textContent = '';

    if (draft.lines.length === 0) {
      if (errLines) errLines.textContent = 'Vui lòng chọn ít nhất một sản phẩm để nhập hàng.';
      this.container.querySelector<HTMLInputElement>('#rf-product-search')?.focus();
      return;
    }

    // Validate quantities and unit costs
    const items: ReceiptLineInput[] = [];
    for (let i = 0; i < draft.lines.length; i++) {
      const line = draft.lines[i];
      const qty = Number(line.quantity.trim());
      if (!line.quantity.trim() || !Number.isSafeInteger(qty) || qty <= 0) {
        if (errLines) errLines.textContent = `Số lượng của "${line.productName}" (dòng ${i + 1}) phải là số nguyên dương.`;
        this.container.querySelector<HTMLInputElement>(`#rf-qty-${i}`)?.focus();
        return;
      }

      const rawCost = line.unitCost.trim();
      let unitCost: number | undefined;
      if (rawCost !== '') {
        const parsed = Number(rawCost);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          if (errLines) errLines.textContent = `Giá nhập của "${line.productName}" (dòng ${i + 1}) phải là số nguyên không âm hoặc để trống.`;
          this.container.querySelector<HTMLInputElement>(`#rf-cost-${i}`)?.focus();
          return;
        }
        unitCost = parsed;
      }

      items.push({
        id: line.id,
        productId: line.productId,
        productName: line.productName,
        unit: line.unit,
        quantity: qty,
        unitCost,
      });
    }

    // Validate opening stocks for untracked products
    const initialTracking: Record<string, InitialTrackingInput> = {};
    const untrackedIds = Array.from(
      new Set(draft.lines.map((l) => l.productId).filter((pid) => !inventoryService.isTracked(pid)))
    );
    for (const pid of untrackedIds) {
      const rawOpen = (draft.openingStocks[pid] ?? '').trim();
      const parsedOpen = Number(rawOpen);
      if (rawOpen === '' || !Number.isSafeInteger(parsedOpen) || parsedOpen < 0) {
        const pName = this.productsMap.get(pid)?.name || pid;
        if (errOpening) {
          errOpening.textContent = `Vui lòng nhập "Tồn có sẵn trước lần nhập này" cho "${pName}" (hoặc bấm "Bắt đầu từ 0").`;
        }
        this.container.querySelector<HTMLInputElement>(`#rf-open-${CSS.escape(pid)}`)?.focus();
        return;
      }
      initialTracking[pid] = { openingStock: parsedOpen };
    }

    if (!draft.receiptDate) {
      if (errGeneral) errGeneral.textContent = 'Vui lòng chọn ngày nhập hàng.';
      return;
    }

    const submitBtn = this.container.querySelector('#rf-btn-submit') as HTMLButtonElement | null;

    // If editing an existing receipt and quantities/products changed, show stock impact preview first!
    if (draft.mode === 'edit') {
      try {
        const preview = await inventoryService.previewReceiptUpdate(draft.receiptId, {
          receiptDate: draft.receiptDate,
          receiptTime: draft.receiptTime || undefined,
          supplierName: draft.supplierName || undefined,
          note: draft.note || undefined,
          items,
          initialTracking,
        });

        if (preview.hasQuantityChange) {
          const confirmed = await this.openStockImpactModal({
            title: `Xác nhận sửa phiếu ${draft.receiptId}`,
            subtitle: 'Kiểm tra tác động tồn kho trước khi lưu thay đổi:',
            impacts: preview.impacts,
            canProceed: preview.canApply,
            confirmText: 'Xác nhận lưu thay đổi',
          });
          if (!confirmed) return;
        }
      } catch (err) {
        if (errGeneral) errGeneral.textContent = err instanceof Error ? err.message : String(err);
        return;
      }
    }

    this.isSubmitting = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang lưu phiếu...';
    }

    try {
      let saved: PurchaseReceipt;
      if (draft.mode === 'create') {
        saved = await inventoryService.createReceipt({
          id: draft.receiptId,
          receiptDate: draft.receiptDate,
          receiptTime: draft.receiptTime || undefined,
          supplierName: draft.supplierName || undefined,
          note: draft.note || undefined,
          items,
          initialTracking,
        });
        toast.show('Đã ghi nhận nhập hàng', `Phiếu ${saved.id} đã được lưu và cộng vào tồn kho.`, 'success');
      } else {
        saved = await inventoryService.updateReceipt(draft.receiptId, {
          receiptDate: draft.receiptDate,
          receiptTime: draft.receiptTime || undefined,
          supplierName: draft.supplierName || undefined,
          note: draft.note || undefined,
          items,
          initialTracking,
        });
        toast.show('Đã cập nhật phiếu nhập', `Phiếu ${saved.id} đã được lưu.`, 'success');
      }

      const returnTarget = draft.returnTarget;
      const returnPid = draft.returnProductId;
      this.draft = undefined;
      this.isSubmitting = false;

      if (returnTarget === 'pos') {
        this.onNavigate('pos');
        return;
      }

      await this.reloadData();
      if (returnTarget === 'product-detail' && returnPid) {
        this.activeProductId = returnPid;
        this.view = 'product-detail';
      } else {
        this.activeReceiptId = saved.id;
        this.view = 'receipt-detail';
      }
      this.renderCurrentView();
    } catch (err) {
      this.isSubmitting = false;
      if (errGeneral) {
        errGeneral.textContent = err instanceof Error ? err.message : String(err);
      }
      if (err instanceof NegativeStockError) {
        await this.openStockImpactModal({
          title: `Không thể lưu phiếu ${draft.receiptId}`,
          subtitle: 'Thay đổi này sẽ làm tồn hiện tại của mặt hàng xuống dưới 0. Phiếu đã lưu được giữ nguyên.',
          impacts: err.impacts,
          canProceed: false,
          confirmText: 'Đóng',
        });
      }
      toast.show('Lỗi lưu phiếu nhập', err instanceof Error ? err.message : String(err), 'error');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = `${icons.check} <span>${draft.mode === 'edit' ? 'Lưu thay đổi phiếu' : 'Ghi nhận nhập hàng'}</span>`;
      }
    }
  }

  // =========================================================================
  // VIEW 4: RECEIPTS LIST TAB (PHIẾU NHẬP)
  // =========================================================================

  private async renderReceiptsListView(): Promise<void> {
    this.container.innerHTML = `
      <div class="inventory-page">
        ${this.renderCorruptedBanner()}
        ${this.renderMainHeader()}

        <div class="filter-bar inventory-filter-bar">
          <div class="search-input-wrap">
            <span class="search-icon">${icons.search}</span>
            <input
              type="text"
              id="inv-rec-search"
              class="form-control"
              placeholder="Tìm mã phiếu, tên/mã sản phẩm, nhà cung cấp..."
              value="${escapeHtml(this.receiptSearch)}"
              aria-label="Tìm phiếu nhập"
            />
          </div>

          <div class="orders-date-range">
            <input
              type="date"
              id="inv-rec-start"
              class="form-control form-control-sm"
              value="${escapeHtml(this.receiptStartDate)}"
              aria-label="Từ ngày nhập"
            />
            <span class="date-sep">–</span>
            <input
              type="date"
              id="inv-rec-end"
              class="form-control form-control-sm"
              value="${escapeHtml(this.receiptEndDate)}"
              aria-label="Đến ngày nhập"
            />
          </div>

          <select id="inv-rec-product" class="filter-select" aria-label="Lọc theo sản phẩm">
            <option value="all" ${this.receiptProductId === 'all' ? 'selected' : ''}>Tất cả sản phẩm</option>
            ${this.products
              .map(
                (p) =>
                  `<option value="${escapeHtml(p.id)}" ${this.receiptProductId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.id)})</option>`
              )
              .join('')}
          </select>

          <select id="inv-rec-status" class="filter-select" aria-label="Lọc theo trạng thái phiếu">
            <option value="active" ${this.receiptStatusFilter === 'active' ? 'selected' : ''}>Đang hiệu lực</option>
            <option value="all" ${this.receiptStatusFilter === 'all' ? 'selected' : ''}>Tất cả (gồm đã hủy)</option>
            <option value="cancelled" ${this.receiptStatusFilter === 'cancelled' ? 'selected' : ''}>Chỉ phiếu đã hủy</option>
          </select>

          <button type="button" class="btn btn-secondary btn-sm" id="inv-rec-reset" title="Đặt lại bộ lọc">
            ${icons.refresh} <span>Đặt lại</span>
          </button>
        </div>

        <div id="inv-receipts-table-wrap"></div>
      </div>
    `;

    this.attachMainHeaderEvents();

    const searchEl = this.container.querySelector('#inv-rec-search') as HTMLInputElement;
    const startEl = this.container.querySelector('#inv-rec-start') as HTMLInputElement;
    const endEl = this.container.querySelector('#inv-rec-end') as HTMLInputElement;
    const prodEl = this.container.querySelector('#inv-rec-product') as HTMLSelectElement;
    const statusEl = this.container.querySelector('#inv-rec-status') as HTMLSelectElement;

    searchEl?.addEventListener('input', () => {
      this.receiptSearch = searchEl.value;
      this.renderReceiptsTableBody();
    });
    startEl?.addEventListener('change', () => {
      this.receiptStartDate = startEl.value;
      this.renderReceiptsTableBody();
    });
    endEl?.addEventListener('change', () => {
      this.receiptEndDate = endEl.value;
      this.renderReceiptsTableBody();
    });
    prodEl?.addEventListener('change', () => {
      this.receiptProductId = prodEl.value;
      this.renderReceiptsTableBody();
    });
    statusEl?.addEventListener('change', () => {
      this.receiptStatusFilter = statusEl.value as typeof this.receiptStatusFilter;
      this.renderReceiptsTableBody();
    });

    this.container.querySelector('#inv-rec-reset')?.addEventListener('click', () => {
      this.receiptSearch = '';
      this.receiptStartDate = '';
      this.receiptEndDate = '';
      this.receiptProductId = 'all';
      this.receiptStatusFilter = 'active';
      if (searchEl) searchEl.value = '';
      if (startEl) startEl.value = '';
      if (endEl) endEl.value = '';
      if (prodEl) prodEl.value = 'all';
      if (statusEl) statusEl.value = 'active';
      this.renderReceiptsTableBody();
    });

    await this.renderReceiptsTableBody();
  }

  private async renderReceiptsTableBody(): Promise<void> {
    const wrap = this.container.querySelector('#inv-receipts-table-wrap');
    if (!wrap) return;

    const receipts = await inventoryService.getAllReceipts({
      searchQuery: this.receiptSearch,
      startDate: this.receiptStartDate || undefined,
      endDate: this.receiptEndDate || undefined,
      productId: this.receiptProductId,
      status: this.receiptStatusFilter,
    });

    if (receipts.length === 0) {
      const hasFilters = Boolean(
        this.receiptSearch.trim() ||
          this.receiptStartDate ||
          this.receiptEndDate ||
          this.receiptProductId !== 'all' ||
          this.receiptStatusFilter !== 'active'
      );
      wrap.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">${icons.inventory}</div>
          <div class="empty-state-title">${hasFilters ? 'Không tìm thấy phiếu nhập khớp bộ lọc' : 'Chưa có phiếu nhập nào'}</div>
          <p class="empty-state-desc">
            ${hasFilters ? 'Thử xóa từ khóa hoặc mở rộng khoảng ngày nhập.' : 'Ghi phiếu nhập đầu tiên để cập nhật số lượng hàng sẵn bán.'}
          </p>
          <div style="display: flex; gap: 10px; justify-content: center;">
            ${hasFilters ? `<button type="button" class="btn btn-secondary btn-sm" id="inv-rec-empty-reset">Đặt lại bộ lọc</button>` : ''}
            <button type="button" class="btn btn-primary btn-sm" id="inv-rec-empty-new" ${inventoryService.isCorrupted() ? 'disabled' : ''}>
              ${icons.plus} <span>Nhập hàng</span>
            </button>
          </div>
        </div>
      `;
      wrap.querySelector('#inv-rec-empty-reset')?.addEventListener('click', () => {
        this.receiptSearch = '';
        this.receiptStartDate = '';
        this.receiptEndDate = '';
        this.receiptProductId = 'all';
        this.receiptStatusFilter = 'active';
        this.renderReceiptsListView();
      });
      wrap.querySelector('#inv-rec-empty-new')?.addEventListener('click', () => {
        this.startNewReceiptDraft(undefined, 'receipts-list');
        this.view = 'receipt-form';
        this.renderCurrentView();
      });
      return;
    }

    wrap.innerHTML = `
      <div class="table-container">
        <table class="data-table inventory-receipts-table">
          <thead>
            <tr>
              <th style="width: 126px;">Ngày nhập</th>
              <th style="width: 112px;">Mã phiếu</th>
              <th>Nhà cung cấp / Hàng nhập</th>
              <th class="col-num" style="width: 185px;">Tiền nhập</th>
              <th class="col-actions" style="width: 132px;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${receipts.map((r) => this.renderReceiptRow(r)).join('')}
          </tbody>
        </table>
      </div>
      <div class="table-footer-meta">
        <span>Hiển thị <strong>${receipts.length}</strong> phiếu nhập</span>
      </div>
    `;

    wrap.querySelectorAll('.inv-receipt-row').forEach((row) => {
      row.addEventListener('click', () => {
        const rid = row.getAttribute('data-rid');
        if (rid) {
          this.activeReceiptId = rid;
          this.view = 'receipt-detail';
          this.renderCurrentView();
        }
      });
    });

    wrap.querySelectorAll('.btn-rec-view').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rid = (e.currentTarget as HTMLElement).getAttribute('data-rid');
        if (rid) {
          this.activeReceiptId = rid;
          this.view = 'receipt-detail';
          this.renderCurrentView();
        }
      });
    });

    wrap.querySelectorAll('.btn-rec-edit').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const rid = (e.currentTarget as HTMLElement).getAttribute('data-rid');
        if (!rid || inventoryService.isCorrupted()) return;
        const receipt = await inventoryService.getReceiptById(rid);
        if (receipt && receipt.status === 'active') {
          this.activeReceiptId = rid;
          this.startEditReceiptDraft(receipt);
          this.view = 'receipt-form';
          this.renderCurrentView();
        }
      });
    });
  }

  private renderReceiptRow(r: PurchaseReceipt): string {
    const dt = formatReceiptDateTime(r.receiptDate, r.receiptTime);
    const totals = computeReceiptTotals(r.items);
    const isCancelled = r.status === 'cancelled';

    const itemsSummary = r.items
      .map((it) => `${it.quantity}${it.unit ? ` ${it.unit}` : ''} ${it.productName}`)
      .join(', ');

    const costMain =
      totals.pricedLineCount === 0
        ? `<span class="cell-muted">Chưa ghi tiền nhập</span>`
        : `<strong class="money-primary tabular-num">${formatCurrency(totals.recordedTotal)}</strong>`;
    const costSub =
      totals.pricedLineCount > 0 && totals.missingPriceLineCount > 0
        ? `<div class="cell-sub-meta">${totals.missingPriceLineCount} dòng chưa có giá</div>`
        : '';

    return `
      <tr class="inv-receipt-row ${isCancelled ? 'is-cancelled' : ''}" data-rid="${escapeHtml(r.id)}">
        <td>
          <div class="tabular-num" style="font-weight: 600;">${escapeHtml(dt.dateLabel)}</div>
          <div class="cell-sub-meta">${escapeHtml(dt.timeLabel)}</div>
        </td>
        <td>
          <div class="code-text">${escapeHtml(r.id)}</div>
          ${isCancelled ? `<div class="order-cancelled-sub">Đã hủy</div>` : ''}
        </td>
        <td>
          ${
            r.supplierName
              ? `<div class="cell-primary-title">${escapeHtml(r.supplierName)}</div>
                 <div class="cell-sub-desc" title="${escapeHtml(itemsSummary)}">${escapeHtml(itemsSummary)}</div>`
              : `<div class="cell-primary-title" title="${escapeHtml(itemsSummary)}">${escapeHtml(itemsSummary)}</div>`
          }
        </td>
        <td class="col-num">
          ${costMain}
          ${costSub}
        </td>
        <td class="col-actions" onclick="event.stopPropagation();">
          <div class="row-actions">
            <button type="button" class="btn btn-secondary btn-sm btn-rec-view" data-rid="${escapeHtml(r.id)}">
              Xem
            </button>
            ${
              !isCancelled
                ? `<button type="button" class="btn btn-secondary btn-sm btn-rec-edit" data-rid="${escapeHtml(r.id)}" ${inventoryService.isCorrupted() ? 'disabled' : ''}>
                     Sửa
                   </button>`
                : ''
            }
          </div>
        </td>
      </tr>
    `;
  }

  // =========================================================================
  // VIEW 5: RECEIPT DETAIL
  // =========================================================================

  private async renderReceiptDetailView(): Promise<void> {
    if (!this.activeReceiptId) {
      this.view = 'receipts-list';
      this.renderReceiptsListView();
      return;
    }

    const receipt = await inventoryService.getReceiptById(this.activeReceiptId);
    if (!receipt) {
      toast.show('Không tìm thấy phiếu', `Phiếu nhập "${this.activeReceiptId}" không tồn tại.`, 'info');
      this.view = 'receipts-list';
      this.renderReceiptsListView();
      return;
    }

    const dt = formatReceiptDateTime(receipt.receiptDate, receipt.receiptTime);
    const totals = computeReceiptTotals(receipt.items);
    const isCancelled = receipt.status === 'cancelled';
    const isCorrupted = inventoryService.isCorrupted();

    this.container.innerHTML = `
      <div class="inventory-page">
        ${this.renderCorruptedBanner()}

        <div class="inv-subview-header">
          <button type="button" class="btn btn-secondary btn-sm" id="rd-btn-back">
            ← Quay lại Phiếu nhập
          </button>

          ${
            !isCancelled
              ? `
            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
              <button type="button" class="btn btn-secondary btn-sm" id="rd-btn-cancel-receipt" ${isCorrupted ? 'disabled' : ''}>
                Hủy phiếu
              </button>
              <button type="button" class="btn btn-primary btn-sm" id="rd-btn-edit-receipt" ${isCorrupted ? 'disabled' : ''}>
                ${icons.edit} <span>Sửa phiếu</span>
              </button>
            </div>
          `
              : ''
          }
        </div>

        <div class="card" style="margin-bottom: 16px;">
          <div class="rd-header-top">
            <div>
              <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                <h2 class="inv-detail-name">Phiếu nhập <span class="code-text" style="font-size: 18px;">${escapeHtml(receipt.id)}</span></h2>
                <span class="badge ${isCancelled ? 'badge-cancelled' : 'badge-completed'}">
                  ${isCancelled ? 'Đã hủy (tác động tồn = 0)' : 'Đang hiệu lực'}
                </span>
              </div>
              <div class="cell-sub-meta" style="margin-top: 4px;">
                Ngày nhập: <strong>${escapeHtml(dt.fullLabel)}</strong>
                ${receipt.supplierName ? ` • Nhà cung cấp: <strong>${escapeHtml(receipt.supplierName)}</strong>` : ''}
              </div>
            </div>

            <div class="rd-total-block">
              <div class="inv-metric-label">Tiền nhập phiếu này</div>
              <div class="rd-total-val tabular-num">${escapeHtml(formatReceiptCostSummary(totals))}</div>
            </div>
          </div>

          ${
            receipt.note
              ? `<div class="detail-note-box" style="margin-top: 12px; margin-bottom: 0;"><strong>Ghi chú:</strong> ${escapeHtml(receipt.note)}</div>`
              : ''
          }

          <div class="detail-audit-line" style="margin-top: 12px;">
            Tạo lúc: ${escapeHtml(formatDateTime(receipt.createdAt))}
            ${receipt.updatedAt !== receipt.createdAt ? ` • Cập nhật: ${escapeHtml(formatDateTime(receipt.updatedAt))}` : ''}
            ${receipt.cancelledAt ? ` • Đã hủy lúc: ${escapeHtml(formatDateTime(receipt.cancelledAt))}` : ''}
          </div>
        </div>

        <div class="card" style="padding: 0; overflow: hidden;">
          <div class="panel-header">
            <h3 class="panel-title">Chi tiết dòng hàng (${receipt.items.length} dòng)</h3>
          </div>
          <div class="table-container" style="border: none; border-radius: 0;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Sản phẩm</th>
                  <th class="col-num" style="width: 112px;">Số lượng</th>
                  <th class="col-num" style="width: 148px;">Giá nhập / đơn vị</th>
                  <th class="col-num" style="width: 148px;">Thành tiền</th>
                </tr>
              </thead>
              <tbody>
                ${receipt.items
                  .map((it) => {
                    const prod = this.productsMap.get(it.productId);
                    const hasCost = it.unitCost !== undefined && it.unitCost !== null;
                    return `
                      <tr>
                        <td>
                          <div class="inv-product-cell">
                            ${this.renderProductThumbHtml(prod, it.productId)}
                            <div class="inv-product-cell-text">
                              <button type="button" class="link-btn-sm rd-open-prod-btn" data-pid="${escapeHtml(it.productId)}" style="font-size: 13.5px; font-weight: 700; text-align: left;">
                                ${escapeHtml(it.productName)}
                              </button>
                              <div class="code-text" style="font-size: 11px;">${escapeHtml(it.productId)}</div>
                            </div>
                          </div>
                        </td>
                        <td class="col-num tabular-num"><strong>${escapeHtml(formatStockQuantity(it.quantity, it.unit))}</strong></td>
                        <td class="col-num tabular-num">${hasCost ? formatCurrency(it.unitCost) : '<span class="cell-muted">Chưa ghi</span>'}</td>
                        <td class="col-num tabular-num">
                          ${hasCost ? `<strong class="money-primary">${formatCurrency(it.quantity * it.unitCost!)}</strong>` : '<span class="cell-muted">Chưa ghi</span>'}
                        </td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
              <tfoot>
                <tr class="table-total-row">
                  <td colspan="3"><strong>Tổng tiền nhập đã ghi${totals.missingPriceLineCount > 0 ? ` (${totals.missingPriceLineCount} dòng chưa có giá)` : ''}</strong></td>
                  <td class="col-num tabular-num"><strong class="money-primary">${totals.pricedLineCount === 0 ? 'Chưa ghi' : formatCurrency(totals.recordedTotal)}</strong></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>
    `;

    showProductPhotos(this.container, (pid) => this.imageCache.delete(pid));

    this.container.querySelector('#rd-btn-back')?.addEventListener('click', () => {
      this.view = 'receipts-list';
      this.renderCurrentView();
    });

    this.container.querySelectorAll('.rd-open-prod-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const pid = (e.currentTarget as HTMLElement).getAttribute('data-pid');
        if (pid) {
          this.activeProductId = pid;
          this.view = 'product-detail';
          this.renderCurrentView();
        }
      });
    });

    this.container.querySelector('#rd-btn-edit-receipt')?.addEventListener('click', () => {
      if (isCorrupted || isCancelled) return;
      this.startEditReceiptDraft(receipt);
      this.view = 'receipt-form';
      this.renderCurrentView();
    });

    this.container.querySelector('#rd-btn-cancel-receipt')?.addEventListener('click', async () => {
      if (isCorrupted || isCancelled) return;
      try {
        const preview = await inventoryService.previewReceiptCancel(receipt.id);
        const confirmed = await this.openStockImpactModal({
          title: `Xác nhận hủy phiếu ${receipt.id}`,
          subtitle: preview.canCancel
            ? 'Phiếu hủy sẽ giữ nguyên dữ liệu để đối chiếu, loại khỏi tiền nhập và hoàn lại số lượng tồn bên dưới:'
            : 'Không thể hủy phiếu này vì tồn kho của mặt hàng bên dưới sẽ bị âm:',
          impacts: preview.impacts,
          canProceed: preview.canCancel,
          confirmText: 'Xác nhận hủy phiếu',
          isDanger: true,
        });
        if (!confirmed) return;

        await inventoryService.cancelReceipt(receipt.id);
        toast.show('Đã hủy phiếu nhập', `Phiếu ${receipt.id} đã chuyển sang trạng thái Đã hủy.`, 'success');
        await this.reloadData();
        this.renderReceiptDetailView();
      } catch (err) {
        toast.show('Không thể hủy phiếu', err instanceof Error ? err.message : String(err), 'error');
      }
    });
  }

  private openStockImpactModal(options: {
    title: string;
    subtitle: string;
    impacts: StockImpactPreviewItem[];
    canProceed: boolean;
    confirmText: string;
    isDanger?: boolean;
  }): Promise<boolean> {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      overlay.innerHTML = `
        <div class="modal-card" style="max-width: 560px;">
          <div class="modal-header">
            <h3 class="modal-title">${escapeHtml(options.title)}</h3>
            <button type="button" class="modal-close-btn" id="impact-close-x" aria-label="Đóng">✕</button>
          </div>

          <div class="modal-body" style="max-height: 70vh; overflow-y: auto;">
            <p style="font-size: 13.5px; color: var(--text-secondary); margin-bottom: 12px;">
              ${escapeHtml(options.subtitle)}
            </p>

            <div class="impact-list">
              ${options.impacts
                .map((item) => {
                  const unitStr = item.unit ? ` ${escapeHtml(item.unit)}` : '';
                  const deltaText =
                    item.delta > 0 ? `+${item.delta}${unitStr}` : `−${Math.abs(item.delta)}${unitStr}`;
                  return `
                    <div class="impact-row ${item.isNegative ? 'is-negative' : ''}">
                      <div class="impact-row-main">
                        <div>
                          <strong>${escapeHtml(item.productName)}</strong>
                          <span class="code-text" style="font-size: 11px; margin-left: 6px;">${escapeHtml(item.productId)}</span>
                        </div>
                        <div class="impact-numbers tabular-num">
                          <span>Hiện có: ${item.currentStock}${unitStr}</span>
                          <span class="${item.delta > 0 ? 'delta-positive' : 'delta-negative'}">(${deltaText})</span>
                          <span>→ <strong>${item.resultingStock}${unitStr}</strong></span>
                        </div>
                      </div>
                      ${
                        item.isNegative
                          ? `<div class="impact-error-note">Tồn sẽ xuống âm (${item.resultingStock}${unitStr}). Cần xử lý đơn bán hoặc điều chỉnh tồn trước.</div>`
                          : ''
                      }
                      ${
                        item.latestAdjustmentAfter
                          ? `<div class="impact-warn-note">Lưu ý: Mặt hàng đã có lần kiểm đếm gần nhất lúc ${escapeHtml(formatDateTime(item.latestAdjustmentAfter.createdAt))} (${item.latestAdjustmentAfter.previousStock} → ${item.latestAdjustmentAfter.actualStock}, lý do: ${escapeHtml(item.latestAdjustmentAfter.reason)}).</div>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="impact-cancel-btn">
              ${options.canProceed ? 'Quay lại' : 'Đóng'}
            </button>
            ${
              options.canProceed
                ? `<button type="button" class="btn ${options.isDanger ? 'btn-danger' : 'btn-primary'}" id="impact-confirm-btn">
                     ${escapeHtml(options.confirmText)}
                   </button>`
                : ''
            }
          </div>
        </div>
      `;

      document.body.appendChild(overlay);

      const close = (result: boolean) => {
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        previousFocus?.focus?.();
        resolve(result);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') close(false);
      };
      document.addEventListener('keydown', onKey);

      overlay.querySelector('#impact-close-x')?.addEventListener('click', () => close(false));
      overlay.querySelector('#impact-cancel-btn')?.addEventListener('click', () => close(false));
      overlay.querySelector('#impact-confirm-btn')?.addEventListener('click', () => close(true));
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close(false);
      });
    });
  }
}
