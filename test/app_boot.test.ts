import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

// Mock minimal browser DOM environment for Node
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

describe('Application Lifecycle & Bootstrap Verification', () => {
  test('MunKek starts with an empty catalog, order history and customer list', async () => {
    // Setup mock globals if not present
    if (typeof (globalThis as any).localStorage === 'undefined') {
      (globalThis as any).localStorage = new MockLocalStorage();
    }

    const { storageService } = await import('../src/services/storageService.ts');
    const { productService } = await import('../src/services/productService.ts');
    const { orderService } = await import('../src/services/orderService.ts');
    const { customerService } = await import('../src/services/customerService.ts');

    const status = await storageService.init();
    assert.equal(status.status, 'READY');

    assert.deepEqual(await productService.init(), []);
    assert.deepEqual(await productService.getVisibleProducts(), []);
    assert.deepEqual(await orderService.init(), []);
    assert.deepEqual(await customerService.init(), []);
  });

  test('Order Creation flow accurately stores new order', async () => {
    const { orderService } = await import('../src/services/orderService.ts');
    const { productService } = await import('../src/services/productService.ts');

    const product = await productService.addProduct({
      name: 'Sản phẩm kiểm thử',
      unitPrice: 100000,
    });

    const newOrder = await orderService.addOrder({
      items: [
        {
          productId: product.id,
          productName: product.name,
          unitPrice: product.unitPrice,
          quantity: 2,
          lineTotal: product.unitPrice * 2,
        },
      ],
      discountType: 'amount',
      discountValue: 20000,
      customerName: 'Khách Kiểm Thử Boot',
      phone: '0901234567',
    });

    assert.ok(newOrder.id.startsWith('ORD-'));
    assert.equal(newOrder.customerName, 'Khách Kiểm Thử Boot');
    assert.equal(newOrder.discountAmount, 20000);
    assert.equal(newOrder.finalTotal, product.unitPrice * 2 - 20000);

    const fetched = await orderService.getOrderById(newOrder.id);
    assert.ok(fetched);
    assert.equal(fetched?.id, newOrder.id);
  });

  test('setupDataFolder configures and returns safe default directory', async () => {
    const { storageService } = await import('../src/services/storageService.ts');
    const defaultFolder = await storageService.getDefaultSafeDataFolder();
    assert.ok(defaultFolder && typeof defaultFolder === 'string');

    await storageService.setupDataFolder('D:/TestMunKekData');
    assert.equal(storageService.getDataFolderPath(), 'D:/TestMunKekData');
    assert.equal(storageService.getStatus(), 'READY');
  });
});

