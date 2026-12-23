import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateOrderItemNetRevenues,
  calculateOrderDiscountAndTotal,
  normalizeOrder,
  type Order,
} from '../src/models/Order.ts';
import type { Product } from '../src/models/Product.ts';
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

if (typeof (globalThis as any).localStorage === 'undefined') {
  (globalThis as any).localStorage = new MockLocalStorage();
}

describe('Discount Engine & Largest-Remainder Line Allocation', () => {
  test('Mode 1: percentage discount calculation with exact rounding', () => {
    const res = calculateOrderDiscountAndTotal(500000, 'percent', 15);
    assert.equal(res.discountAmount, 75000);
    assert.equal(res.finalTotal, 425000);
  });

  test('Mode 2: fixed amount discount calculation with subtotal cap', () => {
    const res1 = calculateOrderDiscountAndTotal(350000, 'amount', 50000);
    assert.equal(res1.discountAmount, 50000);
    assert.equal(res1.finalTotal, 300000);

    const res2 = calculateOrderDiscountAndTotal(100000, 'amount', 150000);
    assert.equal(res2.discountAmount, 100000);
    assert.equal(res2.finalTotal, 0);
  });

  test('Mode 3: target total (giảm còn) calculation', () => {
    const res = calculateOrderDiscountAndTotal(430000, 'target_total', 400000);
    assert.equal(res.discountAmount, 30000);
    assert.equal(res.finalTotal, 400000);
  });

  test('allocates 1 VND remainders deterministically so line sums always match finalTotal exactly', () => {
    // 3 equal lines of 100.000đ = 300.000đ, discount 10.000đ -> finalTotal 290.000đ
    // Exact per line: 96666.666..., remainder 2đ -> [96667, 96667, 96666]
    const order = normalizeOrder({
      id: 'ORD-REM-1',
      orderDate: '2026-12-10',
      items: [
        { productId: 'P1', productName: 'Món 1', unit: 'cái', quantity: 1, unitPrice: 100000, lineTotal: 100000 },
        { productId: 'P2', productName: 'Món 2', unit: 'cái', quantity: 1, unitPrice: 100000, lineTotal: 100000 },
        { productId: 'P3', productName: 'Món 3', unit: 'cái', quantity: 1, unitPrice: 100000, lineTotal: 100000 },
      ],
      discountType: 'fixed',
      discountValue: 10000,
    });

    const allocated = allocateOrderItemNetRevenues(order);
    assert.deepEqual(allocated, [96667, 96667, 96666]);
    assert.equal(allocated.reduce((s, v) => s + v, 0), order.finalTotal);
  });
});

