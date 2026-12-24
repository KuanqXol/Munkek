import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  InsufficientStockError,
  NegativeStockError,
  computeReceiptTotals,
  formatReceiptCostSummary,
  parseAndValidateInventoryDocument,
} from '../src/models/Inventory.ts';
import { normalizeOrder } from '../src/models/Order.ts';
import { storageService, StaleTabWriteError } from '../src/services/storageService.ts';
import { productService } from '../src/services/productService.ts';
import { orderService } from '../src/services/orderService.ts';
import { customerService } from '../src/services/customerService.ts';
import { inventoryService } from '../src/services/inventoryService.ts';
import { analyticsService } from '../src/services/analyticsService.ts';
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

const mockStorage = new MockLocalStorage();
(globalThis as unknown as { localStorage: MockLocalStorage }).localStorage = mockStorage;

async function resetEnvironment(): Promise<void> {
  mockStorage.clear();
  await storageService.init();
  await productService.init();
  await orderService.init();
  await customerService.init(true);
  await inventoryService.init(true);
}

describe('Scenario 1: Clean Start & v1.0.1 Upgrade Compatibility', () => {
  beforeEach(resetEnvironment);

  test('clean start has empty inventory and upgrading v1.0.1 data preserves products/orders without double deduction', async () => {
    // Seed synthetic v1.0.1 dataset (no inventory.json key at all!)
    mockStorage.setItem(
      'munkek_products_data',
      JSON.stringify([
        { id: 'SON-01', name: 'Son Đỏ Mận', category: 'Son', unit: 'thỏi', unitPrice: 280000, costPrice: 120000, imageUrl: 'images/son.jpg' },
        { id: 'HOA-01', name: 'Bó Hoa Hồng', category: 'Hoa', unit: 'bó', unitPrice: 250000 },
      ])
    );
    mockStorage.setItem(
      'munkek_orders_data',
      JSON.stringify({
        schemaVersion: 2,
        updatedAt: '2026-12-01T10:00:00.000Z',
        orders: [
          {
            id: 'ORD-0001',
            orderDate: '2026-12-01',
            soldAt: '2026-12-01T09:30',
            createdAt: '2026-12-01T09:30:00.000Z',
            customerName: 'Chị Lan',
            items: [
              { productId: 'SON-01', productName: 'Son Đỏ Mận', unit: 'thỏi', quantity: 2, unitPrice: 280000, lineTotal: 560000, costPrice: 120000 },
            ],
            discountType: 'none',
            discountValue: 0,
            total: 560000,
          },
        ],
      })
    );
    mockStorage.setItem(
      'munkek_customers_data',
      JSON.stringify([{ id: 'KH-0001', name: 'Chị Lan', phone: '0901234567' }])
    );

    await productService.init();
    await orderService.init();
    await customerService.init(true);
    const invInit = await inventoryService.init(true);

    assert.equal(invInit.status, 'READY');
    assert.equal(inventoryService.hasTrackedProducts(), false);
    assert.equal((await productService.getAllProducts()).length, 2);
    assert.equal((await orderService.getAllOrders()).length, 1);
    assert.equal((await customerService.getAllCustomers()).length, 1);

    // Before tracking, product shows untracked (currentStock === null, NOT 0)
    const beforeSummary = await inventoryService.getStockSummary('SON-01');
    assert.equal(beforeSummary.tracked, false);
    assert.equal(beforeSummary.currentStock, null);
    assert.equal(beforeSummary.status, 'untracked');

    // Enable tracking with 4 opening stock AND receive 6 more in one receipt => 10 thỏi
    await inventoryService.createReceipt({
      receiptDate: '2026-12-20',
      items: [{ productId: 'SON-01', quantity: 6, unitCost: 80000 }],
      initialTracking: { 'SON-01': { openingStock: 4 } },
    });

    const afterReceipt = await inventoryService.getStockSummary('SON-01');
    assert.equal(afterReceipt.tracked, true);
    assert.equal(afterReceipt.openingStock, 4);
    assert.equal(afterReceipt.totalReceived, 6);
    assert.equal(afterReceipt.totalSold, 0, 'Legacy v1.0.1 order must NOT be deducted from opening stock');
    assert.equal(afterReceipt.currentStock, 10);

    // Record a retroactive order marked "Ghi bổ sung đơn cũ đã tính vào tồn" (excluded_opening)
    const excludedOrder = await orderService.addOrder({
      orderDate: '2026-12-18',
      soldAt: '2026-12-18T11:00',
      items: [
        {
          productId: 'SON-01',
          productName: 'Son Đỏ Mận',
          unit: 'thỏi',
          unitPrice: 280000,
          quantity: 3,
          lineTotal: 840000,
          costPrice: 120000,
        },
      ],
      discountType: 'none',
      discountValue: 0,
      stockMode: 'excluded_opening',
    });

    assert.equal(excludedOrder.stockMode, 'excluded_opening');

    // Stock MUST remain 10 (not double-deducted), while sales analytics includes both orders
    const afterExcluded = await inventoryService.getStockSummary('SON-01');
    assert.equal(afterExcluded.currentStock, 10);

    const report = await analyticsService.computeReport('all');
    assert.equal(report.overview.totalOrders, 2);
    assert.equal(report.overview.totalNetOrderValue, 560000 + 840000);
  });
});

