import { productService } from '../services/productService.ts';
import { inventoryService } from '../services/inventoryService.ts';
import { imageService } from '../services/imageService.ts';
import {
  type Product,
  PRODUCT_IMAGE_PRESETS,
  getProductCategoryLabel,
  getProductImagePreset,
  getProductUnitLabel,
  inferProductTypeFromCategory,
  isProductImagePreset,
} from '../models/Product.ts';
import { escapeHtml } from '../utils/formatters.ts';
import { toast } from './Toast.ts';
import { icons } from '../utils/icons.ts';

export interface ProductModalOptions {
  existing?: Product;
  initialName?: string;
}

/**
 * Shared Catalog Product Create/Edit Modal.
 * Keeps the exact 5-option image selector (4 presets: Bánh/Son/Hoa/Khác + 1 Ảnh riêng),
 * locks inventory unit when a product is already stock-tracked, and restores focus on close.
 */
export async function openProductFormModal(options: ProductModalOptions = {}): Promise<Product | null> {
  const { existing, initialName } = options;
  const isEdit = !!existing;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  await inventoryService.init();
  const isTracked = existing ? inventoryService.isTracked(existing.id) : false;
  const trackedUnit = existing ? inventoryService.getTrackingConfig(existing.id)?.unit : undefined;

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
  const currentUnit = existing ? (trackedUnit ?? existing.unit ?? getProductUnitLabel(existing, '')) : '';
  const hasSpecialtyData =
    (existing?.weight !== undefined && existing.weight > 0) ||
    (existing?.eggCount !== undefined && existing.eggCount > 0);

  return new Promise<Product | null>((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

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
                  <span>Chọn ảnh sản phẩm</span>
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
                  value="${escapeHtml(existing ? existing.name : (initialName || ''))}"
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
                <label class="form-label" for="prod-unit">Đơn vị ${isTracked ? '(cố định theo kho)' : '(tùy chọn)'}</label>
                <input
                  type="text"
                  id="prod-unit"
                  list="prod-unit-datalist"
                  class="form-control"
                  placeholder="VD: cái, hộp, bó, cành, thỏi..."
                  value="${escapeHtml(currentUnit)}"
                  ${isTracked ? 'disabled' : ''}
                />
                <datalist id="prod-unit-datalist">
                  ${availableUnits.map((u) => `<option value="${escapeHtml(u)}"></option>`).join('')}
                </datalist>
                ${
                  isTracked
                    ? `<div class="field-hint">Đơn vị được giữ cố định vì sản phẩm đã theo dõi tồn. Muốn đổi quy cách đếm, hãy tạo mã hàng mới.</div>`
                    : `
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
                `
                }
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

    const close = (result: Product | null) => {
      if (savingProduct) return;
      document.removeEventListener('keydown', handleKeyDown);
      if (overlay.parentElement) {
        overlay.parentElement.removeChild(overlay);
      }
      previousFocus?.focus?.();
      resolve(result);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(null);
    };
    document.addEventListener('keydown', handleKeyDown);

    overlay.querySelector('#modal-product-close')?.addEventListener('click', () => close(null));
    overlay.querySelector('#modal-product-cancel')?.addEventListener('click', () => close(null));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close(null);
    });

    const nameField = overlay.querySelector('#prod-name') as HTMLInputElement;
    const categoryInput = overlay.querySelector('#prod-category') as HTMLInputElement;
    const unitInput = overlay.querySelector('#prod-unit') as HTMLInputElement;

    setTimeout(() => nameField?.focus(), 20);

    overlay.querySelectorAll('.btn-cat-chip').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const val = (e.currentTarget as HTMLElement).getAttribute('data-val');
        if (val && categoryInput) {
          categoryInput.value = val;
          categoryInput.dispatchEvent(new Event('input', { bubbles: true }));
          if (!isTracked && unitInput && !unitInput.value.trim()) {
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
        if (val && unitInput && !isTracked) {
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
      const unit = isTracked ? (trackedUnit || existing?.unit) : (unitInput.value.trim() || undefined);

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
      let savedProduct: Product;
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
          savedProduct = await productService.updateProduct(existing.id, productInput);
          toast.show('Thành công', `Đã cập nhật sản phẩm ${existing.id}.`, 'success');
        } else {
          savedProduct = await productService.addProduct(productInput);
          toast.show('Thành công', `Đã thêm "${savedProduct.name}" (Mã: ${savedProduct.id}).`, 'success');
        }
      } catch (err) {
        if (unsavedPhotoRef) {
          await imageService.discardUnsavedProductPhoto(unsavedPhotoRef).catch(console.warn);
        }
        toast.show('Lỗi', err instanceof Error ? err.message : String(err), 'error');
        savingProduct = false;
        submitButton.disabled = false;
        imageChoices.disabled = false;
        return;
      }

      savingProduct = false;
      close(savedProduct);
    });
  });
}
