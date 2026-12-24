import {
  type Order,
  allocateOrderItemNetRevenues,
  getOrderPaymentSummary,
  isUnnamedCustomer,
} from '../models/Order.ts';
import {
  type Product,
  type ProductImagePreset,
  getProductCategoryLabel,
  getProductImagePreset,
  getProductUnitLabel,
  UNCATEGORIZED_LABEL,
} from '../models/Product.ts';
import type { Customer } from '../models/Customer.ts';
import {
  type InventoryDocument,
  computeProductStockSummary,
  createEmptyInventoryDocument,
  safeAddVnd,
  safeMultiplyVnd,
} from '../models/Inventory.ts';
import { orderService } from './orderService.ts';
import { productService } from './productService.ts';
import { customerService } from './customerService.ts';
import { inventoryService } from './inventoryService.ts';
import { extractDatePart, formatDate, getTodayString } from '../utils/formatters.ts';

export type AnalyticsPeriod = 'today' | '7days' | 'month' | 'last_month' | 'year' | 'all' | 'custom';
export type TrendGranularity = 'day' | 'week' | 'month';

export interface ProductAnalyticsRow {
  key: string;
  productId?: string;
  productName: string;
  hasDuplicateName: boolean;
  category: string;
  unit: string;
  quantity: number;
  orderCount: number;
  revenue: number;
  percent: number; // % of total net order value
}

export interface CategoryAnalyticsRow {
  category: string;
  orderCount: number;
  totalQuantity: number;
  quantityByUnit: Array<{ unit: string; quantity: number }>;
  revenue: number;
  percent: number; // % of total net order value
}

export interface TrendBucket {
  key: string;
  label: string;
  fullLabel: string;
  startDate: string;
  endDate: string;
  revenue: number;
  orderCount: number;
}

export interface PeriodComparison {
  previousStartDate: string;
  previousEndDate: string;
  previousRangeLabel: string;
  previousNetValue: number;
  previousOrders: number;
  revenueChangePercent: number | null; // null when baseline is 0
  orderChangePercent: number | null; // null when baseline is 0
}

export interface RestockItemRow {
  productId: string;
  productName: string;
  category: string;
  unit: string;
  currentStock: number;
  lowStockThreshold?: number;
  status: 'out_of_stock' | 'low_stock';
  imageUrl?: string;
  imagePreset: ProductImagePreset;
}

export interface PurchaseProductBreakdownRow {
  productId: string;
  productName: string;
  unit: string;
  quantity: number;
  receiptCount: number;
  recordedTotal: number;
  pricedLineCount: number;
  missingPriceLineCount: number;
}

export interface InventoryAnalyticsSection {
  activeReceiptCount: number;
  recordedPurchaseTotal: number;
  pricedLineCount: number;
  missingPriceLineCount: number;
  totalLineCount: number;
  purchasedByUnit: Array<{ unit: string; quantity: number }>;
  purchasedByProduct: PurchaseProductBreakdownRow[];
  itemsNeedingRestock: RestockItemRow[];
  trackedVisibleCount: number;
  isCorrupted: boolean;
}

export interface AnalyticsReport {
  period: AnalyticsPeriod;
  periodLabel: string;
  startDate: string | null;
  endDate: string | null;
  dateRangeDisplay: string;
  isInvalidRange: boolean;
  rangeError?: string;
  filteredOrders: Order[];

  // 1. Core Sales Overview (reconcilable to order records)
  overview: {
    totalOrders: number;
    ordersToday: number;
    ordersThisWeek: number;
    ordersThisMonth: number;
    ordersThisYear: number;
    totalGrossValue: number;
    totalDiscountAmount: number;
    totalNetOrderValue: number;
    totalFinalValue: number; // Alias of totalNetOrderValue
    avgOrderValue: number | null; // null when totalOrders === 0
    medianOrderValue: number | null;
    totalItemsSold: number;
    quantityByUnit: Array<{ unit: string; quantity: number }>;
    avgItemsPerOrder: number;
    totalKnownCustomers: number;
    // Recorded deposit (secondary, never fabricated as "collected in full")
    totalRecordedDeposit: number;
    ordersWithDepositCount: number;
    // Legacy aliases kept truthful
    totalCollected: number;
    totalRemaining: number;
    completedOrdersCount: number;
    pendingOrdersCount: number;
    completionRate: number;
    momRevenueGrowth: number | null;
    momOrderGrowth: number | null;
  };

  // Optional symmetric comparison against previous equivalent period
  comparison: PeriodComparison | null;

  // Trend series for charts & keyboard-accessible table
  trendSeries: {
    granularity: TrendGranularity;
    granularityLabel: string;
    buckets: TrendBucket[];
  };

  // 2. Customers
  customers: {
    topSpenders: Array<{
      name: string;
      phone?: string;
      totalSpent: number;
      orderCount: number;
      totalQty: number;
      id?: string;
    }>;
    topFrequent: Array<{ name: string; phone?: string; orderCount: number; totalSpent: number; id?: string }>;
    topQuantities: Array<{ name: string; phone?: string; totalQty: number; id?: string }>;
    repeatCustomersCount: number;
    oneTimeCustomersCount: number;
    repeatRate: number;
    firstCustomer: { name: string; date: string } | null;
    latestCustomer: { name: string; date: string } | null;
    avgDaysBetweenOrders: number | null;
    customerDiscounts: Array<{ name: string; totalDiscount: number }>;
  };

  // 3. Products & Categories (ranked by net value by default; totals reconcile exactly)
  products: {
    itemsByRevenue: ProductAnalyticsRow[];
    bestSellersByQty: ProductAnalyticsRow[];
    bestSellersByRevenue: ProductAnalyticsRow[];
    byCategory: CategoryAnalyticsRow[];
    mostFrequentProduct: { productName: string; orderCount: number } | null;
    leastSoldProduct: { productName: string; quantity: number } | null;
    productCombos: Array<{ combo: string; count: number }>;
    revenueShare: Array<{ productName: string; percent: number; revenue: number }>;
  };

  // 4. Orders Stats
  ordersStats: {
    maxOrder: Order | null;
    minOrder: Order | null;
    orderWithMostItems: Order | null;
    orderWithMostDistinctProducts: Order | null;
    biggestDiscountOrder: Order | null;
    anonymousCount: number;
    identifiedCount: number;
    singleItemOrdersCount: number;
    multiItemOrdersCount: number;
    valueBins: Array<{ label: string; count: number; percent: number }>;
  };

  // 5. Discounts
  discounts: {
    totalDiscountAmount: number;
    discountedOrdersCount: number;
    discountedPercent: number;
    avgDiscountAmount: number;
    byMode: {
      percentCount: number;
      percentTotal: number;
      fixedCount: number;
      fixedTotal: number;
      finalCount: number;
      finalTotal: number;
    };
    avgWithDiscount: number;
    avgWithoutDiscount: number;
  };