describe('Scenario 2: Multi-Item Receipts, Missing Prices, Explicit 0 VND & Duplicate Lines', () => {
  beforeEach(resetEnvironment);

  test('reconciles 10 lipsticks x 80k + 5 flowers x 120k + 2 unpriced boxes, then updates box price to explicit 0 VND', async () => {
    const son = await productService.addProduct({ name: 'Son Đỏ Mận', category: 'Son', unit: 'thỏi', unitPrice: 250000 });
    const hoa = await productService.addProduct({ name: 'Bó Hoa Hồng', category: 'Hoa', unit: 'bó', unitPrice: 300000 });
    const hop = await productService.addProduct({ name: 'Hộp Quà 4 Bánh', category: 'Vỏ hộp', unit: 'hộp', unitPrice: 50000 });

    const receipt = await inventoryService.createReceipt({
      receiptDate: '2026-12-20',
      // supplierName and note intentionally blank
      items: [
        { productId: son.id, quantity: 10, unitCost: 80000 },
        { productId: hoa.id, quantity: 5, unitCost: 120000 },
        { productId: hop.id, quantity: 2, unitCost: undefined },
      ],
      initialTracking: {
        [son.id]: { openingStock: 0 },
        [hoa.id]: { openingStock: 0 },
        [hop.id]: { openingStock: 0 },
      },
    });

    assert.equal(receipt.supplierName, undefined);
    assert.equal(receipt.note, undefined);

    // Check individual stocks
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);
    assert.equal((await inventoryService.getStockSummary(hoa.id)).currentStock, 5);
    assert.equal((await inventoryService.getStockSummary(hop.id)).currentStock, 2);

    // Check receipt totals & wording
    const totals = computeReceiptTotals(receipt.items);
    assert.equal(totals.recordedTotal, 1400000);
    assert.equal(totals.pricedLineCount, 2);
    assert.equal(totals.missingPriceLineCount, 1);
    const summaryText = formatReceiptCostSummary(totals);
    assert.ok(summaryText.includes('1.400.000') && summaryText.includes('1 dòng chưa có giá'));

    // Check Analytics matches receipt totals & breakdown reconciles 100%
    const report1 = await analyticsService.computeReport('custom', '2026-12-01', '2026-12-31');
    assert.equal(report1.inventory.activeReceiptCount, 1);
    assert.equal(report1.inventory.recordedPurchaseTotal, 1400000);
    assert.equal(report1.inventory.missingPriceLineCount, 1);
    const breakdownSum = report1.inventory.purchasedByProduct.reduce((s, r) => s + r.recordedTotal, 0);
    assert.equal(breakdownSum, report1.inventory.recordedPurchaseTotal);

    // Units strictly separated: 10 thỏi, 5 bó, 2 hộp
    const unitMap = Object.fromEntries(report1.inventory.purchasedByUnit.map((u) => [u.unit, u.quantity]));
    assert.deepEqual(unitMap, { 'thỏi': 10, 'bó': 5, 'hộp': 2 });

    // Update box price from missing to explicit 0 VND (gifted item)
    const updated = await inventoryService.updateReceipt(receipt.id, {
      receiptDate: receipt.receiptDate,
      items: [
        { id: receipt.items[0].id, productId: son.id, quantity: 10, unitCost: 80000 },
        { id: receipt.items[1].id, productId: hoa.id, quantity: 5, unitCost: 120000 },
        { id: receipt.items[2].id, productId: hop.id, quantity: 2, unitCost: 0 },
      ],
    });

    const totalsAfter = computeReceiptTotals(updated.items);
    assert.equal(totalsAfter.recordedTotal, 1400000);
    assert.equal(totalsAfter.missingPriceLineCount, 0);
    assert.equal(totalsAfter.pricedLineCount, 3);
    assert.equal((await inventoryService.getStockSummary(hop.id)).latestCost?.unitCost, 0);

    const report2 = await analyticsService.computeReport('custom', '2026-12-01', '2026-12-31');
    assert.equal(report2.inventory.recordedPurchaseTotal, 1400000);
    assert.equal(report2.inventory.missingPriceLineCount, 0);

    // Multiple lines of the same product at different prices sum stock properly
    await inventoryService.createReceipt({
      receiptDate: '2026-12-21',
      items: [
        { productId: son.id, quantity: 3, unitCost: 75000 },
        { productId: son.id, quantity: 2, unitCost: 85000 },
      ],
    });
    const sonSummary = await inventoryService.getStockSummary(son.id);
    assert.equal(sonSummary.currentStock, 15);
    assert.equal(sonSummary.latestCost?.unitCost, 85000);
  });
});