describe('Canonical Reference Dataset Reconciliation (Section 5 Spec)', () => {
  const sampleProducts: Product[] = [
    { id: 'BTT-01', name: 'Bánh Nướng', category: 'Bánh Trung Thu', unit: 'cái', unitPrice: 50000 },
    { id: 'HOA-01', name: 'Bó Hoa Hồng', category: 'Hoa', unit: 'bó', unitPrice: 200000 },
    { id: 'SON-01', name: 'Son Đỏ Mận', category: 'Son', unit: 'thỏi', unitPrice: 100000 },
  ];

  // Period: 2026-12-01 to 2026-12-10
  const orderA = normalizeOrder({
    id: 'ORD-A',
    orderDate: '2026-12-05',
    soldAt: '2026-12-05T10:00',
    customerName: 'Chị Lan',
    items: [
      {
        productId: 'BTT-01',
        productName: 'Bánh Nướng',
        productCategory: 'Bánh Trung Thu',
        unit: 'cái',
        quantity: 2,
        unitPrice: 50000,
        lineTotal: 100000,
      },
      {
        productId: 'HOA-01',
        productName: 'Bó Hoa Hồng',
        productCategory: 'Hoa',
        unit: 'bó',
        quantity: 1,
        unitPrice: 200000,
        lineTotal: 200000,
      },
    ],
    discountType: 'fixed',
    discountValue: 30000,
    deposit: 50000,
  });

  const orderB = normalizeOrder({
    id: 'ORD-B',
    orderDate: '2026-12-08',
    soldAt: '2026-12-08T15:20',
    // Missing customer name and missing payment info
    items: [
      {
        productId: 'SON-01',
        productName: 'Son Đỏ Mận',
        productCategory: 'Son',
        unit: 'thỏi',
        quantity: 1,
        unitPrice: 100000,
        lineTotal: 100000,
      },
    ],
    discountType: 'none',
    discountValue: 0,
  });

  const orderC = normalizeOrder({
    id: 'ORD-C',
    orderDate: '2026-12-09',
    status: 'cancelled',
    items: [{ productId: 'BTT-01', productName: 'Bánh Nướng', unit: 'cái', quantity: 1, unitPrice: 80000, lineTotal: 80000 }],
    discountType: 'none',
    discountValue: 0,
  });

  const orderOutside = normalizeOrder({
    id: 'ORD-OUT',
    orderDate: '2026-11-20',
    items: [{ productId: 'SON-01', productName: 'Son Đỏ Mận', unit: 'thỏi', quantity: 3, unitPrice: 100000, lineTotal: 300000 }],
    discountType: 'none',
    discountValue: 0,
  });

  test('reconciles exact KPIs, product allocation, unit breakdown, deposit summary, trend totals, and period CSV', () => {
    const report = analyticsService.computeReportFromData(
      [orderA, orderB, orderC, orderOutside],
      sampleProducts,
      [],
      'custom',
      '2026-12-01',
      '2026-12-10',
      '2026-12-10'
    );

    assert.equal(report.isInvalidRange, false);
    assert.equal(report.overview.totalOrders, 2);
    assert.equal(report.overview.totalNetOrderValue, 370000);
    assert.equal(report.overview.totalDiscountAmount, 30000);
    assert.equal(report.overview.avgOrderValue, 185000);

    // Units strictly separated: 2 cái + 1 bó + 1 thỏi
    const unitMap = Object.fromEntries(report.overview.quantityByUnit.map((u) => [u.unit, u.quantity]));
    assert.deepEqual(unitMap, { 'cái': 2, 'bó': 1, 'thỏi': 1 });

    // Product net values: Hoa 180.000đ, Son 100.000đ, Bánh 90.000đ (sorted descending by revenue)
    assert.equal(report.products.itemsByRevenue.length, 3);
    assert.equal(report.products.itemsByRevenue[0].productName, 'Bó Hoa Hồng');
    assert.equal(report.products.itemsByRevenue[0].revenue, 180000);
    assert.equal(report.products.itemsByRevenue[1].productName, 'Son Đỏ Mận');
    assert.equal(report.products.itemsByRevenue[1].revenue, 100000);
    assert.equal(report.products.itemsByRevenue[2].productName, 'Bánh Nướng');
    assert.equal(report.products.itemsByRevenue[2].revenue, 90000);

    // Truthful deposit summary: 50.000đ from 1 order with deposit (Order B does NOT fabricate paid-in-full)
    assert.equal(report.overview.totalRecordedDeposit, 50000);
    assert.equal(report.overview.ordersWithDepositCount, 1);

    // Exact reconciliation: sum(products) === sum(categories) === sum(trendBuckets) === totalNetOrderValue
    const prodSum = report.products.itemsByRevenue.reduce((s, p) => s + p.revenue, 0);
    const catSum = report.products.byCategory.reduce((s, c) => s + c.revenue, 0);
    const trendRevSum = report.trendSeries.buckets.reduce((s, b) => s + b.revenue, 0);
    const trendOrdSum = report.trendSeries.buckets.reduce((s, b) => s + b.orderCount, 0);

    assert.equal(prodSum, 370000);
    assert.equal(catSum, 370000);
    assert.equal(trendRevSum, 370000);
    assert.equal(trendOrdSum, 2);

    // Trend series for 10-day period has 10 daily buckets including 0-value days
    assert.equal(report.trendSeries.granularity, 'day');
    assert.equal(report.trendSeries.buckets.length, 10);
    const emptyDay = report.trendSeries.buckets.find((b) => b.key === '2026-12-06');
    assert.ok(emptyDay);
    assert.equal(emptyDay.revenue, 0);
    assert.equal(emptyDay.orderCount, 0);

    // Period CSV includes ONLY Order A and Order B (no cancelled C, no out-of-period order)
    const periodCsv = backupService.generateOrdersCsvContent(report.filteredOrders);
    assert.ok(periodCsv.startsWith('\uFEFF'));
    assert.ok(periodCsv.includes('ORD-A'));
    assert.ok(periodCsv.includes('ORD-B'));
    assert.ok(!periodCsv.includes('ORD-C'));
    assert.ok(!periodCsv.includes('ORD-OUT'));
  });
});

