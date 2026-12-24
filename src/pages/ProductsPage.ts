import { productService } from '../services/productService.ts';
import { orderService } from '../services/orderService.ts';
import { inventoryService } from '../services/inventoryService.ts';
import { imageService, showProductPhotos } from '../services/imageService.ts';
import { type ProductStockSummary, formatStockQuantity } from '../models/Inventory.ts';
import {
  type Product,
  PRODUCT_IMAGE_PRESETS,
  PRODUCT_TYPE_BADGE_CLASSES,
  formatProductSpecialtyMeta,
  getProductCategoryLabel,
  getProductImagePreset,
  getProductUnitLabel,
} from '../models/Product.ts';
import { formatCurrency, escapeHtml } from '../utils/formatters.ts';
import { showConfirmModal } from '../components/ConfirmModal.ts';
import { openProductFormModal } from '../components/ProductFormModal.ts';
import { toast } from '../components/Toast.ts';
import { icons } from '../utils/icons.ts';

export class ProductsPage {
  private container: HTMLElement;
  private onNavigate?: (page: string, param?: string) => void;
  private searchQuery = '';
  private selectedCategory = 'all';
  private imageCache: Map<string, string> = new Map();
  private stockMap: Map<string, ProductStockSummary> = new Map();
  private referencedIds: Set<string> = new Set();

  constructor(container: HTMLElement, onNavigate?: (page: string, param?: string) => void) {
    this.container = container;
    this.onNavigate = onNavigate;
  }

  public async render(): Promise<void> {
    await inventoryService.init();
    const [products, orders] = await Promise.all([
      productService.getAllProducts(),
      orderService.getAllOrders(),
    ]);

    this.stockMap = await inventoryService.getAllStockSummaries(products, orders);
    this.referencedIds = inventoryService.getAllReferencedProductIds(orders);

    this.imageCache.clear();
    for (const p of products) {
      if (!p.imageUrl) continue;
      const url = await imageService.resolveImageUrl(p.imageUrl);
      if (url) this.imageCache.set(p.id, url);
    }

    this.renderLayout();
    this.applyFiltersAndRenderTable();
  }

  private renderLayout(): void {
    const categories = productService.getDistinctCategories();
    if (this.selectedCategory !== 'all' && !categories.includes(this.selectedCategory)) {
      this.selectedCategory = 'all';
    }

    this.container.innerHTML = `
      <!-- Carbon-style unified toolbar (search + group filter + primary action) -->
      <div class="filter-bar">
        <div class="search-input-wrap">
          <span class="search-icon">${icons.search}</span>
          <input
            type="text"
            id="products-search-input"
            class="form-control"
            placeholder="Tìm theo tên sản phẩm, mã số, nhóm hàng hoặc đơn vị..."
            value="${escapeHtml(this.searchQuery)}"
          />
        </div>

        <div class="filter-group">
          <label for="products-filter-category" class="filter-inline-label">Nhóm hàng:</label>
          <select id="products-filter-category" class="filter-select">
            <option value="all" ${this.selectedCategory === 'all' ? 'selected' : ''}>Tất cả nhóm hàng</option>
            ${categories
              .map(
                (cat) =>
                  `<option value="${escapeHtml(cat)}" ${this.selectedCategory === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`
              )
              .join('')}
          </select>
        </div>

        <button class="btn btn-secondary btn-sm" id="products-btn-reset" type="button" title="Đặt lại bộ lọc">
          ${icons.refresh} <span>Đặt lại</span>
        </button>

        <button class="btn btn-primary btn-sm" id="btn-add-product" type="button">
          ${icons.plus} <span>Thêm sản phẩm</span>
        </button>
      </div>

      <!-- Products Table Container -->
      <div id="products-table-wrapper"></div>
    `;

    this.attachToolbarEvents();
  }

  private attachToolbarEvents(): void {
    const searchInput = this.container.querySelector('#products-search-input') as HTMLInputElement;
    const categorySelect = this.container.querySelector('#products-filter-category') as HTMLSelectElement;
    const resetBtn = this.container.querySelector('#products-btn-reset');
    const addBtn = this.container.querySelector('#btn-add-product');

    addBtn?.addEventListener('click', async () => {
      const saved = await openProductFormModal();
      if (saved) await this.render();
    });

    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.applyFiltersAndRenderTable();
    });

    categorySelect?.addEventListener('change', () => {
      this.selectedCategory = categorySelect.value;
      this.applyFiltersAndRenderTable();
    });