describe('Scenario 3: Order Flows (POS & OrderForm), Edits, Cancellation, Multi-Line & Product Guards', () => {
  beforeEach(resetEnvironment);

  test('full order lifecycle: 10 -> sell 3 (7) -> edit 5 (5) -> edit non-qty (5) -> cancel (10) -> restore (5) -> delete (10)', async () => {
    const son = await productService.addProduct({
      name: 'Son Lì Đỏ Mận',
      category: 'Son',
      unit: 'thỏi',
      unitPrice: 280000,
      costPrice: 110000,
    });
    const hoa = await productService.addProduct({
      name: 'Hoa Tulip',
      category: 'Hoa',
      unit: 'bó',
      unitPrice: 220000,
    });
    const untracked = await productService.addProduct({
      name: 'Thiệp Chúc Mừng',
      category: 'Phụ kiện',
      unit: 'cái',
      unitPrice: 15000,
    });

    await inventoryService.createReceipt({
      receiptDate: '2026-12-20',
      items: [
        { productId: son.id, quantity: 10, unitCost: 80000 },
        { productId: hoa.id, quantity: 4, unitCost: 100000 },
      ],
      initialTracking: {
        [son.id]: { openingStock: 0 },
        [hoa.id]: { openingStock: 0 },
      },
    });

    // Sell 3 lipsticks
    const order = await orderService.addOrder({
      items: [
        {
          productId: son.id,
          productName: son.name,
          unit: 'thỏi',
          unitPrice: 280000,
          costPrice: 110000,
          quantity: 3,
          lineTotal: 840000,
        },
      ],
      discountType: 'none',
      discountValue: 0,
    });
    const originalStockTs = order.stockTimestamp;
    assert.ok(originalStockTs);
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 7);

    // Edit qty 3 -> 5 (deducts 2 more => 5)
    await orderService.updateOrder(order.id, {
      items: [
        {
          productId: son.id,
          productName: son.name,
          unit: 'thỏi',
          unitPrice: 280000,
          quantity: 5,
          lineTotal: 1400000,
        },
      ],
    });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 5);

    // Edit unrelated fields (price, note, soldAt, customer) -> stock stays 5, costPrice snapshot & stockTimestamp preserved
    const editedMeta = await orderService.updateOrder(order.id, {
      customerName: 'Chị Mai',
      soldAt: '2026-12-15T14:00',
      orderDate: '2026-12-15',
      note: 'Đổi ghi chú',
      items: [
        {
          productId: son.id,
          productName: son.name,
          unit: 'thỏi',
          unitPrice: 260000,
          quantity: 5,
          lineTotal: 1300000,
        },
      ],
    });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 5);
    assert.equal(editedMeta.stockTimestamp, originalStockTs);
    assert.equal(editedMeta.items[0].costPrice, 110000, 'Editing price/note must preserve costPrice snapshot');

    // Cancel order -> returns stock to 10 exactly once
    await orderService.updateOrder(order.id, { status: 'cancelled' });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);

    // Re-updating cancelled order still contributes 0
    await orderService.updateOrder(order.id, { status: 'cancelled', note: 'Ghi chú hủy' });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);

    // Restore from cancelled -> checks stock and deducts 5 again
    await orderService.updateOrder(order.id, { status: undefined });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 5);

    // Delete order -> returns stock to 10
    await orderService.deleteOrder(order.id);
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);

    // Multi-line same productId exceeding stock (6 + 5 = 11 > 10) must be blocked with product name & quantities
    await assert.rejects(
      orderService.addOrder({
        items: [
          { productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 280000, quantity: 6, lineTotal: 1680000 },
          { productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 250000, quantity: 5, lineTotal: 1250000 },
        ],
        discountType: 'none',
        discountValue: 0,
      }),
      (err: unknown) => {
        assert.ok(err instanceof InsufficientStockError);
        assert.equal(err.shortages[0].productId, son.id);
        assert.equal(err.shortages[0].available, 10);
        assert.equal(err.shortages[0].requested, 11);
        assert.ok(err.message.includes('Son Lì Đỏ Mận'));
        return true;
      }
    );
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);

    // Multi-line same productId within stock (2 + 3 = 5 <= 10) + untracked item + manual row without productId
    const mixedOrder = await orderService.addOrder({
      items: [
        { productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 280000, quantity: 2, lineTotal: 560000 },
        { productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 260000, quantity: 3, lineTotal: 780000 },
        { productId: untracked.id, productName: untracked.name, unit: 'cái', unitPrice: 15000, quantity: 20, lineTotal: 300000 },
        { productName: 'Phí gói quà thủ công', unitPrice: 30000, quantity: 1, lineTotal: 30000 },
      ],
      discountType: 'none',
      discountValue: 0,
    });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 5);
    assert.equal((await inventoryService.getStockSummary(untracked.id)).tracked, false);

    // Swap product in order: replace 5 lipsticks with 3 tulips -> lipsticks back to 10, tulips 4 -> 1
    await orderService.updateOrder(mixedOrder.id, {
      items: [
        { productId: hoa.id, productName: hoa.name, unit: 'bó', unitPrice: 220000, quantity: 3, lineTotal: 660000 },
      ],
    });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);
    assert.equal((await inventoryService.getStockSummary(hoa.id)).currentStock, 1);

    // Product guards: cannot change unit of tracked product, cannot hard-delete referenced product, cannot reuse referenced ID
    await assert.rejects(
      productService.updateProduct(son.id, { unit: 'hộp' }),
      /Không thể đổi đơn vị/
    );
    await assert.rejects(
      productService.deleteProduct(son.id),
      /Ẩn khỏi Tạo đơn/
    );
    await assert.rejects(
      productService.addProduct({ id: son.id, name: 'Trùng mã', unitPrice: 10000 }),
      /đã tồn tại hoặc đang được tham chiếu/
    );
  });
});

