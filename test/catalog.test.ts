import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeProduct,
  getProductCategoryLabel,
  getProductImagePreset,
  getProductUnitLabel,
  formatProductSpecialtyMeta,
  UNCATEGORIZED_LABEL,
} from '../src/models/Product.ts';
import { backupService } from '../src/services/backupService.ts';

class MockLocalStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  clear(): void {
    this.store.clear();
  }
}

if (typeof (globalThis as any).localStorage === 'undefined') {
  (globalThis as any).localStorage = new MockLocalStorage();
}

describe('Multi-Category Catalog & Backward Compatibility (Product model)', () => {
  test('chooses a suitable preset for older products and honors an explicit Other choice', () => {
    assert.equal(getProductImagePreset({ type: 'baked' }), 'cake');
    assert.equal(getProductImagePreset({ category: 'Son lì' }), 'lipstick');
    assert.equal(getProductImagePreset({ category: 'Hoa tươi' }), 'flower');
    assert.equal(getProductImagePreset({ category: 'Phụ kiện' }), 'other');
    assert.equal(getProductImagePreset({ category: 'Hoa', imagePreset: 'other' }), 'other');

    const invalid = normalizeProduct({ name: 'Hoa', category: 'Hoa', imagePreset: 'toString' });
    assert.equal(invalid.imagePreset, undefined);
    assert.equal(getProductImagePreset(invalid), 'flower');
  });

  test('persists the chosen preset independently of adding or removing a product photo', async () => {
    const { productService } = await import('../src/services/productService.ts');
    const photo = 'data:image/png;base64,dGVzdA==';
    const product = await productService.addProduct({
      name: 'Sản phẩm thử ảnh',
      unitPrice: 25000,
      category: 'Hoa',
      imagePreset: 'other',
      imageUrl: photo,
    });

    try {
      await productService.init();
      const saved = await productService.getProductById(product.id);
      assert.equal(saved?.category, 'Hoa');
      assert.equal(saved?.imagePreset, 'other');
      assert.equal(saved?.imageUrl, photo);

      await productService.updateProduct(product.id, { imagePreset: 'cake' });
      assert.equal((await productService.getProductById(product.id))?.imageUrl, photo);

      await productService.updateProduct(product.id, { imageUrl: undefined });
      await productService.init();
      const withoutPhoto = await productService.getProductById(product.id);
      assert.equal(withoutPhoto?.imagePreset, 'cake');
      assert.equal(withoutPhoto?.imageUrl, undefined);
    } finally {
      await productService.deleteProduct(product.id);
    }
  });

  test('keeps the previous photo path if saving a product fails', async (t) => {
    const { productService } = await import('../src/services/productService.ts');
    const { storageService } = await import('../src/services/storageService.ts');
    const product = await productService.addProduct({
      name: 'Sản phẩm thử đường dẫn ảnh',
      unitPrice: 25000,
      imageUrl: 'images/original.jpg',
    });
    const mockSave = t.mock.method(storageService, 'saveProducts', async () => {
      throw new Error('Lỗi ghi thử nghiệm');
    });

    try {
      await assert.rejects(
        productService.updateProduct(product.id, { imageUrl: 'images/replacement.jpg' }),
        /Lỗi ghi thử nghiệm/
      );
      assert.equal((await productService.getProductById(product.id))?.imageUrl, 'images/original.jpg');
    } finally {
      mockSave.mock.restore();
    }

    try {
      await productService.updateProduct(product.id, { imageUrl: 'images/replacement.jpg' });
      await productService.init();
      assert.equal((await productService.getProductById(product.id))?.imageUrl, 'images/replacement.jpg');
    } finally {
      await productService.deleteProduct(product.id);
    }
  });

  test('legacy mooncake products without category or unit remain readable and keep specialty attributes', () => {
    const legacyBaked = normalizeProduct({
      id: 'BTT-01',
      name: 'Thập cẩm gà quay vi cá',
      type: 'baked',
      eggCount: 2,
      weight: 200,
      unitPrice: 110000,
      costPrice: 65000,
      isAvailable: true,
      legacyExtra: 'keep_me',
    });

    assert.equal(legacyBaked.id, 'BTT-01');
    assert.equal(getProductCategoryLabel(legacyBaked), 'Bánh nướng');
    assert.equal(getProductUnitLabel(legacyBaked), 'cái');
    assert.deepEqual(formatProductSpecialtyMeta(legacyBaked), ['200g', '2 trứng']);
    assert.equal(legacyBaked.legacyExtra, 'keep_me');

    const legacySnowskin = normalizeProduct({
      id: 'BTT-06',
      name: 'Dẻo hạt sen lá dứa',
      type: 'snowskin',
      eggCount: 1,
      weight: 200,
      unitPrice: 70000,
    });
    assert.equal(getProductCategoryLabel(legacySnowskin), 'Bánh dẻo');
    assert.equal(getProductUnitLabel(legacySnowskin), 'cái');

    const legacyBox = normalizeProduct({
      id: 'BOX-01',
      name: 'Hộp quà 4 bánh',
      type: 'box',
      unitPrice: 60000,
    });
    assert.equal(getProductCategoryLabel(legacyBox), 'Vỏ hộp / Túi quà');
    assert.equal(getProductUnitLabel(legacyBox), 'hộp');
  });

  test('custom products allow empty category, unit, description, image, and omit mooncake specialty fields', () => {
    const bare = normalizeProduct({
      id: 'SP-99',
      name: 'Phụ kiện gói quà',
      unitPrice: 25000,
    });

    assert.equal(bare.category, undefined);
    assert.equal(bare.unit, undefined);
    assert.equal(getProductCategoryLabel(bare), UNCATEGORIZED_LABEL);
    assert.equal(getProductUnitLabel(bare), '');
    assert.deepEqual(formatProductSpecialtyMeta(bare), []);
  });

  test('supports multi-category products (Mooncake, Flower, Lipstick) in one order and preserves snapshots after catalog changes', async () => {
    const { productService } = await import('../src/services/productService.ts');
    const { orderService } = await import('../src/services/orderService.ts');
    const { analyticsService } = await import('../src/services/analyticsService.ts');

    await productService.init();
    await orderService.init();

    const cake = await productService.addProduct({
      name: 'Bánh Nướng Thập Cẩm Đặc Biệt',
      category: 'Bánh Trung Thu',
      unit: 'cái',
      unitPrice: 95000,
      weight: 200,
      eggCount: 1,
    });
    const flower = await productService.addProduct({
      name: 'Hoa Tulip Trắng Nhập Khẩu',
      category: 'Hoa',
      unit: 'cành',
      unitPrice: 45000,
    });
    const lipstick = await productService.addProduct({
      name: 'Son Kem Đỏ Đất',
      category: 'Son',
      unit: 'thỏi',
      unitPrice: 290000,
    });

    assert.equal(flower.category, 'Hoa');
    assert.equal(flower.unit, 'cành');
    assert.equal(lipstick.category, 'Son');
    assert.equal(lipstick.unit, 'thỏi');

    // Search unaccented Vietnamese across categories
    const flowerHits = productService.filterProducts('tulip', 'Hoa');
    assert.equal(flowerHits.length, 1);
    assert.equal(flowerHits[0].id, flower.id);

    // Create a mixed order containing Mooncake + Flower + Lipstick
    const mixedOrder = await orderService.addOrder({
      items: [
        {
          productId: cake.id,
          productName: cake.name,
          productCategory: getProductCategoryLabel(cake),
          unit: getProductUnitLabel(cake),
          unitPrice: cake.unitPrice,
          originalPrice: cake.unitPrice,
          quantity: 2,
          lineTotal: cake.unitPrice * 2,
        },
        {
          productId: flower.id,
          productName: flower.name,
          productCategory: getProductCategoryLabel(flower),
          unit: getProductUnitLabel(flower),
          unitPrice: flower.unitPrice,
          originalPrice: flower.unitPrice,
          quantity: 5,
          lineTotal: flower.unitPrice * 5,
        },
        {
          productId: lipstick.id,
          productName: lipstick.name,
          productCategory: getProductCategoryLabel(lipstick),
          unit: getProductUnitLabel(lipstick),
          unitPrice: lipstick.unitPrice,
          originalPrice: lipstick.unitPrice,
          quantity: 1,
          lineTotal: lipstick.unitPrice,
        },
      ],
      discountType: 'none',
      discountValue: 0,
    });

    assert.equal(mixedOrder.items.length, 3);
    assert.equal(mixedOrder.finalTotal, 95000 * 2 + 45000 * 5 + 290000);

    // Mutate catalog product name & price AFTER order was saved
    await productService.updateProduct(lipstick.id, {
      name: 'Son Kem Đỏ Đất (Bản Mới 2027)',
      unitPrice: 350000,
    });

    // Previously saved order must retain original sold name, price, category, and unit
    const reloadedOrder = await orderService.getOrderById(mixedOrder.id);
    assert.ok(reloadedOrder);
    const savedLipstickLine = reloadedOrder.items.find((it) => it.productId === lipstick.id);
    assert.ok(savedLipstickLine);
    assert.equal(savedLipstickLine.productName, 'Son Kem Đỏ Đất');
    assert.equal(savedLipstickLine.unitPrice, 290000);
    assert.equal(savedLipstickLine.productCategory, 'Son');
    assert.equal(savedLipstickLine.unit, 'thỏi');

    // Analytics aggregates by category and unit
    const report = await analyticsService.computeReport('all');
    const flowerCat = report.products.byCategory.find((c) => c.category === 'Hoa');
    const sonCat = report.products.byCategory.find((c) => c.category === 'Son');
    assert.ok(flowerCat);
    assert.ok(sonCat);
    assert.ok(flowerCat.quantityByUnit.some((u) => u.unit === 'cành' && u.quantity >= 5));
    assert.ok(sonCat.quantityByUnit.some((u) => u.unit === 'thỏi' && u.quantity >= 1));

    // Products CSV includes Nhóm hàng & Đơn vị with UTF-8 BOM
    const csv = backupService.generateProductsCsvContent([cake, flower, lipstick]);
    assert.ok(csv.startsWith('\uFEFF'));
    assert.ok(csv.includes('Nhóm hàng'));
    assert.ok(csv.includes('Đơn vị'));
    assert.ok(csv.includes('cành'));
    assert.ok(csv.includes('thỏi'));
  });
});