    resetBtn?.addEventListener('click', () => {
      this.searchQuery = '';
      this.selectedCategory = 'all';
      if (searchInput) searchInput.value = '';
      if (categorySelect) categorySelect.value = 'all';
      this.applyFiltersAndRenderTable();
    });
  }

  private applyFiltersAndRenderTable(): void {
    const tableWrapper = this.container.querySelector('#products-table-wrapper');
    if (!tableWrapper) return;

    const filtered = productService.filterProducts(this.searchQuery, this.selectedCategory);

    if (filtered.length === 0) {
      tableWrapper.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">${icons.cake}</div>
          <div class="empty-state-title">Không tìm thấy sản phẩm phù hợp</div>
          <p class="empty-state-desc">
            Thử đổi từ khóa, chọn nhóm hàng khác hoặc thêm sản phẩm mới vào danh mục.
          </p>
          <div style="display: flex; gap: 10px; justify-content: center;">
            ${
              this.searchQuery || this.selectedCategory !== 'all'
                ? `<button class="btn btn-secondary" id="btn-empty-reset-products" type="button">Xem tất cả sản phẩm</button>`
                : ''
            }
            <button class="btn btn-primary" id="btn-empty-add-product" type="button">
              ${icons.plus} <span>Thêm sản phẩm mới</span>
            </button>
          </div>
        </div>
      `;
      tableWrapper.querySelector('#btn-empty-add-product')?.addEventListener('click', async () => {
        const saved = await openProductFormModal();
        if (saved) await this.render();
      });
      tableWrapper.querySelector('#btn-empty-reset-products')?.addEventListener('click', () => {
        this.searchQuery = '';
        this.selectedCategory = 'all';
        this.render();
      });
      return;
    }

    tableWrapper.innerHTML = `
      <div class="table-container">
        <table class="data-table products-table">
          <thead>
            <tr>
              <th style="width: 54px;">Ảnh</th>
              <th>Sản phẩm</th>
              <th style="width: 126px;">Nhóm hàng</th>
              <th style="width: 72px;">Đơn vị</th>
              <th class="col-num" style="width: 122px;">Giá bán</th>
              <th style="text-align: center; width: 92px;">Hiển thị</th>
              <th class="col-actions col-actions-sticky" style="width: 176px;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((p) => this.renderTableRow(p)).join('')}
          </tbody>
        </table>
      </div>
      <div class="table-footer-meta">
        <span>Hiển thị <strong>${filtered.length}</strong> sản phẩm</span>
      </div>
    `;

    showProductPhotos(tableWrapper, (productId) => this.imageCache.delete(productId));
    this.attachTableActionEvents(tableWrapper);
  }

  private renderTableRow(p: Product): string {
    const catLabel = getProductCategoryLabel(p);
    const typeClass = p.type && PRODUCT_TYPE_BADGE_CLASSES[p.type] ? PRODUCT_TYPE_BADGE_CLASSES[p.type] : 'badge-neutral';
    const unitText = getProductUnitLabel(p, '—');
    const specialtyMeta = formatProductSpecialtyMeta(p);
    const photo = this.imageCache.get(p.id);
    const preset = PRODUCT_IMAGE_PRESETS[getProductImagePreset(p)];
    const isVisible = p.isVisible !== false;
    const stock = this.stockMap.get(p.id);
    const hasRefs = this.referencedIds.has(p.id);

    const stockMeta = stock?.tracked && stock.currentStock !== null
      ? `Tồn: ${formatStockQuantity(stock.currentStock, stock.unit)}`
      : 'Chưa theo dõi tồn';

    return `
      <tr data-product-id="${escapeHtml(p.id)}">
        <td>
          <div class="table-prod-thumb">
            <img class="product-preset-art" src="${preset.url}" alt="" loading="lazy" />
            ${photo ? `<img class="product-photo" src="${escapeHtml(photo)}" alt="" data-img-pid="${escapeHtml(p.id)}" loading="lazy" />` : ''}
          </div>
        </td>
        <td>
          <div style="display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap;">
            <span class="cell-primary-title">${escapeHtml(p.name)}</span>
            <span class="code-text" style="font-size: 11px;">${escapeHtml(p.id)}</span>
          </div>
          <div class="cell-sub-meta">
            ${escapeHtml(stockMeta)}${specialtyMeta.length > 0 ? ` • ${escapeHtml(specialtyMeta.join(' • '))}` : ''}
          </div>
          ${
            p.description
              ? `<div class="cell-sub-desc" title="${escapeHtml(p.description)}">${escapeHtml(p.description)}</div>`
              : ''
          }
        </td>
        <td><span class="badge ${typeClass}">${escapeHtml(catLabel)}</span></td>
        <td class="cell-muted">${escapeHtml(unitText)}</td>
        <td class="col-num">
          <strong class="money-primary">${formatCurrency(p.unitPrice)}</strong>
          ${
            p.costPrice !== undefined
              ? `<div class="cell-sub-meta tabular-num">Vốn: ${formatCurrency(p.costPrice)}</div>`
              : ''
          }
        </td>
        <td style="text-align: center;">
          <button
            type="button"
            class="btn-toggle-visibility ${isVisible ? 'visible' : 'hidden'}"
            data-id="${escapeHtml(p.id)}"
            title="${isVisible ? 'Đang hiện trên màn hình Tạo đơn (bấm để ẩn)' : 'Đang ẩn khỏi màn hình Tạo đơn (bấm để hiện)'}"
          >
            ${isVisible ? 'Đang bán' : 'Đang ẩn'}
          </button>
        </td>
        <td class="col-actions col-actions-sticky">
          <div class="row-actions">
            <button class="btn btn-secondary btn-sm btn-product-stock" data-id="${escapeHtml(p.id)}" type="button" title="Xem chi tiết tồn kho">
              Kho
            </button>
            <button class="btn btn-secondary btn-sm btn-product-edit" data-id="${escapeHtml(p.id)}" type="button" title="Sửa sản phẩm">
              Sửa
            </button>
            ${
              hasRefs
                ? `<button class="btn btn-secondary btn-sm btn-product-hide" data-id="${escapeHtml(p.id)}" type="button" title="${isVisible ? 'Ẩn khỏi Tạo đơn (giữ lịch sử kho và đơn)' : 'Hiện lại trên Tạo đơn'}">
                     ${isVisible ? 'Ẩn' : 'Hiện'}
                   </button>`
                : `<button class="btn btn-secondary btn-sm btn-icon-danger btn-product-delete" data-id="${escapeHtml(p.id)}" type="button" aria-label="Xóa sản phẩm ${escapeHtml(p.name)}">
                     ${icons.trash} <span>Xóa</span>
                   </button>`
            }
          </div>
        </td>
      </tr>
    `;
  }

  private attachTableActionEvents(wrapper: Element): void {
    const toggleVisibility = async (id: string) => {
      const prod = await productService.getProductById(id);
      if (!prod) return;

      const nextVisible = prod.isVisible === false;
      await productService.updateProduct(id, { isVisible: nextVisible });
      toast.show(
        'Cập nhật',
        `Đã ${nextVisible ? 'hiển thị lại' : 'ẩn'} "${prod.name}" khỏi màn hình Tạo đơn. Tồn kho và lịch sử vẫn được giữ nguyên.`,
        'info'
      );
      this.applyFiltersAndRenderTable();
    };

    wrapper.querySelectorAll('.btn-toggle-visibility, .btn-product-hide').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
        if (id) await toggleVisibility(id);
      });
    });

    wrapper.querySelectorAll('.btn-product-stock').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
        if (id) this.onNavigate?.('inventory', `product|${id}`);
      });
    });

    wrapper.querySelectorAll('.btn-product-edit').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
        if (!id) return;
        const product = await productService.getProductById(id);
        if (product) {
          const saved = await openProductFormModal({ existing: product });
          if (saved) await this.render();
        }
      });
    });

    wrapper.querySelectorAll('.btn-product-delete').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
        if (!id) return;

        const product = await productService.getProductById(id);
        if (!product) return;

        const confirmed = await showConfirmModal({
          title: `Xác nhận xóa "${escapeHtml(product.name)}"`,
          message: `Bạn có chắc muốn xóa sản phẩm "${escapeHtml(product.name)}" (Mã: ${escapeHtml(product.id)}) khỏi danh mục?`,
          confirmText: 'Xóa sản phẩm',
          cancelText: 'Hủy',
          isDanger: true,
        });

        if (confirmed) {
          try {
            const success = await productService.deleteProduct(product.id);
            if (success) {
              toast.show('Đã xóa', `Đã xóa sản phẩm "${product.name}".`, 'success');
              await this.render();
            } else {
              toast.show('Lỗi', 'Không thể xóa sản phẩm.', 'error');
            }
          } catch (err) {
            toast.show('Không thể xóa hẳn', err instanceof Error ? err.message : String(err), 'warning');
          }
        }
      });
    });
  }
}