describe('Scenario 4: Receipt Edit/Cancel Guards & Stock Count Adjustments', () => {
  beforeEach(resetEnvironment);

  test('blocks receipt edit/cancel that would cause negative stock, allows valid edit/cancel, and records stock count adjustments', async () => {
    const son = await productService.addProduct({ name: 'Son Đỏ Mận', category: 'Son', unit: 'thỏi', unitPrice: 280000 });
    const hoa = await productService.addProduct({ name: 'Hoa Hồng', category: 'Hoa', unit: 'bó', unitPrice: 200000 });

    const r1 = await inventoryService.createReceipt({
      receiptDate: '2026-12-20',
      items: [{ productId: son.id, quantity: 10, unitCost: 80000 }],
      initialTracking: { [son.id]: { openingStock: 0 } },
    });

    // Sell 5 -> current stock = 5
    await orderService.addOrder({
      items: [{ productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 280000, quantity: 5, lineTotal: 1400000 }],
      discountType: 'none',
      discountValue: 0,
    });
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 5);

    // Attempt to edit receipt from 10 to 3 (would drop stock to -2) -> BLOCKED & unchanged
    await assert.rejects(
      inventoryService.updateReceipt(r1.id, {
        receiptDate: r1.receiptDate,
        items: [{ id: r1.items[0].id, productId: son.id, quantity: 3, unitCost: 80000 }],
      }),
      (err: unknown) => {
        assert.ok(err instanceof NegativeStockError);
        assert.equal(err.impacts[0].productId, son.id);
        assert.equal(err.impacts[0].currentStock, 5);
        assert.equal(err.impacts[0].delta, -7);
        assert.equal(err.impacts[0].resultingStock, -2);
        return true;
      }
    );
    assert.equal((await inventoryService.getReceiptById(r1.id))?.items[0].quantity, 10);
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 5);

    // Attempt to cancel receipt (would drop stock to -5) -> BLOCKED & remains active
    await assert.rejects(
      inventoryService.cancelReceipt(r1.id),
      (err: unknown) => err instanceof NegativeStockError
    );
    assert.equal((await inventoryService.getReceiptById(r1.id))?.status, 'active');

    // Allowed stock adjustment: count 5 -> 4 creates a single -1 record with reason
    const adjRes = await inventoryService.adjustStock({
      productId: son.id,
      actualStock: 4,
      reason: 'Hỏng / mất',
      expectedCurrentStock: 5,
    });
    assert.equal(adjRes.unchanged, false);
    assert.equal(adjRes.adjustment?.delta, -1);
    assert.equal(adjRes.adjustment?.reason, 'Hỏng / mất');
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 4);

    // Equal count reports "Tồn đã khớp" without adding a record
    const sameRes = await inventoryService.adjustStock({
      productId: son.id,
      actualStock: 4,
      reason: 'Kiểm lại hàng',
      expectedCurrentStock: 4,
    });
    assert.equal(sameRes.unchanged, true);
    assert.equal(sameRes.message, 'Tồn đã khớp');

    // Stale expectedCurrentStock detects concurrent stock change
    await assert.rejects(
      inventoryService.adjustStock({
        productId: son.id,
        actualStock: 3,
        reason: 'Kiểm lại hàng',
        expectedCurrentStock: 5, // stale! actual is 4
      }),
      /đã thay đổi/
    );

    // Previewing edit of r1 now detects the adjustment made after r1.createdAt
    const editPreview = await inventoryService.previewReceiptUpdate(r1.id, {
      receiptDate: r1.receiptDate,
      items: [{ id: r1.items[0].id, productId: son.id, quantity: 8, unitCost: 80000 }],
    });
    assert.equal(editPreview.canApply, true);
    assert.equal(editPreview.impacts[0].delta, -2);
    assert.equal(editPreview.impacts[0].resultingStock, 2);
    assert.ok(editPreview.impacts[0].latestAdjustmentAfter);

    // Allowed receipt cancel on unsold flowers -> reverses stock and excludes from analytics & latest cost
    const r2 = await inventoryService.createReceipt({
      receiptDate: '2026-12-21',
      items: [{ productId: hoa.id, quantity: 5, unitCost: 110000 }],
      initialTracking: { [hoa.id]: { openingStock: 0 } },
    });
    assert.equal((await inventoryService.getStockSummary(hoa.id)).currentStock, 5);
    assert.equal((await inventoryService.getStockSummary(hoa.id)).latestCost?.unitCost, 110000);

    await inventoryService.cancelReceipt(r2.id);
    const hoaAfterCancel = await inventoryService.getStockSummary(hoa.id);
    assert.equal(hoaAfterCancel.currentStock, 0);
    assert.equal(hoaAfterCancel.latestCost, null);

    const report = await analyticsService.computeReport('custom', '2026-12-01', '2026-12-31');
    assert.equal(report.inventory.activeReceiptCount, 1); // only r1
    assert.equal(report.inventory.recordedPurchaseTotal, 800000);
    // Hoa is now 0 -> appears in current itemsNeedingRestock!
    assert.ok(report.inventory.itemsNeedingRestock.some((i) => i.productId === hoa.id && i.status === 'out_of_stock'));

    // Formula reconciliation check on son: opening(0) + received(10) + adjusted(-1) - sold(5) = 4
    const sonFinal = await inventoryService.getStockSummary(son.id);
    assert.equal(
      sonFinal.openingStock + sonFinal.totalReceived + sonFinal.totalAdjusted - sonFinal.totalSold,
      sonFinal.currentStock
    );
    const history = await inventoryService.getProductHistory(son.id);
    assert.equal(history.length, 4); // opening + receipt + order + adjustment
  });
});