  // 6. Time Analysis
  timeAnalysis: {
    bestDay: { date: string; revenue: number; orderCount: number } | null;
    bestMonth: { month: string; revenue: number; orderCount: number } | null;
    slowestMonth: { month: string; revenue: number; orderCount: number } | null;
    dayOfWeekDistribution: Array<{ dayName: string; count: number; revenue: number }>;
    bestWeekday: string | null;
    monthlyStats: Array<{ month: string; count: number; revenue: number }>;
    activeStreakDays: number;
    longestGapDays: number;
  };

  // 7. Store Records
  records: {
    mostLoyalCustomer: { name: string; count: number } | null;
    highestSpender: { name: string; spent: number } | null;
    biggestOrder: { id: string; total: number; customer: string } | null;
    mostItemsOrder: { id: string; qty: number; customer: string } | null;
    mostLovedProduct: { name: string; qty: number } | null;
    busiestDay: { date: string; count: number } | null;
    bestMonth: { month: string; revenue: number } | null;
    totalOrdersMilestone: number;
    totalCakesMilestone: number;
    biggestDiscountRecorded: { id: string; amount: number; customer: string } | null;
    firstStoreOrder: Order | null;
  };

  // 8. Secondary Gross Profit Estimate (ONLY on lines with reliable costPrice; allows negative loss)
  finance: {
    hasCostData: boolean;
    coveredLineCount: number;
    totalLineCount: number;
    coveredOrderCount: number;
    coveredRevenue: number;
    totalCost: number;
    estimatedGrossProfit: number | null; // Can be negative when selling at a loss; null if no cost data
    grossMarginPercent: number | null;
    mostProfitableProduct: { productName: string; profit: number } | null;
    itemsMissingCostCount: number;
  };

  // 9. Data Quality
  dataQuality: {
    ordersWithoutCustomerCount: number;
    productsWithoutImageCount: number;
    productsWithoutPriceCount: number;
    abnormalZeroTotalOrdersCount: number;
    potentialDuplicateCustomersCount: number;
  };

  // 10. Purchasing & Current Inventory Actionables
  inventory: InventoryAnalyticsSection;
}

function formatYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseLocalYmd(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map((n) => parseInt(n, 10));
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDays(ymd: string, deltaDays: number): string {
  const d = parseLocalYmd(ymd);
  d.setDate(d.getDate() + deltaDays);
  return formatYmd(d);
}

function diffCalendarDaysInclusive(startYmd: string, endYmd: string): number {
  const a = parseLocalYmd(startYmd);
  const b = parseLocalYmd(endYmd);
  return Math.round((b.getTime() - a.getTime()) / (24 * 60 * 60 * 1000)) + 1;
}

function getOrderSaleDate(order: Order): string {
  return extractDatePart(order.soldAt) || extractDatePart(order.orderDate) || order.orderDate || '';
}

class AnalyticsService {
  /**
   * Filter non-cancelled orders for a reporting period (inclusive of both endpoints).
   * Rejects reversed custom date ranges cleanly.
   */
  public filterOrdersByPeriod(
    orders: Order[],
    period: AnalyticsPeriod,
    customStart?: string,
    customEnd?: string,
    referenceTodayStr?: string
  ): {
    orders: Order[];
    periodLabel: string;
    startDate: string | null;
    endDate: string | null;
    dateRangeDisplay: string;
    isInvalidRange: boolean;
    rangeError?: string;
  } {
    const todayStr = referenceTodayStr || getTodayString();
    const today = parseLocalYmd(todayStr);

    let startDate: string | null = null;
    let endDate: string | null = null;
    let periodLabel = 'Toàn bộ thời gian';

    if (period === 'today') {
      startDate = todayStr;
      endDate = todayStr;
      periodLabel = 'Hôm nay';
    } else if (period === '7days') {
      startDate = addDays(todayStr, -6);
      endDate = todayStr;
      periodLabel = '7 ngày qua';
    } else if (period === 'month') {
      startDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
      endDate = todayStr;
      periodLabel = 'Tháng này';
    } else if (period === 'last_month') {
      const firstThisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      const lastMonthEnd = new Date(firstThisMonth.getTime() - 1);
      const lastMonthStart = new Date(lastMonthEnd.getFullYear(), lastMonthEnd.getMonth(), 1);
      startDate = formatYmd(lastMonthStart);
      endDate = formatYmd(lastMonthEnd);
      periodLabel = `Tháng ${lastMonthStart.getMonth() + 1}/${lastMonthStart.getFullYear()}`;
    } else if (period === 'year') {
      startDate = `${today.getFullYear()}-01-01`;
      endDate = todayStr;
      periodLabel = `Năm ${today.getFullYear()}`;
    } else if (period === 'custom') {
      startDate = customStart?.trim() || null;
      endDate = customEnd?.trim() || null;
      if (startDate && endDate && startDate > endDate) {
        return {
          orders: [],
          periodLabel: 'Khoảng ngày không hợp lệ',
          startDate,
          endDate,
          dateRangeDisplay: `${formatDate(startDate)} – ${formatDate(endDate)}`,
          isInvalidRange: true,
          rangeError: 'Ngày bắt đầu không thể sau ngày kết thúc. Vui lòng chọn lại khoảng ngày.',
        };
      }
      periodLabel = 'Kỳ tùy chọn';
    }

    const validOrders = orders.filter((o) => o.status !== 'cancelled');
    const filtered = validOrders.filter((o) => {
      const saleDate = getOrderSaleDate(o);
      if (startDate && saleDate < startDate) return false;
      if (endDate && saleDate > endDate) return false;
      return true;
    });

    let dateRangeDisplay = 'Toàn bộ dữ liệu đã ghi';
    if (startDate && endDate) {
      dateRangeDisplay =
        startDate === endDate ? formatDate(startDate) : `${formatDate(startDate)} – ${formatDate(endDate)}`;
    } else if (startDate) {
      dateRangeDisplay = `Từ ${formatDate(startDate)} trở đi`;
    } else if (endDate) {
      dateRangeDisplay = `Đến hết ${formatDate(endDate)}`;
    } else if (filtered.length > 0) {
      const dates = filtered.map(getOrderSaleDate).filter(Boolean).sort();
      if (dates.length > 0) {
        dateRangeDisplay =
          dates[0] === dates[dates.length - 1]
            ? formatDate(dates[0])
            : `${formatDate(dates[0])} – ${formatDate(dates[dates.length - 1])}`;
      }
    }

    return {
      orders: filtered,
      periodLabel,
      startDate,
      endDate,
      dateRangeDisplay,
      isInvalidRange: false,
    };
  }

  public async generateReport(
    period: AnalyticsPeriod = 'all',
    customStart?: string,
    customEnd?: string
  ): Promise<AnalyticsReport> {
    return this.computeReport(period, customStart, customEnd);
  }

  public async computeReport(
    period: AnalyticsPeriod = 'all',
    customStart?: string,
    customEnd?: string
  ): Promise<AnalyticsReport> {
    await inventoryService.init();
    const [allOrders, allProducts, allCustomers] = await Promise.all([
      orderService.getAllOrders(),
      productService.getAllProducts(),
      customerService.getAllCustomers(),
    ]);
    const inventoryDoc = inventoryService.getDocumentSnapshot();
    return this.computeReportFromData(
      allOrders,
      allProducts,
      allCustomers,
      period,
      customStart,
      customEnd,
      undefined,
      inventoryDoc,
      inventoryService.isCorrupted()
    );
  }

  /**
   * Pure deterministic analytics engine (testable directly with fixture datasets and custom reference dates).
   */
  public computeReportFromData(
    allOrders: Order[],
    allProducts: Product[],
    allCustomers: Customer[],
    period: AnalyticsPeriod = 'all',
    customStart?: string,
    customEnd?: string,
    referenceTodayStr?: string,
    inventoryDoc?: InventoryDocument,
    isInventoryCorrupted = false
  ): AnalyticsReport {
    const todayStr = referenceTodayStr || getTodayString();
    const validAllOrders = allOrders.filter((o) => o.status !== 'cancelled');
    const periodRes = this.filterOrdersByPeriod(allOrders, period, customStart, customEnd, todayStr);
    const orders = periodRes.orders;

    const today = parseLocalYmd(todayStr);
    const dayOfWeek = (today.getDay() + 6) % 7;
    const startOfWeekStr = addDays(todayStr, -dayOfWeek);
    const startOfMonthStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
    const startOfYearStr = `${today.getFullYear()}-01-01`;

    // 1. Overview (strictly reconcilable)
    const totalOrders = orders.length;
    const ordersToday = orders.filter((o) => getOrderSaleDate(o) === todayStr).length;
    const ordersThisWeek = orders.filter((o) => getOrderSaleDate(o) >= startOfWeekStr).length;
    const ordersThisMonth = orders.filter((o) => getOrderSaleDate(o) >= startOfMonthStr).length;
    const ordersThisYear = orders.filter((o) => getOrderSaleDate(o) >= startOfYearStr).length;

    const totalGrossValue = orders.reduce((sum, o) => sum + Math.round(Number(o.subtotal) || 0), 0);
    const totalDiscountAmount = orders.reduce((sum, o) => sum + Math.round(Number(o.discountAmount) || 0), 0);
    const totalNetOrderValue = orders.reduce((sum, o) => sum + Math.round(Number(o.finalTotal ?? o.total) || 0), 0);
    const avgOrderValue = totalOrders > 0 ? Math.round(totalNetOrderValue / totalOrders) : null;

    // Median order value
    const sortedTotals = orders.map((o) => Math.round(Number(o.finalTotal ?? o.total) || 0)).sort((a, b) => a - b);
    let medianOrderValue: number | null = null;
    if (sortedTotals.length > 0) {
      const mid = Math.floor(sortedTotals.length / 2);
      medianOrderValue =
        sortedTotals.length % 2 !== 0
          ? sortedTotals[mid]
          : Math.round((sortedTotals[mid - 1] + sortedTotals[mid]) / 2);
    }

    // Truthful deposit summary (only explicit deposit recorded in data)
    let totalRecordedDeposit = 0;
    let ordersWithDepositCount = 0;
    let totalRemainingFromDeposits = 0;
    let completedOrdersCount = 0;
    let pendingOrdersCount = 0;

    orders.forEach((o) => {
      const pay = getOrderPaymentSummary(o);
      if (pay.hasRecordedDeposit) {
        totalRecordedDeposit += pay.recordedDeposit;
        ordersWithDepositCount++;
        if (pay.remaining !== null) {
          totalRemainingFromDeposits += pay.remaining;
        }
      }
      if (o.status === 'pending' || o.status === 'preparing') {
        pendingOrdersCount++;
      } else {
        completedOrdersCount++;
      }
    });

    const completionRate = totalOrders > 0 ? Math.round((completedOrdersCount / totalOrders) * 100) : 0;

    const totalItemsSold = orders.reduce((sum, o) => sum + o.items.reduce((s, it) => s + it.quantity, 0), 0);
    const avgItemsPerOrder = totalOrders > 0 ? Number((totalItemsSold / totalOrders).toFixed(1)) : 0;

    const knownCustomerNames = new Set<string>();
    orders.forEach((o) => {
      if (!isUnnamedCustomer(o.customerName)) {
        knownCustomerNames.add(o.customerName);
      }
    });
    const totalKnownCustomers = knownCustomerNames.size;

    // Symmetric period comparison (only when period has explicit finite bounds)
    const comparison = this.computePeriodComparison(validAllOrders, period, periodRes.startDate, periodRes.endDate);

    // MoM Growth
    const thisMonthOrders = validAllOrders.filter((o) => getOrderSaleDate(o).startsWith(startOfMonthStr.slice(0, 7)));
    const prevMonthDate = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const prevMonthPrefix = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;
    const lastMonthOrders = validAllOrders.filter((o) => getOrderSaleDate(o).startsWith(prevMonthPrefix));
    const thisMonthRev = thisMonthOrders.reduce((sum, o) => sum + o.finalTotal, 0);
    const lastMonthRev = lastMonthOrders.reduce((sum, o) => sum + o.finalTotal, 0);
    const momRevenueGrowth = lastMonthRev > 0 ? Math.round(((thisMonthRev - lastMonthRev) / lastMonthRev) * 100) : null;
    const momOrderGrowth =
      lastMonthOrders.length > 0
        ? Math.round(((thisMonthOrders.length - lastMonthOrders.length) / lastMonthOrders.length) * 100)
        : null;

    // 2. Customers Analytics
    const customerMap: Record<
      string,
      { name: string; phone?: string; totalSpent: number; orderCount: number; totalQty: number; discounts: number; dates: string[] }
    > = {};

    orders.forEach((o) => {
      if (isUnnamedCustomer(o.customerName)) return;
      const key = (o.phone ? `${o.customerName}_${o.phone}` : o.customerName).toLowerCase();
      if (!customerMap[key]) {
        customerMap[key] = {
          name: o.customerName,
          phone: o.phone,
          totalSpent: 0,
          orderCount: 0,
          totalQty: 0,
          discounts: 0,
          dates: [],
        };
      }
      customerMap[key].totalSpent += o.finalTotal;
      customerMap[key].orderCount += 1;
      customerMap[key].totalQty += o.items.reduce((s, it) => s + it.quantity, 0);
      customerMap[key].discounts += o.discountAmount;
      customerMap[key].dates.push(getOrderSaleDate(o));
    });

    const customerList = Object.values(customerMap);
    const topSpenders = [...customerList].sort((a, b) => b.totalSpent - a.totalSpent).slice(0, 20);
    const topFrequent = [...customerList].sort((a, b) => b.orderCount - a.orderCount).slice(0, 20);
    const topQuantities = [...customerList].sort((a, b) => b.totalQty - a.totalQty).slice(0, 20);
    const customerDiscounts = [...customerList]
      .filter((c) => c.discounts > 0)
      .sort((a, b) => b.discounts - a.discounts)
      .map((c) => ({ name: c.name, totalDiscount: c.discounts }))
      .slice(0, 10);

    const repeatCustomersCount = customerList.filter((c) => c.orderCount >= 2).length;
    const oneTimeCustomersCount = customerList.filter((c) => c.orderCount === 1).length;
    const repeatRate = customerList.length > 0 ? Math.round((repeatCustomersCount / customerList.length) * 100) : 0;

    const sortedByDate = [...orders].sort((a, b) => getOrderSaleDate(a).localeCompare(getOrderSaleDate(b)));
    const firstWithCust = sortedByDate.find((o) => !isUnnamedCustomer(o.customerName));
    const latestWithCust = [...sortedByDate].reverse().find((o) => !isUnnamedCustomer(o.customerName));

    // 3. Products, Categories & Secondary Profit (Exact VND Allocation!)
    const prodMap: Record<
      string,
      {
        key: string;
        productId?: string;
        productName: string;
        category: string;
        unit: string;
        quantity: number;
        revenue: number;
        orderIds: Set<string>;
      }
    > = {};
    const categoryMap: Record<
      string,
      {
        totalQuantity: number;
        revenue: number;
        orderIds: Set<string>;
        unitCounts: Record<string, number>;
      }
    > = {};
    const overallUnitCounts: Record<string, number> = {};
    const comboMap: Record<string, number> = {};

    // Secondary finance tracking (strictly only lines with reliable snapshot costPrice)
    let totalLineCount = 0;
    let coveredLineCount = 0;
    let coveredRevenue = 0;
    let totalCost = 0;
    const coveredOrderIds = new Set<string>();
    const profitByProduct: Record<string, number> = {};

    orders.forEach((o) => {
      const distinctNamesInOrder = Array.from(new Set(o.items.map((it) => it.productName)));
      if (distinctNamesInOrder.length >= 2) {
        for (let i = 0; i < distinctNamesInOrder.length; i++) {
          for (let j = i + 1; j < distinctNamesInOrder.length; j++) {
            const pair = [distinctNamesInOrder[i], distinctNamesInOrder[j]].sort().join(' + ');
            comboMap[pair] = (comboMap[pair] || 0) + 1;
          }
        }
      }

      // Deterministic Largest Remainder allocation so sum(lineNets) === o.finalTotal
      const lineNets = allocateOrderItemNetRevenues(o);

      o.items.forEach((it, idx) => {
        totalLineCount++;
        const lineNet = lineNets[idx] ?? 0;

        // Find catalog fallback ONLY when order snapshot lacks category or unit
        const catalogMatch = allProducts.find((p) =>
          it.productId ? p.id === it.productId : p.name === it.productName
        );
        const resolvedUnit =
          (it.unit && it.unit.trim()) ||
          (catalogMatch ? getProductUnitLabel(catalogMatch) : '') ||
          'món';
        const resolvedCategory =
          (it.productCategory && it.productCategory.trim()) ||
          (catalogMatch ? getProductCategoryLabel(catalogMatch) : UNCATEGORIZED_LABEL);

        overallUnitCounts[resolvedUnit] = (overallUnitCounts[resolvedUnit] || 0) + it.quantity;

        // Product grouping key: prioritize productId, split by unit if sold under multiple units
        const unitKey = resolvedUnit.toLowerCase();
        const prodKey = it.productId
          ? `id:${it.productId}::unit:${unitKey}`
          : `name:${it.productName.trim().toLowerCase()}::unit:${unitKey}`;

        if (!prodMap[prodKey]) {
          prodMap[prodKey] = {
            key: prodKey,
            productId: it.productId,
            productName: it.productName,
            category: resolvedCategory,
            unit: resolvedUnit,
            quantity: 0,
            revenue: 0,
            orderIds: new Set<string>(),
          };
        }
        prodMap[prodKey].quantity += it.quantity;
        prodMap[prodKey].revenue += lineNet;
        prodMap[prodKey].orderIds.add(o.id);

        if (!categoryMap[resolvedCategory]) {
          categoryMap[resolvedCategory] = {
            totalQuantity: 0,
            revenue: 0,
            orderIds: new Set<string>(),
            unitCounts: {},
          };
        }
        categoryMap[resolvedCategory].totalQuantity += it.quantity;
        categoryMap[resolvedCategory].revenue += lineNet;
        categoryMap[resolvedCategory].orderIds.add(o.id);
        categoryMap[resolvedCategory].unitCounts[resolvedUnit] =
          (categoryMap[resolvedCategory].unitCounts[resolvedUnit] || 0) + it.quantity;

        // Secondary profit: ONLY when line has reliable costPrice recorded at time of sale
        if (it.costPrice !== undefined && it.costPrice !== null && !isNaN(Number(it.costPrice)) && Number(it.costPrice) >= 0) {
          const lineCost = Math.round(Number(it.costPrice) * it.quantity);
          coveredLineCount++;
          coveredOrderIds.add(o.id);
          coveredRevenue += lineNet;
          totalCost += lineCost;
          const lineProfit = lineNet - lineCost;
          profitByProduct[it.productName] = (profitByProduct[it.productName] || 0) + lineProfit;
        }
      });
    });

    const quantityByUnit = Object.entries(overallUnitCounts)
      .map(([unit, quantity]) => ({ unit, quantity }))
      .sort((a, b) => b.quantity - a.quantity || a.unit.localeCompare(b.unit));

    // Detect duplicate product names with different IDs so UI can disambiguate with code
    const nameGroupCounts: Record<string, Set<string>> = {};
    Object.values(prodMap).forEach((entry) => {
      const nameLower = entry.productName.trim().toLowerCase();
      if (!nameGroupCounts[nameLower]) nameGroupCounts[nameLower] = new Set();
      nameGroupCounts[nameLower].add(entry.productId || entry.key);
    });

    const prodRows: ProductAnalyticsRow[] = Object.values(prodMap).map((entry) => {
      const nameLower = entry.productName.trim().toLowerCase();
      return {
        key: entry.key,
        productId: entry.productId,
        productName: entry.productName,
        hasDuplicateName: (nameGroupCounts[nameLower]?.size || 0) > 1,
        category: entry.category,
        unit: entry.unit,
        quantity: entry.quantity,
        orderCount: entry.orderIds.size,
        revenue: entry.revenue,
        percent:
          totalNetOrderValue > 0 ? Number(((entry.revenue / totalNetOrderValue) * 100).toFixed(1)) : 0,
      };
    });

    // Default ranking by net revenue (descending), deterministic tie-break
    const itemsByRevenue = [...prodRows].sort(
      (a, b) => b.revenue - a.revenue || b.quantity - a.quantity || a.productName.localeCompare(b.productName)
    );
    const bestSellersByQty = [...prodRows].sort(
      (a, b) => b.quantity - a.quantity || b.revenue - a.revenue || a.productName.localeCompare(b.productName)
    );
    const bestSellersByRevenue = itemsByRevenue.slice(0, 15);

    const byCategory: CategoryAnalyticsRow[] = Object.entries(categoryMap)
      .map(([category, data]) => ({
        category,
        orderCount: data.orderIds.size,
        totalQuantity: data.totalQuantity,
        quantityByUnit: Object.entries(data.unitCounts)
          .map(([unit, quantity]) => ({ unit, quantity }))
          .sort((a, b) => b.quantity - a.quantity || a.unit.localeCompare(b.unit)),
        revenue: data.revenue,
        percent:
          totalNetOrderValue > 0 ? Number(((data.revenue / totalNetOrderValue) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue || a.category.localeCompare(b.category));

    const mostFrequentProduct = [...prodRows].sort((a, b) => b.orderCount - a.orderCount)[0] || null;
    const leastSoldProduct = [...prodRows].sort((a, b) => a.quantity - b.quantity)[0] || null;
    const productCombos = Object.entries(comboMap)
      .map(([combo, count]) => ({ combo, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    const revenueShare = itemsByRevenue.map((p) => ({
      productName: p.productName,
      revenue: p.revenue,
      percent: p.percent,
    }));

    // 4. Orders Stats
    let maxOrder: Order | null = null;
    let minOrder: Order | null = null;
    let orderWithMostItems: Order | null = null;
    let orderWithMostDistinctProducts: Order | null = null;
    let biggestDiscountOrder: Order | null = null;
    let anonymousCount = 0;
    let singleItemOrdersCount = 0;
    let multiItemOrdersCount = 0;

    const bins = [
      { label: 'Dưới 100.000 ₫', min: 0, max: 99999, count: 0 },
      { label: '100.000 ₫ - 300.000 ₫', min: 100000, max: 300000, count: 0 },
      { label: '300.000 ₫ - 500.000 ₫', min: 300001, max: 500000, count: 0 },
      { label: '500.000 ₫ - 1.000.000 ₫', min: 500001, max: 1000000, count: 0 },
      { label: 'Trên 1.000.000 ₫', min: 1000001, max: Infinity, count: 0 },
    ];

    orders.forEach((o) => {
      if (!maxOrder || o.finalTotal > maxOrder.finalTotal) maxOrder = o;
      if (!minOrder || o.finalTotal < minOrder.finalTotal) minOrder = o;

      const totalQty = o.items.reduce((s, it) => s + it.quantity, 0);
      if (!orderWithMostItems || totalQty > orderWithMostItems.items.reduce((s, it) => s + it.quantity, 0)) {
        orderWithMostItems = o;
      }
      if (!orderWithMostDistinctProducts || o.items.length > orderWithMostDistinctProducts.items.length) {
        orderWithMostDistinctProducts = o;
      }
      if (!biggestDiscountOrder || o.discountAmount > biggestDiscountOrder.discountAmount) {
        biggestDiscountOrder = o;
      }
      if (isUnnamedCustomer(o.customerName)) anonymousCount++;
      if (o.items.length <= 1) singleItemOrdersCount++;
      else multiItemOrdersCount++;

      for (const b of bins) {
        if (o.finalTotal >= b.min && o.finalTotal <= b.max) {
          b.count++;
          break;
        }
      }
    });

    const valueBins = bins.map((b) => ({
      label: b.label,
      count: b.count,
      percent: totalOrders > 0 ? Math.round((b.count / totalOrders) * 100) : 0,
    }));

    // 5. Discounts Stats
    const discountedOrders = orders.filter((o) => o.discountAmount > 0);
    const discountedOrdersCount = discountedOrders.length;
    const discountedPercent = totalOrders > 0 ? Math.round((discountedOrdersCount / totalOrders) * 100) : 0;
    const avgDiscountAmount = discountedOrdersCount > 0 ? Math.round(totalDiscountAmount / discountedOrdersCount) : 0;

    const byMode = {
      percentCount: 0,
      percentTotal: 0,
      fixedCount: 0,
      fixedTotal: 0,
      finalCount: 0,
      finalTotal: 0,
    };

    orders.forEach((o) => {
      if (o.discountType === 'percent') {
        byMode.percentCount++;
        byMode.percentTotal += o.discountAmount;
      } else if (o.discountType === 'fixed' || o.discountType === 'amount') {
        byMode.fixedCount++;
        byMode.fixedTotal += o.discountAmount;
      } else if (o.discountType === 'final' || o.discountType === 'override' || o.discountType === 'target_total') {
        byMode.finalCount++;
        byMode.finalTotal += o.discountAmount;
      }
    });

    const nonDiscountedOrders = orders.filter((o) => o.discountAmount === 0);
    const avgWithDiscount =
      discountedOrdersCount > 0
        ? Math.round(discountedOrders.reduce((s, o) => s + o.finalTotal, 0) / discountedOrdersCount)
        : 0;
    const avgWithoutDiscount =
      nonDiscountedOrders.length > 0
        ? Math.round(nonDiscountedOrders.reduce((s, o) => s + o.finalTotal, 0) / nonDiscountedOrders.length)
        : 0;

    // 6. Time Analysis & Trend Buckets
    const dayMap: Record<string, { revenue: number; orderCount: number }> = {};
    const monthMap: Record<string, { revenue: number; orderCount: number }> = {};
    const dowCounts = [0, 0, 0, 0, 0, 0, 0];
    const dowRevenue = [0, 0, 0, 0, 0, 0, 0];

    orders.forEach((o) => {
      const saleDate = getOrderSaleDate(o);
      dayMap[saleDate] = dayMap[saleDate] || { revenue: 0, orderCount: 0 };
      dayMap[saleDate].revenue += o.finalTotal;
      dayMap[saleDate].orderCount += 1;

      const m = saleDate.slice(0, 7);
      monthMap[m] = monthMap[m] || { revenue: 0, orderCount: 0 };
      monthMap[m].revenue += o.finalTotal;
      monthMap[m].orderCount += 1;

      const d = parseLocalYmd(saleDate);
      const dow = d.getDay();
      dowCounts[dow]++;
      dowRevenue[dow] += o.finalTotal;
    });

    const trendSeries = this.buildTrendSeries(orders, periodRes.startDate, periodRes.endDate);

    const dayEntries = Object.entries(dayMap).map(([date, d]) => ({ date, ...d }));
    const bestDay = [...dayEntries].sort((a, b) => b.revenue - a.revenue)[0] || null;
    const monthEntries = Object.entries(monthMap).map(([month, d]) => ({
      month,
      count: d.orderCount,
      orderCount: d.orderCount,
      revenue: d.revenue,
    }));
    const bestMonth = [...monthEntries].sort((a, b) => b.revenue - a.revenue)[0] || null;
    const slowestMonth = [...monthEntries].sort((a, b) => a.revenue - b.revenue)[0] || null;

    const DOW_NAMES = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
    const dayOfWeekDistribution = [1, 2, 3, 4, 5, 6, 0].map((dow) => ({
      dayName: DOW_NAMES[dow],
      count: dowCounts[dow],
      revenue: dowRevenue[dow],
    }));
    const bestWeekdayEntry = [...dayOfWeekDistribution].sort((a, b) => b.count - a.count)[0];
    const bestWeekday = bestWeekdayEntry && bestWeekdayEntry.count > 0 ? bestWeekdayEntry.dayName : null;
    const monthlyStats = [...monthEntries].sort((a, b) => a.month.localeCompare(b.month));

    const distinctDates = Object.keys(dayMap).sort();
    let activeStreakDays = distinctDates.length > 0 ? 1 : 0;
    let currentStreak = 1;
    let longestGapDays = 0;

    for (let i = 1; i < distinctDates.length; i++) {
      const diffDays = diffCalendarDaysInclusive(distinctDates[i - 1], distinctDates[i]) - 1;
      if (diffDays === 1) {
        currentStreak++;
        if (currentStreak > activeStreakDays) activeStreakDays = currentStreak;
      } else {
        currentStreak = 1;
        const gap = Math.max(0, diffDays - 1);
        if (gap > longestGapDays) longestGapDays = gap;
      }
    }

    // 7. Store Records (all-time valid orders)
    const allProdMap: Record<string, number> = {};
    const allCustSpends: Record<string, { name: string; spent: number; count: number }> = {};
    let allMaxOrder: Order | null = null;
    let allMaxItemsOrder: Order | null = null;
    let allMaxDiscountOrder: Order | null = null;

    validAllOrders.forEach((o) => {
      if (!allMaxOrder || o.finalTotal > allMaxOrder.finalTotal) allMaxOrder = o;
      const q = o.items.reduce((s, it) => s + it.quantity, 0);
      if (!allMaxItemsOrder || q > allMaxItemsOrder.items.reduce((s, it) => s + it.quantity, 0)) allMaxItemsOrder = o;
      if (!allMaxDiscountOrder || o.discountAmount > allMaxDiscountOrder.discountAmount) allMaxDiscountOrder = o;

      o.items.forEach((it) => {
        allProdMap[it.productName] = (allProdMap[it.productName] || 0) + it.quantity;
      });
      if (!isUnnamedCustomer(o.customerName)) {
        const k = o.customerName.toLowerCase();
        if (!allCustSpends[k]) allCustSpends[k] = { name: o.customerName, spent: 0, count: 0 };
        allCustSpends[k].spent += o.finalTotal;
        allCustSpends[k].count += 1;
      }
    });

    const topLoyal = Object.values(allCustSpends).sort((a, b) => b.count - a.count)[0];
    const topSpender = Object.values(allCustSpends).sort((a, b) => b.spent - a.spent)[0];
    const topProduct = Object.entries(allProdMap).sort((a, b) => b[1] - a[1])[0];

    const records = {
      mostLoyalCustomer: topLoyal ? { name: topLoyal.name, count: topLoyal.count } : null,
      highestSpender: topSpender ? { name: topSpender.name, spent: topSpender.spent } : null,
      biggestOrder: allMaxOrder
        ? { id: (allMaxOrder as Order).id, total: (allMaxOrder as Order).finalTotal, customer: (allMaxOrder as Order).customerName }
        : null,
      mostItemsOrder: allMaxItemsOrder
        ? {
            id: (allMaxItemsOrder as Order).id,
            qty: (allMaxItemsOrder as Order).items.reduce((s, it) => s + it.quantity, 0),
            customer: (allMaxItemsOrder as Order).customerName,
          }
        : null,
      mostLovedProduct: topProduct ? { name: topProduct[0], qty: topProduct[1] } : null,
      busiestDay: bestDay ? { date: bestDay.date, count: bestDay.orderCount } : null,
      bestMonth: bestMonth ? { month: bestMonth.month, revenue: bestMonth.revenue } : null,
      totalOrdersMilestone: validAllOrders.length,
      totalCakesMilestone: validAllOrders.reduce((s, o) => s + o.items.reduce((itSum, it) => itSum + it.quantity, 0), 0),
      biggestDiscountRecorded:
        allMaxDiscountOrder && (allMaxDiscountOrder as Order).discountAmount > 0
          ? {
              id: (allMaxDiscountOrder as Order).id,
              amount: (allMaxDiscountOrder as Order).discountAmount,
              customer: (allMaxDiscountOrder as Order).customerName,
            }
          : null,
      firstStoreOrder: validAllOrders.length > 0 ? validAllOrders[validAllOrders.length - 1] : null,
    };

    // 8. Secondary Finance & Profit (truthful coverage, allows negative loss)
    const hasCostData = coveredLineCount > 0;
    const estimatedGrossProfit = hasCostData ? coveredRevenue - totalCost : null;
    const grossMarginPercent =
      hasCostData && coveredRevenue > 0 && estimatedGrossProfit !== null
        ? Number(((estimatedGrossProfit / coveredRevenue) * 100).toFixed(1))
        : null;
    const mostProfitableProduct = Object.entries(profitByProduct).sort((a, b) => b[1] - a[1])[0];

    // 9. Data Quality
    const ordersWithoutCustomerCount = orders.filter((o) => isUnnamedCustomer(o.customerName)).length;
    const productsWithoutImageCount = allProducts.filter((p) => !p.imageUrl).length;
    const productsWithoutPriceCount = allProducts.filter((p) => !p.unitPrice || p.unitPrice <= 0).length;
    const abnormalZeroTotalOrdersCount = orders.filter((o) => o.finalTotal === 0).length;

    const phoneMap: Record<string, number> = {};
    allCustomers.forEach((c) => {
      if (c.phone) {
        const pClean = c.phone.replace(/\D/g, '');
        if (pClean.length >= 8) {
          phoneMap[pClean] = (phoneMap[pClean] || 0) + 1;
        }
      }
    });
    const potentialDuplicateCustomersCount = Object.values(phoneMap).filter((cnt) => cnt > 1).length;

    return {
      period,
      periodLabel: periodRes.periodLabel,
      startDate: periodRes.startDate,
      endDate: periodRes.endDate,
      dateRangeDisplay: periodRes.dateRangeDisplay,
      isInvalidRange: periodRes.isInvalidRange,
      rangeError: periodRes.rangeError,
      filteredOrders: orders,
      overview: {
        totalOrders,
        ordersToday,
        ordersThisWeek,
        ordersThisMonth,
        ordersThisYear,
        totalGrossValue,
        totalDiscountAmount,
        totalNetOrderValue,
        totalFinalValue: totalNetOrderValue,
        avgOrderValue,
        medianOrderValue,
        totalItemsSold,
        quantityByUnit,
        avgItemsPerOrder,
        totalKnownCustomers,
        totalRecordedDeposit,
        ordersWithDepositCount,
        totalCollected: totalRecordedDeposit,
        totalRemaining: totalRemainingFromDeposits,
        completedOrdersCount,
        pendingOrdersCount,
        completionRate,
        momRevenueGrowth,
        momOrderGrowth,
      },
      comparison,
      trendSeries,
      customers: {
        topSpenders,
        topFrequent,
        topQuantities,
        repeatCustomersCount,
        oneTimeCustomersCount,
        repeatRate,
        firstCustomer: firstWithCust ? { name: firstWithCust.customerName, date: getOrderSaleDate(firstWithCust) } : null,
        latestCustomer: latestWithCust
          ? { name: latestWithCust.customerName, date: getOrderSaleDate(latestWithCust) }
          : null,
        avgDaysBetweenOrders: null,
        customerDiscounts,
      },
      products: {
        itemsByRevenue,
        bestSellersByQty,
        bestSellersByRevenue,
        byCategory,
        mostFrequentProduct: mostFrequentProduct
          ? { productName: mostFrequentProduct.productName, orderCount: mostFrequentProduct.orderCount }
          : null,
        leastSoldProduct: leastSoldProduct
          ? { productName: leastSoldProduct.productName, quantity: leastSoldProduct.quantity }
          : null,
        productCombos,
        revenueShare,
      },
      ordersStats: {
        maxOrder,
        minOrder,
        orderWithMostItems,
        orderWithMostDistinctProducts,
        biggestDiscountOrder,
        anonymousCount,
        identifiedCount: totalOrders - anonymousCount,
        singleItemOrdersCount,
        multiItemOrdersCount,
        valueBins,
      },
      discounts: {
        totalDiscountAmount,
        discountedOrdersCount,
        discountedPercent,
        avgDiscountAmount,
        byMode,
        avgWithDiscount,
        avgWithoutDiscount,
      },
      timeAnalysis: {
        bestDay,
        bestMonth,
        slowestMonth,
        dayOfWeekDistribution,
        bestWeekday,
        monthlyStats,
        activeStreakDays,
        longestGapDays,
      },
      records,
      finance: {
        hasCostData,
        coveredLineCount,
        totalLineCount,
        coveredOrderCount: coveredOrderIds.size,
        coveredRevenue,
        totalCost,
        estimatedGrossProfit,
        grossMarginPercent,
        mostProfitableProduct: mostProfitableProduct
          ? { productName: mostProfitableProduct[0], profit: Math.round(mostProfitableProduct[1]) }
          : null,
        itemsMissingCostCount: totalLineCount - coveredLineCount,
      },
      dataQuality: {
        ordersWithoutCustomerCount,
        productsWithoutImageCount,
        productsWithoutPriceCount,
        abnormalZeroTotalOrdersCount,
        potentialDuplicateCustomersCount,
      },
      inventory: this.computeInventoryAnalytics(
        inventoryDoc ?? createEmptyInventoryDocument(),
        allProducts,
        allOrders,
        periodRes.isInvalidRange ? null : periodRes.startDate,
        periodRes.isInvalidRange ? null : periodRes.endDate,
        periodRes.isInvalidRange,
        isInventoryCorrupted
      ),
    };
  }

  public computeInventoryAnalytics(
    inventoryDoc: InventoryDocument,
    allProducts: ReadonlyArray<Product>,
    allOrders: ReadonlyArray<Order>,
    startDate: string | null,
    endDate: string | null,
    isInvalidRange = false,
    isCorrupted = false
  ): InventoryAnalyticsSection {
    const activeReceiptsInPeriod = isInvalidRange
      ? []
      : inventoryDoc.receipts.filter((r) => {
          if (r.status !== 'active') return false;
          if (startDate && r.receiptDate < startDate) return false;
          if (endDate && r.receiptDate > endDate) return false;
          return true;
        });

    let recordedPurchaseTotal = 0;
    let pricedLineCount = 0;
    let missingPriceLineCount = 0;
    let totalLineCount = 0;

    const unitCounts = new Map<string, number>();
    const prodAgg = new Map<
      string,
      {
        productId: string;
        productName: string;
        unit: string;
        quantity: number;
        receiptIds: Set<string>;
        recordedTotal: number;
        pricedLineCount: number;
        missingPriceLineCount: number;
      }
    >();
    const productsById = new Map(allProducts.map((p) => [p.id, p]));

    for (const receipt of activeReceiptsInPeriod) {
      for (const item of receipt.items) {
        totalLineCount++;
        const unitKey = (item.unit || '').trim() || 'món';
        unitCounts.set(unitKey, (unitCounts.get(unitKey) || 0) + item.quantity);

        const catalogProd = productsById.get(item.productId);
        const key = `${item.productId}::${unitKey.toLowerCase()}`;
        let row = prodAgg.get(key);
        if (!row) {
          row = {
            productId: item.productId,
            productName: catalogProd?.name || item.productName,
            unit: unitKey,
            quantity: 0,
            receiptIds: new Set<string>(),
            recordedTotal: 0,
            pricedLineCount: 0,
            missingPriceLineCount: 0,
          };
          prodAgg.set(key, row);
        }

        row.quantity += item.quantity;
        row.receiptIds.add(receipt.id);

        if (item.unitCost !== undefined && item.unitCost !== null) {
          const lineTotal = safeMultiplyVnd(item.quantity, item.unitCost);
          recordedPurchaseTotal = safeAddVnd(recordedPurchaseTotal, lineTotal);
          row.recordedTotal = safeAddVnd(row.recordedTotal, lineTotal);
          pricedLineCount++;
          row.pricedLineCount++;
        } else {
          missingPriceLineCount++;
          row.missingPriceLineCount++;
        }
      }
    }

    const purchasedByUnit = Array.from(unitCounts.entries())
      .map(([unit, quantity]) => ({ unit, quantity }))
      .sort((a, b) => b.quantity - a.quantity || a.unit.localeCompare(b.unit));

    const purchasedByProduct: PurchaseProductBreakdownRow[] = Array.from(prodAgg.values())
      .map((r) => ({
        productId: r.productId,
        productName: r.productName,
        unit: r.unit,
        quantity: r.quantity,
        receiptCount: r.receiptIds.size,
        recordedTotal: r.recordedTotal,
        pricedLineCount: r.pricedLineCount,
        missingPriceLineCount: r.missingPriceLineCount,
      }))
      .sort(
        (a, b) =>
          b.recordedTotal - a.recordedTotal ||
          b.quantity - a.quantity ||
          a.productName.localeCompare(b.productName, 'vi')
      );

    // Current items needing restock (tracked, visible/active on POS, currently out_of_stock or low_stock)
    const itemsNeedingRestock: RestockItemRow[] = [];
    let trackedVisibleCount = 0;

    for (const product of allProducts) {
      if (product.isVisible === false) continue;
      const summary = computeProductStockSummary(product.id, inventoryDoc, allOrders, product);
      if (!summary.tracked || summary.currentStock === null) continue;
      trackedVisibleCount++;
      if (summary.status === 'out_of_stock' || summary.status === 'low_stock') {
        itemsNeedingRestock.push({
          productId: product.id,
          productName: product.name,
          category: getProductCategoryLabel(product),
          unit: summary.unit,
          currentStock: summary.currentStock,
          lowStockThreshold: summary.lowStockThreshold,
          status: summary.status,
          imageUrl: product.imageUrl,
          imagePreset: getProductImagePreset(product),
        });
      }
    }

    itemsNeedingRestock.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'out_of_stock' ? -1 : 1;
      return a.currentStock - b.currentStock || a.productName.localeCompare(b.productName, 'vi');
    });

    return {
      activeReceiptCount: activeReceiptsInPeriod.length,
      recordedPurchaseTotal,
      pricedLineCount,
      missingPriceLineCount,
      totalLineCount,
      purchasedByUnit,
      purchasedByProduct,
      itemsNeedingRestock,
      trackedVisibleCount,
      isCorrupted,
    };
  }

  private computePeriodComparison(
    validAllOrders: Order[],
    period: AnalyticsPeriod,
    startDate: string | null,
    endDate: string | null
  ): PeriodComparison | null {
    if (!startDate || !endDate || period === 'all' || startDate > endDate) {
      return null;
    }

    const spanDays = diffCalendarDaysInclusive(startDate, endDate);
    if (spanDays <= 0 || spanDays > 366) return null;

    const prevEnd = addDays(startDate, -1);
    const prevStart = addDays(prevEnd, -(spanDays - 1));

    const prevOrders = validAllOrders.filter((o) => {
      const d = getOrderSaleDate(o);
      return d >= prevStart && d <= prevEnd;
    });
    const curOrders = validAllOrders.filter((o) => {
      const d = getOrderSaleDate(o);
      return d >= startDate && d <= endDate;
    });

    const curNet = curOrders.reduce((s, o) => s + o.finalTotal, 0);
    const prevNet = prevOrders.reduce((s, o) => s + o.finalTotal, 0);

    const revenueChangePercent =
      prevNet > 0 ? Math.round(((curNet - prevNet) / prevNet) * 100) : null;
    const orderChangePercent =
      prevOrders.length > 0 ? Math.round(((curOrders.length - prevOrders.length) / prevOrders.length) * 100) : null;

    return {
      previousStartDate: prevStart,
      previousEndDate: prevEnd,
      previousRangeLabel:
        prevStart === prevEnd ? formatDate(prevStart) : `${formatDate(prevStart)} – ${formatDate(prevEnd)}`,
      previousNetValue: prevNet,
      previousOrders: prevOrders.length,
      revenueChangePercent,
      orderChangePercent,
    };
  }

  private buildTrendSeries(
    orders: Order[],
    explicitStart: string | null,
    explicitEnd: string | null
  ): { granularity: TrendGranularity; granularityLabel: string; buckets: TrendBucket[] } {
    let start = explicitStart;
    let end = explicitEnd;

    if (!start || !end) {
      const dates = orders.map(getOrderSaleDate).filter(Boolean).sort();
      if (dates.length === 0) {
        return { granularity: 'day', granularityLabel: 'Theo ngày', buckets: [] };
      }
      start = start || dates[0];
      end = end || dates[dates.length - 1];
    }

    if (start > end) {
      return { granularity: 'day', granularityLabel: 'Theo ngày', buckets: [] };
    }

    const spanDays = diffCalendarDaysInclusive(start, end);

    // 1. Short range (<= 31 days): daily buckets, zero-filled for days without orders
    if (spanDays <= 31) {
      const buckets: TrendBucket[] = [];
      const bucketMap = new Map<string, TrendBucket>();

      for (let i = 0; i < spanDays; i++) {
        const ymd = addDays(start, i);
        const [, mm, dd] = ymd.split('-');
        const b: TrendBucket = {
          key: ymd,
          label: `${dd}/${mm}`,
          fullLabel: formatDate(ymd),
          startDate: ymd,
          endDate: ymd,
          revenue: 0,
          orderCount: 0,
        };
        buckets.push(b);
        bucketMap.set(ymd, b);
      }

      orders.forEach((o) => {
        const d = getOrderSaleDate(o);
        const b = bucketMap.get(d);
        if (b) {
          b.revenue += o.finalTotal;
          b.orderCount += 1;
        }
      });

      return { granularity: 'day', granularityLabel: 'Theo ngày', buckets };
    }

    // 2. Medium range (32–120 days): weekly buckets (7-day blocks anchored at start)
    if (spanDays <= 120) {
      const buckets: TrendBucket[] = [];
      let cursor = start;
      while (cursor <= end) {
        const weekEndCandidate = addDays(cursor, 6);
        const bucketEnd = weekEndCandidate > end ? end : weekEndCandidate;
        const [, m1, d1] = cursor.split('-');
        buckets.push({
          key: `${cursor}_${bucketEnd}`,
          label: `${d1}/${m1}`,
          fullLabel: `${formatDate(cursor)} – ${formatDate(bucketEnd)}`,
          startDate: cursor,
          endDate: bucketEnd,
          revenue: 0,
          orderCount: 0,
        });
        cursor = addDays(bucketEnd, 1);
      }

      orders.forEach((o) => {
        const d = getOrderSaleDate(o);
        const b = buckets.find((bk) => d >= bk.startDate && d <= bk.endDate);
        if (b) {
          b.revenue += o.finalTotal;
          b.orderCount += 1;
        }
      });

      return { granularity: 'week', granularityLabel: 'Theo tuần', buckets };
    }

    // 3. Long range (> 120 days): monthly buckets
    const buckets: TrendBucket[] = [];
    const bucketMap = new Map<string, TrendBucket>();
    const startObj = parseLocalYmd(start);
    const endObj = parseLocalYmd(end);

    let y = startObj.getFullYear();
    let m = startObj.getMonth();
    const endY = endObj.getFullYear();
    const endM = endObj.getMonth();

    while (y < endY || (y === endY && m <= endM)) {
      const mm = String(m + 1).padStart(2, '0');
      const ym = `${y}-${mm}`;
      const monthFirst = `${ym}-01`;
      const monthLastObj = new Date(y, m + 1, 0);
      const monthLast = formatYmd(monthLastObj);

      const b: TrendBucket = {
        key: ym,
        label: `T${m + 1}/${String(y).slice(-2)}`,
        fullLabel: `Tháng ${mm}/${y}`,
        startDate: monthFirst < start ? start : monthFirst,
        endDate: monthLast > end ? end : monthLast,
        revenue: 0,
        orderCount: 0,
      };
      buckets.push(b);
      bucketMap.set(ym, b);

      m += 1;
      if (m > 11) {
        m = 0;
        y += 1;
      }
    }

    orders.forEach((o) => {
      const ym = getOrderSaleDate(o).slice(0, 7);
      const b = bucketMap.get(ym);
      if (b) {
        b.revenue += o.finalTotal;
        b.orderCount += 1;
      }
    });

    return { granularity: 'month', granularityLabel: 'Theo tháng', buckets };
  }
}

export const analyticsService = new AnalyticsService();