describe('Analytics Edge Cases (Empty, Reversed, Zero/100% Discount, Duplicates, Multi-Unit, Loss, Date Move)', () => {
  test('handles empty period without fabricating completion/payment rates and handles reversed range', () => {
    const empty = analyticsService.computeReportFromData([], [], [], 'custom', '2026-11-01', '2026-11-30', '2026-12-23');
    assert.equal(empty.overview.totalOrders, 0);
    assert.equal(empty.overview.totalNetOrderValue, 0);
    assert.equal(empty.overview.avgOrderValue, null);
    assert.equal(empty.overview.ordersWithDepositCount, 0);
    assert.equal(empty.finance.hasCostData, false);
    assert.equal(empty.finance.estimatedGrossProfit, null);

    // Reversed date range is rejected
    const reversed = analyticsService.computeReportFromData([], [], [], 'custom', '2026-12-20', '2026-12-01', '2026-12-23');
    assert.equal(reversed.isInvalidRange, true);
    assert.ok(reversed.rangeError);
    assert.equal(reversed.filteredOrders.length, 0);
  });

  test('counts valid 0 VND and 100%-discounted orders and omits comparison % when baseline is 0', () => {
    const zeroOrder = normalizeOrder({
      id: 'ORD-ZERO',
      orderDate: '2026-12-15',
      items: [{ productId: 'SP-1', productName: 'Quà tặng thử', unit: 'cái', quantity: 1, unitPrice: 0, lineTotal: 0 }],
      discountType: 'none',
      discountValue: 0,
    });
    const fullDiscountOrder = normalizeOrder({
      id: 'ORD-FREE',
      orderDate: '2026-12-16',
      items: [{ productId: 'SP-2', productName: 'Hoa mẫu', unit: 'bó', quantity: 1, unitPrice: 120000, lineTotal: 120000 }],
      discountType: 'percent',
      discountValue: 100,
    });

    const report = analyticsService.computeReportFromData(
      [zeroOrder, fullDiscountOrder],
      [],
      [],
      'custom',
      '2026-12-15',
      '2026-12-17',
      '2026-12-23'
    );

    assert.equal(report.overview.totalOrders, 2);
    assert.equal(report.overview.totalNetOrderValue, 0);
    assert.equal(report.overview.avgOrderValue, 0);
    // Previous equivalent period (12/12–14/12) had 0 orders -> comparison % must be null (not Infinity/NaN)
    assert.ok(report.comparison);
    assert.equal(report.comparison.previousNetValue, 0);
    assert.equal(report.comparison.revenueChangePercent, null);
    assert.equal(report.comparison.orderChangePercent, null);
  });

  test('separates same-name products with different IDs and splits same product sold in different units', () => {
    const orders: Order[] = [
      normalizeOrder({
        id: 'ORD-1',
        orderDate: '2026-12-05',
        items: [
          { productId: 'HOA-A', productName: 'Hoa Hồng', productCategory: 'Hoa', unit: 'bó', quantity: 1, unitPrice: 200000, lineTotal: 200000 },
          { productId: 'HOA-B', productName: 'Hoa Hồng', productCategory: 'Hoa', unit: 'bó', quantity: 1, unitPrice: 150000, lineTotal: 150000 },
        ],
        discountType: 'none',
        discountValue: 0,
      }),
      normalizeOrder({
        id: 'ORD-2',
        orderDate: '2026-12-06',
        items: [
          { productId: 'HOA-A', productName: 'Hoa Hồng', productCategory: 'Hoa', unit: 'cành', quantity: 5, unitPrice: 20000, lineTotal: 100000 },
        ],
        discountType: 'none',
        discountValue: 0,
      }),
    ];

    const report = analyticsService.computeReportFromData(orders, [], [], 'all', undefined, undefined, '2026-12-23');

    // Should produce 3 distinct product rows: HOA-A (bó), HOA-B (bó), HOA-A (cành)
    assert.equal(report.products.itemsByRevenue.length, 3);
    assert.ok(report.products.itemsByRevenue.every((r) => r.hasDuplicateName === true));

    // Category "Hoa" counts ORD-1 once + ORD-2 once = 2 unique orders, and separates bó vs cành
    const hoaCat = report.products.byCategory.find((c) => c.category === 'Hoa');
    assert.ok(hoaCat);
    assert.equal(hoaCat.orderCount, 2);
    assert.equal(hoaCat.revenue, 450000);
    const hoaUnits = Object.fromEntries(hoaCat.quantityByUnit.map((u) => [u.unit, u.quantity]));
    assert.deepEqual(hoaUnits, { 'bó': 2, 'cành': 5 });
  });

  test('handles legacy order without category/unit snapshots, reports negative gross profit when selling at a loss, and reflects moved sale date', () => {
    const legacyNoSnapshot = normalizeOrder({
      id: 'ORD-LEG',
      orderDate: '2026-10-15',
      items: [
        {
          productName: 'Món cũ không mã',
          quantity: 2,
          unitPrice: 40000,
          lineTotal: 80000,
          costPrice: 50000, // Cost 100.000đ vs Revenue 80.000đ => Loss -20.000đ
        },
        {
          productName: 'Món không có giá vốn',
          quantity: 1,
          unitPrice: 200000,
          lineTotal: 200000,
        },
      ],
      discountType: 'none',
      discountValue: 0,
    });

    const octReport = analyticsService.computeReportFromData(
      [legacyNoSnapshot],
      [],
      [],
      'custom',
      '2026-10-01',
      '2026-10-31',
      '2026-12-23'
    );

    assert.equal(octReport.overview.totalOrders, 1);
    assert.equal(octReport.products.byCategory[0].category, 'Chưa phân nhóm');
    // Profit MUST only cover the 1 line with costPrice (80.000 - 100.000 = -20.000, negative loss shown truthfully!)
    assert.equal(octReport.finance.coveredLineCount, 1);
    assert.equal(octReport.finance.totalLineCount, 2);
    assert.equal(octReport.finance.coveredRevenue, 80000);
    assert.equal(octReport.finance.totalCost, 100000);
    assert.equal(octReport.finance.estimatedGrossProfit, -20000);

    // Moving sale date to December removes it from October and includes it in December
    const movedOrder = normalizeOrder({ ...legacyNoSnapshot, orderDate: '2026-12-15', soldAt: '2026-12-15T11:00' });
    const octAfterMove = analyticsService.computeReportFromData(
      [movedOrder],
      [],
      [],
      'custom',
      '2026-10-01',
      '2026-10-31',
      '2026-12-23'
    );
    const decAfterMove = analyticsService.computeReportFromData(
      [movedOrder],
      [],
      [],
      'custom',
      '2026-12-01',
      '2026-12-31',
      '2026-12-23'
    );
    assert.equal(octAfterMove.overview.totalOrders, 0);
    assert.equal(decAfterMove.overview.totalOrders, 1);
  });
});