describe('Scenario 5: Resilience, Concurrency, Rollback, Corruption & Backup Protection', () => {
  beforeEach(resetEnvironment);

  test('serializes concurrent orders so stock never goes negative', async () => {
    const son = await productService.addProduct({ name: 'Son Test Race', category: 'Son', unit: 'thỏi', unitPrice: 200000 });
    await inventoryService.enableTracking(son.id, 5);

    const results = await Promise.allSettled([
      orderService.addOrder({
        items: [{ productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 200000, quantity: 3, lineTotal: 600000 }],
        discountType: 'none',
        discountValue: 0,
      }),
      orderService.addOrder({
        items: [{ productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 200000, quantity: 3, lineTotal: 600000 }],
        discountType: 'none',
        discountValue: 0,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 2);
  });

  test('rolls back in-memory state when save fails and allows idempotent retry with same receipt ID', async (t) => {
    const son = await productService.addProduct({ name: 'Son Rollback', category: 'Son', unit: 'thỏi', unitPrice: 200000 });
    await inventoryService.enableTracking(son.id, 4);

    // Fail saveOrders once -> in-memory orders and stock must remain unchanged!
    const failOrderSave = t.mock.method(storageService, 'saveOrders', async () => {
      throw new Error('Disk write error simulated');
    });
    try {
      await assert.rejects(
        orderService.addOrder({
          items: [{ productId: son.id, productName: son.name, unit: 'thỏi', unitPrice: 200000, quantity: 2, lineTotal: 400000 }],
          discountType: 'none',
          discountValue: 0,
        }),
        /Disk write error simulated/
      );
      assert.equal((await orderService.getAllOrders()).length, 0);
      assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 4);
    } finally {
      failOrderSave.mock.restore();
    }

    // Fail saveInventory once -> retry with SAME receipt ID succeeds without duplication
    const draftId = inventoryService.generateNextReceiptId();
    const failInvSave = t.mock.method(storageService, 'saveInventory', async () => {
      throw new Error('Inventory write error simulated');
    });
    try {
      await assert.rejects(
        inventoryService.createReceipt({
          id: draftId,
          receiptDate: '2026-12-22',
          items: [{ productId: son.id, quantity: 6, unitCost: 70000 }],
        }),
        /Inventory write error simulated/
      );
      assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 4);
    } finally {
      failInvSave.mock.restore();
    }

    const retried = await inventoryService.createReceipt({
      id: draftId,
      receiptDate: '2026-12-22',
      items: [{ productId: son.id, quantity: 6, unitCost: 70000 }],
    });
    assert.equal(retried.id, draftId);
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);

    // Reload from storage verifies full persistence
    await inventoryService.init(true);
    await orderService.init();
    assert.equal((await inventoryService.getStockSummary(son.id)).currentStock, 10);
  });

  test('detects browser multi-tab stale revision conflict before overwriting', async () => {
    const son = await productService.addProduct({ name: 'Son Tab Lock', category: 'Son', unit: 'thỏi', unitPrice: 200000 });
    await inventoryService.enableTracking(son.id, 5);

    // Simulate another browser tab writing and bumping the inventory revision key
    mockStorage.setItem('munkek_inventory_rev', 'other-tab-newer-rev');

    await assert.rejects(
      inventoryService.adjustStock({
        productId: son.id,
        actualStock: 4,
        reason: 'Kiểm lại hàng',
        expectedCurrentStock: 5,
      }),
      (err: unknown) => err instanceof StaleTabWriteError
    );
  });

  test('preserves corrupted or future-schema inventory data and locks all stock-impacting operations', async () => {
    const son = await productService.addProduct({ name: 'Son Corrupt Guard', category: 'Son', unit: 'thỏi', unitPrice: 200000 });

    // Case A: corrupted JSON
    const rawCorrupt = '{ "schemaVersion": 1, broken json';
    mockStorage.setItem('munkek_inventory_data', rawCorrupt);
    const initA = await inventoryService.init(true);
    assert.equal(initA.status, 'CORRUPTED');
    assert.equal(inventoryService.isCorrupted(), true);
    assert.equal(mockStorage.getItem('munkek_inventory_data'), rawCorrupt, 'Corrupted file must remain untouched');

    // Stock mutations AND order saves must be blocked
    await assert.rejects(inventoryService.enableTracking(son.id, 5), /lỗi|khóa/i);
    await assert.rejects(
      orderService.addOrder({
        items: [{ productId: son.id, productName: son.name, unitPrice: 200000, quantity: 1, lineTotal: 200000 }],
        discountType: 'none',
        discountValue: 0,
      }),
      /lỗi|khóa/i
    );

    // Case B: unknown future schemaVersion
    assert.throws(
      () =>
        parseAndValidateInventoryDocument({
          schemaVersion: 99,
          updatedAt: '',
          trackedProducts: {},
          receipts: [],
          adjustments: [],
        }),
      /schema v99/i
    );
  });

  test('blocks orders-only JSON restore when inventory is active, while keeping compatibility when untracked', async () => {
    const legacyBackupJson = JSON.stringify({
      schemaVersion: 2,
      orders: [
        normalizeOrder({
          id: 'ORD-OLD-1',
          orderDate: '2026-10-10',
          items: [{ productName: 'Bánh Nướng', quantity: 2, unitPrice: 80000, lineTotal: 160000 }],
          discountType: 'none',
          discountValue: 0,
        }),
      ],
    });

    // 1. When inventory is NOT active -> orders-only JSON restore works cleanly
    const resAllowed = await backupService.restoreFromJsonContent(legacyBackupJson);
    assert.equal(resAllowed.success, true);
    assert.equal((await orderService.getAllOrders()).length, 1);

    // 2. Once inventory tracking is enabled -> orders-only JSON restore is BLOCKED
    const son = await productService.addProduct({ name: 'Son Protected', category: 'Son', unit: 'thỏi', unitPrice: 200000 });
    await inventoryService.enableTracking(son.id, 5);

    const resBlocked = await backupService.restoreFromJsonContent(legacyBackupJson);
    assert.equal(resBlocked.success, false);
    assert.ok(resBlocked.message.includes('inventory.json'));
  });
});
