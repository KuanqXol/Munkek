import { productService } from '../services/productService.ts';
import { imageService, showProductPhotos } from '../services/imageService.ts';
import {
  type Product,
  PRODUCT_IMAGE_PRESETS,
  PRODUCT_TYPE_BADGE_CLASSES,
  formatProductSpecialtyMeta,
  getProductCategoryLabel,
  getProductImagePreset,
  getProductUnitLabel,
  inferProductTypeFromCategory,
  isProductImagePreset,
} from '../models/Product.ts';
import { formatCurrency, escapeHtml } from '../utils/formatters.ts';
import { showConfirmModal } from '../components/ConfirmModal.ts';
import { toast } from '../components/Toast.ts';
import { icons } from '../utils/icons.ts';

export class ProductsPage {
  private container: HTMLElement;
  private searchQuery = '';
  private selectedCategory = 'all';
  private imageCache: Map<string, string> = new Map();

  constructor(container: HTMLElement, _onNavigate?: (page: string, param?: string) => void) {
    this.container = container;
  }

  public async render(): Promise<void> {
    const products = await productService.getAllProducts();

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

    addBtn?.addEventListener('click', () => {
      this.openProductModal();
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
      tableWrapper.querySelector('#btn-empty-add-product')?.addEventListener('click', () => {
        this.openProductModal();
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
              <th style="width: 132px;">Nhóm hàng</th>
              <th style="width: 78px;">Đơn vị</th>
              <th class="col-num" style="width: 130px;">Giá bán</th>
              <th style="text-align: center; width: 96px;">Hiển thị</th>
              <th class="col-actions col-actions-sticky" style="width: 128px;">Thao tác</th>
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
          ${
            specialtyMeta.length > 0
              ? `<div class="cell-sub-meta">${escapeHtml(specialtyMeta.join(' • '))}</div>`
              : ''
          }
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
            <button class="btn btn-secondary btn-sm btn-product-edit" data-id="${escapeHtml(p.id)}" type="button" title="Sửa sản phẩm">
              Sửa
            </button>
            <button class="btn btn-secondary btn-sm btn-icon-danger btn-product-delete" data-id="${escapeHtml(p.id)}" type="button" aria-label="Xóa sản phẩm ${escapeHtml(p.name)}">
              ${icons.trash} <span>Xóa</span>
            </button>
          </div>
        </td>
      </tr>
    `;
  }

  private attachTableActionEvents(wrapper: Element): void {
    wrapper.querySelectorAll('.btn-toggle-visibility').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
        if (!id) return;

        const prod = await productService.getProductById(id);
        if (!prod) return;

        const nextVisible = prod.isVisible === false ? true : false;
        await productService.updateProduct(id, { isVisible: nextVisible });
        toast.show(
          'Cập nhật',
          `Đã ${nextVisible ? 'hiển thị' : 'ẩn'} "${prod.name}" trên màn hình Tạo đơn.`,
          'info'
        );
        this.applyFiltersAndRenderTable();
      });
    });

    wrapper.querySelectorAll('.btn-product-edit').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const id = (e.currentTarget as HTMLElement).getAttribute('data-id');
        if (id) {
          const product = await productService.getProductById(id);
          if (product) {
            this.openProductModal(product);
          }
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
          message: `Bạn có chắc muốn xóa sản phẩm "${escapeHtml(product.name)}" (Mã: ${escapeHtml(product.id)}) khỏi danh mục? Các đơn đã lưu trước đó vẫn giữ nguyên thông tin sản phẩm lúc bán.`,
          confirmText: 'Xóa sản phẩm',
          cancelText: 'Hủy',
          isDanger: true,
        });

        if (confirmed) {
          const success = await productService.deleteProduct(product.id);
          if (success) {
            toast.show('Đã xóa', `Đã xóa sản phẩm "${product.name}".`, 'success');
            await this.render();
          } else {
            toast.show('Lỗi', 'Không thể xóa sản phẩm.', 'error');
          }
        }
      });
    });
  }

  /**
   * Modal to Add or Edit a Product with custom Group (Nhóm hàng), Unit (Đơn vị), and optional specialty fields
   */
  private async openProductModal(existing?: Product): Promise<void> {
    const isEdit = !!existing;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';

    const availableCategories = productService.getSuggestedCategories();
    const availableUnits = productService.getSuggestedUnits();

    let selectedImageRef = existing?.imageUrl;
    let chosenImagePreset = existing?.imagePreset;
    const initialImagePreset = getProductImagePreset(existing ?? {});
    let previewPhotoUrl = await imageService.resolveImageUrl(selectedImageRef);
    let pendingPhoto: Blob | undefined;
    let savingProduct = false;

    const currentCategory = existing
      ? existing.category || (existing.type && existing.type !== 'other' ? getProductCategoryLabel(existing) : '')
      : '';
    const currentUnit = existing ? existing.unit || getProductUnitLabel(existing, '') : '';
    const hasSpecialtyData =
      (existing?.weight !== undefined && existing.weight > 0) ||
      (existing?.eggCount !== undefined && existing.eggCount > 0);

    overlay.innerHTML = `
      <div class="modal-card" style="max-width: 580px;">
        <div class="modal-header">
          <div>
            <div class="modal-kicker">
              ${isEdit ? 'Chỉnh sửa sản phẩm' : 'Thêm sản phẩm mới'}
            </div>
            <h3 class="modal-title" style="margin-top: 2px;">
              ${isEdit ? `${escapeHtml(existing?.id)} — ${escapeHtml(existing?.name)}` : 'Thêm sản phẩm vào danh mục'}
            </h3>
          </div>
          <button class="modal-close-btn" id="modal-product-close" type="button" aria-label="Đóng">✕</button>
        </div>

        <form id="product-form" novalidate>
          <div class="modal-body" style="display: flex; flex-direction: column; gap: 14px; max-height: 72vh; overflow-y: auto;">
            <input type="file" id="prod-file-input" accept="image/png, image/jpeg, image/jpg, image/webp, image/svg+xml" style="display: none;" />

            <fieldset class="product-image-presets">
              <legend>Hình sản phẩm</legend>
              <div class="product-image-options">
                ${Object.entries(PRODUCT_IMAGE_PRESETS).map(([key, preset]) => `
                  <label class="product-image-option">
                    <input type="radio" name="product-image-preset" value="${key}" ${!selectedImageRef && initialImagePreset === key ? 'checked' : ''} />
                    <img src="${preset.url}" alt="" width="768" height="576" />
                    <span>${preset.label}</span>
                  </label>
                `).join('')}
                <button
                  type="button"
                  id="btn-pick-prod-img"
                  class="product-image-option product-image-custom"
                  aria-label="Chọn ảnh cho sản phẩm"
                  aria-pressed="${Boolean(selectedImageRef)}"
                >
                  <span class="product-image-upload-frame" aria-hidden="true">
                    <img id="prod-img-preview" alt="" ${previewPhotoUrl ? `src="${escapeHtml(previewPhotoUrl)}"` : 'hidden'} />
                    <span id="prod-upload-icon" ${previewPhotoUrl ? 'hidden' : ''}>${icons.upload}</span>
                  </span>
                  <span>Ảnh riêng</span>
                </button>
              </div>
            </fieldset>

            <div class="product-key-fields">
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="prod-name">Tên sản phẩm <span class="required">*</span></label>
                <input
                  type="text"
                  id="prod-name"
                  class="form-control"
                  placeholder="VD: Bó hoa hồng phấn"
                  value="${existing ? escapeHtml(existing.name) : ''}"
                  required
                />
                <div class="form-error" id="err-prod-name"></div>
              </div>

              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="prod-price">Giá bán (VNĐ) <span class="required">*</span></label>
                <input
                  type="number"
                  id="prod-price"
                  class="form-control"
                  placeholder="VD: 85000"
                  value="${existing ? existing.unitPrice : ''}"
                  min="0"
                  step="1000"
                  required
                />
                <div class="form-error" id="err-prod-price"></div>
              </div>
            </div>

            <!-- Nhóm hàng & Đơn vị -->
            <div class="form-grid-2">
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="prod-category">Nhóm hàng (tùy chọn)</label>
                <input
                  type="text"
                  id="prod-category"
                  list="prod-category-datalist"
                  class="form-control"
                  placeholder="VD: Bánh Trung Thu, Hoa, Son..."
                  value="${escapeHtml(currentCategory)}"
                />
                <datalist id="prod-category-datalist">
                  ${availableCategories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('')}
                </datalist>
                <div class="quick-suggest-row">
                  ${availableCategories
                    .slice(0, 6)
                    .map(
                      (cat) => `
                    <button type="button" class="suggest-chip btn-cat-chip" data-val="${escapeHtml(cat)}">
                      ${escapeHtml(cat)}
                    </button>
                  `
                    )
                    .join('')}
                </div>
              </div>

              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="prod-unit">Đơn vị (tùy chọn)</label>
                <input
                  type="text"
                  id="prod-unit"
                  list="prod-unit-datalist"
                  class="form-control"
                  placeholder="VD: cái, hộp, bó, cành, thỏi..."
                  value="${escapeHtml(currentUnit)}"
                />
                <datalist id="prod-unit-datalist">
                  ${availableUnits.map((u) => `<option value="${escapeHtml(u)}"></option>`).join('')}
                </datalist>
                <div class="quick-suggest-row">
                  ${availableUnits
                    .slice(0, 6)
                    .map(
                      (u) => `
                    <button type="button" class="suggest-chip btn-unit-chip" data-val="${escapeHtml(u)}">
                      ${escapeHtml(u)}
                    </button>
                  `
                    )
                    .join('')}
                </div>
              </div>
            </div>

            <!-- Giá vốn & Trạng thái hiển thị -->
            <div class="form-grid-2">
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="prod-cost">Giá vốn (VNĐ, tùy chọn)</label>
                <input
                  type="number"
                  id="prod-cost"
                  class="form-control"
                  placeholder="Để ước tính lãi..."
                  value="${existing?.costPrice !== undefined ? existing.costPrice : ''}"
                  min="0"
                  step="1000"
                />
              </div>
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" for="prod-visible">Hiển thị trên màn hình Tạo đơn</label>
                <select id="prod-visible" class="form-control">
                  <option value="true" ${!existing || existing.isVisible !== false ? 'selected' : ''}>Đang bán (Hiện trên Tạo đơn)</option>
                  <option value="false" ${existing && existing.isVisible === false ? 'selected' : ''}>Tạm ẩn</option>
                </select>
              </div>
            </div>

            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="prod-desc">Mô tả ngắn (tùy chọn)</label>
              <input
                type="text"
                id="prod-desc"
                class="form-control"
                placeholder="VD: Ít ngọt, màu đỏ mận, 15 cành..."
                value="${existing?.description ? escapeHtml(existing.description) : ''}"
              />
            </div>

            <!-- Optional specialty details (mooncake weight & eggCount) -->
            <details class="extra-fields-details" ${hasSpecialtyData ? 'open' : ''}>
              <summary>Thông số bổ sung (nếu là bánh: trọng lượng, số trứng...)</summary>
              <div class="form-grid-2" style="margin-top: 10px;">
                <div class="form-group" style="margin-bottom: 0;">
                  <label class="form-label" for="prod-weight">Trọng lượng (gram)</label>
                  <input
                    type="number"
                    id="prod-weight"
                    class="form-control"
                    placeholder="VD: 180, 200..."
                    value="${existing?.weight !== undefined && existing.weight > 0 ? existing.weight : ''}"
                    min="0"
                    step="10"
                  />
                </div>
                <div class="form-group" style="margin-bottom: 0;">
                  <label class="form-label" for="prod-eggs">Số trứng muối</label>
                  <input
                    type="number"
                    id="prod-eggs"
                    class="form-control"
                    placeholder="VD: 0, 1, 2..."
                    value="${existing?.eggCount !== undefined ? existing.eggCount : ''}"
                    min="0"
                    step="1"
                  />
                </div>
              </div>
            </details>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="modal-product-cancel">Hủy</button>
            <button type="submit" class="btn btn-primary" id="modal-product-submit">
              ${icons.check} <span>${isEdit ? 'Lưu cập nhật' : 'Thêm sản phẩm'}</span>
            </button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(overlay);

    const close = () => {
      if (savingProduct) return;
      document.removeEventListener('keydown', handleKeyDown);
      if (overlay.parentElement) {
        overlay.parentElement.removeChild(overlay);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handleKeyDown);

    overlay.querySelector('#modal-product-close')?.addEventListener('click', close);
    overlay.querySelector('#modal-product-cancel')?.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });

    const categoryInput = overlay.querySelector('#prod-category') as HTMLInputElement;
    const unitInput = overlay.querySelector('#prod-unit') as HTMLInputElement;

    overlay.querySelectorAll('.btn-cat-chip').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const val = (e.currentTarget as HTMLElement).getAttribute('data-val');
        if (val && categoryInput) {
          categoryInput.value = val;
          categoryInput.dispatchEvent(new Event('input', { bubbles: true }));
          // Gently suggest matching unit if unit is currently empty
          if (unitInput && !unitInput.value.trim()) {
            const lower = val.toLowerCase();
            if (lower.includes('hoa')) unitInput.value = 'bó';
            else if (lower.includes('son')) unitInput.value = 'thỏi';
            else if (lower.includes('hộp') || lower.includes('combo')) unitInput.value = 'hộp';
            else if (lower.includes('bánh')) unitInput.value = 'cái';
          }
          categoryInput.focus();
        }
      });
    });

    overlay.querySelectorAll('.btn-unit-chip').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const val = (e.currentTarget as HTMLElement).getAttribute('data-val');
        if (val && unitInput) {
          unitInput.value = val;
          unitInput.focus();
        }
      });
    });

    const fileInput = overlay.querySelector('#prod-file-input') as HTMLInputElement;
    const previewEl = overlay.querySelector('#prod-img-preview') as HTMLImageElement;
    const uploadIcon = overlay.querySelector('#prod-upload-icon') as HTMLElement;
    const uploadButton = overlay.querySelector('#btn-pick-prod-img') as HTMLButtonElement;
    const imageChoices = overlay.querySelector('.product-image-presets') as HTMLFieldSetElement;
    const presetInputs = imageChoices.querySelectorAll<HTMLInputElement>('input[name="product-image-preset"]');
    const submitButton = overlay.querySelector('#modal-product-submit') as HTMLButtonElement;
    let imageVersion = 0;

    const updateImagePreview = () => {
      const hasPhoto = Boolean(selectedImageRef || pendingPhoto);
      const preset = getProductImagePreset({
        category: categoryInput.value,
        type: existing?.type,
        imagePreset: chosenImagePreset,
      });
      uploadButton.setAttribute('aria-pressed', String(hasPhoto));
      presetInputs.forEach((input) => {
        input.checked = !hasPhoto && input.value === preset;
      });
      previewEl.hidden = !previewPhotoUrl;
      uploadIcon.hidden = Boolean(previewPhotoUrl);
      if (previewPhotoUrl) previewEl.src = previewPhotoUrl;
      else previewEl.removeAttribute('src');
    };

    const showPresetOnError = () => {
      if (!previewPhotoUrl) return;
      previewPhotoUrl = undefined;
      updateImagePreview();
    };
    previewEl.addEventListener('error', showPresetOnError);
    if (previewEl.complete && previewEl.naturalWidth === 0) showPresetOnError();

    categoryInput.addEventListener('input', updateImagePreview);

    presetInputs.forEach((input) => {
      const choosePreset = () => {
        if (!isProductImagePreset(input.value)) return;
        if (chosenImagePreset === input.value && !selectedImageRef && !pendingPhoto && !submitButton.disabled) return;
        imageVersion++;
        chosenImagePreset = input.value;
        selectedImageRef = undefined;
        pendingPhoto = undefined;
        previewPhotoUrl = undefined;
        submitButton.disabled = false;
        updateImagePreview();
      };
      input.addEventListener('click', choosePreset);
      input.addEventListener('change', choosePreset);
    });

    const handleFile = async (file: File) => {
      if (savingProduct) return;
      const version = ++imageVersion;
      submitButton.disabled = true;
      try {
        const prepared = await imageService.prepareProductPhoto(file);
        if (version !== imageVersion || !overlay.isConnected) return;
        pendingPhoto = prepared.blob;
        previewPhotoUrl = prepared.previewUrl;
        updateImagePreview();
      } catch (err) {
        if (version === imageVersion && overlay.isConnected) {
          toast.show('Lỗi', String(err instanceof Error ? err.message : err), 'error');
        }
      } finally {
        if (version === imageVersion) submitButton.disabled = false;
      }
    };

    uploadButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (file) handleFile(file);
    });

    uploadButton.addEventListener('dragover', (e) => {
      e.preventDefault();
      uploadButton.classList.add('is-dragging');
    });
    uploadButton.addEventListener('dragleave', () => {
      uploadButton.classList.remove('is-dragging');
    });
    uploadButton.addEventListener('drop', (e) => {
      e.preventDefault();
      uploadButton.classList.remove('is-dragging');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFile(file);
    });

    const form = overlay.querySelector('#product-form') as HTMLFormElement;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitButton.disabled) return;

      const nameInput = form.querySelector('#prod-name') as HTMLInputElement;
      const weightInput = form.querySelector('#prod-weight') as HTMLInputElement;
      const eggsInput = form.querySelector('#prod-eggs') as HTMLInputElement;
      const priceInput = form.querySelector('#prod-price') as HTMLInputElement;
      const costInput = form.querySelector('#prod-cost') as HTMLInputElement;
      const visibleInput = form.querySelector('#prod-visible') as HTMLSelectElement;
      const descInput = form.querySelector('#prod-desc') as HTMLInputElement;

      const errName = form.querySelector('#err-prod-name') as HTMLElement;
      const errPrice = form.querySelector('#err-prod-price') as HTMLElement;
      if (errName) errName.textContent = '';
      if (errPrice) errPrice.textContent = '';

      const name = nameInput.value.trim();
      const rawPrice = priceInput.value.trim();
      const unitPrice = Number(rawPrice);
      const category = categoryInput.value.trim() || undefined;
      const unit = unitInput.value.trim() || undefined;

      if (!name) {
        if (errName) errName.textContent = 'Vui lòng nhập tên sản phẩm.';
        nameInput.focus();
        return;
      }

      if (rawPrice === '' || isNaN(unitPrice) || unitPrice < 0) {
        if (errPrice) errPrice.textContent = 'Vui lòng nhập đơn giá hợp lệ (≥ 0).';
        priceInput.focus();
        return;
      }

      const derivedType = category
        ? inferProductTypeFromCategory(category, existing?.type || 'other')
        : existing?.type;

      const costPriceVal = costInput.value.trim() !== '' ? Math.max(0, Number(costInput.value)) : undefined;
      const weightVal = weightInput.value.trim() !== '' && Number(weightInput.value) > 0 ? Number(weightInput.value) : undefined;
      const eggVal = eggsInput.value.trim() !== '' && Number(eggsInput.value) >= 0 ? Number(eggsInput.value) : undefined;

      savingProduct = true;
      submitButton.disabled = true;
      imageChoices.disabled = true;
      let unsavedPhotoRef: string | undefined;
      try {
        if (pendingPhoto) unsavedPhotoRef = await imageService.saveProductPhoto(pendingPhoto);
        const productInput = {
          name,
          category,
          unit,
          type: derivedType,
          weight: weightVal,
          eggCount: eggVal,
          unitPrice,
          costPrice: costPriceVal,
          imageUrl: unsavedPhotoRef ?? selectedImageRef,
          imagePreset: chosenImagePreset,
          isVisible: visibleInput.value === 'true',
          description: descInput.value.trim() || undefined,
        };
        if (existing) {
          await productService.updateProduct(existing.id, productInput);
          toast.show('Thành công', `Đã cập nhật sản phẩm ${existing.id}.`, 'success');
        } else {
          const created = await productService.addProduct(productInput);
          toast.show('Thành công', `Đã thêm "${created.name}" (Mã: ${created.id}).`, 'success');
        }
      } catch (err) {
        if (unsavedPhotoRef) {
          await imageService.discardUnsavedProductPhoto(unsavedPhotoRef).catch(console.warn);
        }
        toast.show('Lỗi', err instanceof Error ? err.message : String(err), 'error');
        return;
      } finally {
        savingProduct = false;
        submitButton.disabled = false;
        imageChoices.disabled = false;
      }

      close();
      await this.render();
    });
  }
}
