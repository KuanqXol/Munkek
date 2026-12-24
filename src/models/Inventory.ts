import type { Order } from './Order.ts';
import { type Product, getProductUnitLabel } from './Product.ts';
import { formatCurrency, formatDate } from '../utils/formatters.ts';

export const CURRENT_INVENTORY_SCHEMA_VERSION = 1;

export interface InventoryTrackingConfig {
  productId: string;
  trackedSince: string; // ISO 8601 timestamp when stock tracking started
  openingStock: number; // Integer >= 0
  unit: string; // Locked inventory unit once tracked
  lowStockThreshold?: number; // Optional integer >= 0; if omitted, only warns at 0
  updatedAt: string;
}

export interface PurchaseReceiptItem {
  id: string; // Stable line ID
  productId: string;
  productName: string; // Snapshot at receipt time
  unit: string; // Snapshot at receipt time
  quantity: number; // Positive integer
  unitCost?: number; // Optional integer VND >= 0 (0 is explicit free item; undefined is unrecorded)
}

export type PurchaseReceiptStatus = 'active' | 'cancelled';

export interface PurchaseReceipt {
  id: string; // e.g. "PN-0001"
  receiptDate: string; // YYYY-MM-DD (editable received date)
  receiptTime?: string; // Optional HH:mm
  supplierName?: string; // Optional free-text supplier
  note?: string;
  status: PurchaseReceiptStatus;
  items: PurchaseReceiptItem[];
  createdAt: string; // Immutable system creation timestamp
  updatedAt: string;
  cancelledAt?: string;
  stockAppliedAt?: string; // System timestamp when stock impact was applied
}

export interface StockAdjustment {
  id: string; // e.g. "DC-0001"
  productId: string;
  productName: string;
  unit: string;
  previousStock: number;
  actualStock: number; // Integer >= 0
  delta: number; // Signed integer = actualStock - previousStock
  reason: string;
  createdAt: string; // ISO 8601
}

export interface InventoryDocument {
  schemaVersion: number;
  updatedAt: string;
  revision?: number;
  trackedProducts: Record<string, InventoryTrackingConfig>;
  receipts: PurchaseReceipt[];
  adjustments: StockAdjustment[];
}

export type StockStatus = 'untracked' | 'out_of_stock' | 'low_stock' | 'in_stock';

export interface LatestPurchaseCost {
  unitCost: number;
  receiptDate: string;
  receiptTime?: string;
  receiptId: string;
  createdAt: string;
}

export interface ProductStockSummary {
  productId: string;
  tracked: boolean;
  unit: string;
  currentStock: number | null;
  openingStock: number;
  totalReceived: number;
  totalAdjusted: number;
  totalSold: number;
  lowStockThreshold?: number;
  trackedSince?: string;
  status: StockStatus;
  latestCost: LatestPurchaseCost | null;
}

export interface ReceiptTotalsSummary {
  recordedTotal: number;
  pricedLineCount: number;
  missingPriceLineCount: number;
  totalLineCount: number;
  quantityByUnit: Array<{ unit: string; quantity: number }>;
}

export interface StockHistoryEntry {
  id: string;
  type: 'opening' | 'receipt' | 'order' | 'adjustment';
  delta: number;
  recordedDate: string; // YYYY-MM-DD
  recordedTime?: string;
  sortTimestamp: string;
  referenceId?: string;
  referenceType?: 'receipt' | 'order';
  label: string;
  note?: string;
  unit: string;
}

export interface StockImpactPreviewItem {
  productId: string;
  productName: string;
  unit: string;
  currentStock: number;
  delta: number;
  resultingStock: number;
  isNegative: boolean;
  latestAdjustmentAfter?: StockAdjustment;
}

export interface StockShortageDetail {
  productId: string;
  productName: string;
  unit: string;
  available: number;
  requested: number;
}

export class InsufficientStockError extends Error {
  public readonly shortages: StockShortageDetail[];

  constructor(shortages: StockShortageDetail[], message?: string) {
    const defaultMsg =
      message ||
      shortages
        .map(
          (s) =>
            `"${s.productName}" chỉ còn ${s.available}${s.unit ? ` ${s.unit}` : ''}, không đủ cho yêu cầu ${s.requested}${s.unit ? ` ${s.unit}` : ''}.`
        )
        .join(' ');
    super(defaultMsg);
    this.name = 'InsufficientStockError';
    this.shortages = shortages;
  }
}

export class NegativeStockError extends Error {
  public readonly impacts: StockImpactPreviewItem[];

  constructor(impacts: StockImpactPreviewItem[], message?: string) {
    const offending = impacts.filter((i) => i.isNegative);
    const defaultMsg =
      message ||
      'Không thể thực hiện vì sẽ làm tồn kho âm: ' +
        offending
          .map(
            (i) =>
              `${i.productName} (${i.productId}): hiện có ${i.currentStock}${i.unit ? ` ${i.unit}` : ''}, tác động ${i.delta > 0 ? '+' : ''}${i.delta} → ${i.resultingStock}`
          )
          .join('; ');
    super(defaultMsg);
    this.name = 'NegativeStockError';
    this.impacts = impacts;
  }
}

export function createEmptyInventoryDocument(): InventoryDocument {
  return {
    schemaVersion: CURRENT_INVENTORY_SCHEMA_VERSION,
    updatedAt: '',
    revision: 0,
    trackedProducts: {},
    receipts: [],
    adjustments: [],
  };
}

export function assertSafeNonNegativeInt(value: unknown, fieldLabel: string): number {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : Number(value);
  if (typeof value === 'boolean' || value === null || value === undefined || value === '' || !Number.isFinite(num) || !Number.isSafeInteger(num) || num < 0) {
    throw new Error(`${fieldLabel} phải là số nguyên không âm hợp lệ.`);
  }
  return num;
}

export function assertSafePositiveInt(value: unknown, fieldLabel: string): number {
  const num = assertSafeNonNegativeInt(value, fieldLabel);
  if (num <= 0) {
    throw new Error(`${fieldLabel} phải là số nguyên lớn hơn 0.`);
  }
  return num;
}

export function safeMultiplyVnd(quantity: number, unitCost: number): number {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || !Number.isSafeInteger(unitCost) || unitCost < 0) {
    throw new Error('Số lượng hoặc đơn giá nhập không nằm trong phạm vi số nguyên an toàn.');
  }
  if (quantity > 0 && unitCost > Math.floor(Number.MAX_SAFE_INTEGER / quantity)) {
    throw new Error('Thành tiền dòng nhập vượt quá giới hạn số nguyên an toàn.');
  }
  return quantity * unitCost;
}

export function safeAddVnd(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b > Number.MAX_SAFE_INTEGER - a) {
    throw new Error('Tổng tiền nhập vượt quá giới hạn số nguyên an toàn.');
  }
  return a + b;
}

export function computeReceiptTotals(items: ReadonlyArray<Pick<PurchaseReceiptItem, 'quantity' | 'unitCost' | 'unit'>>): ReceiptTotalsSummary {
  let recordedTotal = 0;
  let pricedLineCount = 0;
  let missingPriceLineCount = 0;
  const unitMap = new Map<string, number>();

  for (const item of items) {
    const qty = Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 0;
    const unitKey = (item.unit || '').trim() || 'món';
    unitMap.set(unitKey, (unitMap.get(unitKey) || 0) + qty);

    if (item.unitCost !== undefined && item.unitCost !== null) {
      const lineCost = safeMultiplyVnd(qty, item.unitCost);
      recordedTotal = safeAddVnd(recordedTotal, lineCost);
      pricedLineCount++;
    } else {
      missingPriceLineCount++;
    }
  }

  const quantityByUnit = Array.from(unitMap.entries())
    .map(([unit, quantity]) => ({ unit, quantity }))
    .sort((a, b) => b.quantity - a.quantity || a.unit.localeCompare(b.unit));

  return {
    recordedTotal,
    pricedLineCount,
    missingPriceLineCount,
    totalLineCount: items.length,
    quantityByUnit,
  };
}

export function formatReceiptCostSummary(totals: ReceiptTotalsSummary): string {
  if (totals.totalLineCount === 0) {
    return '0 ₫';
  }
  if (totals.pricedLineCount === 0) {
    return 'Chưa ghi tiền nhập';
  }
  if (totals.missingPriceLineCount > 0) {
    return `${formatCurrency(totals.recordedTotal)} đã ghi · ${totals.missingPriceLineCount} dòng chưa có giá`;
  }
  return formatCurrency(totals.recordedTotal);
}

export function formatReceiptDateTime(receiptDate: string, receiptTime?: string): {
  dateLabel: string;
  timeLabel: string;
  fullLabel: string;
  hasTime: boolean;
} {
  const dateLabel = receiptDate ? formatDate(receiptDate) : 'Chưa rõ ngày';
  const cleanTime = receiptTime?.trim();
  if (cleanTime) {
    return {
      dateLabel,
      timeLabel: cleanTime,
      fullLabel: `${dateLabel} • ${cleanTime}`,
      hasTime: true,
    };
  }
  return {
    dateLabel,
    timeLabel: 'Chưa ghi giờ',
    fullLabel: `${dateLabel} (Chưa ghi giờ)`,
    hasTime: false,
  };
}

export function formatStockQuantity(quantity: number, unit?: string): string {
  const cleanUnit = unit?.trim();
  return cleanUnit ? `${quantity} ${cleanUnit}` : String(quantity);
}

export function compareReceiptsNewestFirst(a: PurchaseReceipt, b: PurchaseReceipt): number {
  return (
    b.receiptDate.localeCompare(a.receiptDate) ||
    (b.receiptTime || '').localeCompare(a.receiptTime || '') ||
    b.createdAt.localeCompare(a.createdAt) ||
    b.id.localeCompare(a.id)
  );
}

/**
 * Latest priced unit cost for a product from active receipts,
 * ordered by recorded receiptDate/receiptTime with deterministic tie-breakers.
 */
export function getLatestPricedCost(
  productId: string,
  receipts: ReadonlyArray<PurchaseReceipt>
): LatestPurchaseCost | null {
  const activeReceipts = receipts
    .filter((r) => r.status === 'active')
    .sort(compareReceiptsNewestFirst);

  for (const receipt of activeReceipts) {
    // Walk lines in reverse so if multiple priced lines for the same product exist on the same receipt, the last entered wins deterministically
    for (let i = receipt.items.length - 1; i >= 0; i--) {
      const item = receipt.items[i];
      if (item.productId === productId && item.unitCost !== undefined && item.unitCost !== null) {
        return {
          unitCost: item.unitCost,
          receiptDate: receipt.receiptDate,
          receiptTime: receipt.receiptTime,
          receiptId: receipt.id,
          createdAt: receipt.createdAt,
        };
      }
    }
  }
  return null;
}

/**
 * Check whether an order participates in inventory deduction for a given tracked product.
 */
export function doesOrderCountForProduct(
  order: Pick<Order, 'status' | 'stockTimestamp' | 'stockMode'>,
  config: InventoryTrackingConfig
): boolean {
  if (order.status === 'cancelled') return false;
  if (order.stockMode === 'excluded_opening') return false;
  if (!order.stockTimestamp) return false; // Legacy v1.0.1 order before inventory feature
  return order.stockTimestamp >= config.trackedSince;
}

/**
 * Aggregate stock deduction quantities per productId for a single order,
 * given the tracked product configurations.
 */
export function getOrderDeductedQuantities(
  order: Pick<Order, 'status' | 'stockTimestamp' | 'stockMode' | 'items'>,
  trackedProducts: Record<string, InventoryTrackingConfig>
): Map<string, number> {
  const map = new Map<string, number>();
  if (order.status === 'cancelled' || order.stockMode === 'excluded_opening' || !order.stockTimestamp) {
    return map;
  }

  for (const item of order.items || []) {
    if (!item.productId) continue; // Manual free-text line without productId stays outside inventory
    const config = trackedProducts[item.productId];
    if (!config) continue;
    if (!doesOrderCountForProduct(order, config)) continue;
    const qty = Math.max(0, Math.round(Number(item.quantity) || 0));
    if (qty > 0) {
      map.set(item.productId, (map.get(item.productId) || 0) + qty);
    }
  }

  return map;
}

/**
 * Pure single-source-of-truth stock formula:
 * currentStock = openingStock + sum(active receipt items) + sum(adjustments delta) - sum(counted order items)
 */
export function computeProductStockSummary(
  productId: string,
  doc: InventoryDocument,
  orders: ReadonlyArray<Order>,
  product?: Partial<Product>
): ProductStockSummary {
  const config = doc.trackedProducts[productId];
  const latestCost = getLatestPricedCost(productId, doc.receipts);

  if (!config) {
    const unit = product ? getProductUnitLabel(product) : '';
    return {
      productId,
      tracked: false,
      unit,
      currentStock: null,
      openingStock: 0,
      totalReceived: 0,
      totalAdjusted: 0,
      totalSold: 0,
      status: 'untracked',
      latestCost,
    };
  }

  let totalReceived = 0;
  for (const receipt of doc.receipts) {
    if (receipt.status !== 'active') continue;
    for (const item of receipt.items) {
      if (item.productId === productId) {
        totalReceived += item.quantity;
      }
    }
  }

  let totalAdjusted = 0;
  for (const adj of doc.adjustments) {
    if (adj.productId === productId) {
      totalAdjusted += adj.delta;
    }
  }

  let totalSold = 0;
  for (const order of orders) {
    if (!doesOrderCountForProduct(order, config)) continue;
    for (const item of order.items || []) {
      if (item.productId === productId) {
        totalSold += Math.max(0, Math.round(Number(item.quantity) || 0));
      }
    }
  }

  const currentStock = config.openingStock + totalReceived + totalAdjusted - totalSold;
  const threshold = config.lowStockThreshold;
  let status: StockStatus = 'in_stock';
  if (currentStock <= 0) {
    status = 'out_of_stock';
  } else if (threshold !== undefined && currentStock <= threshold) {
    status = 'low_stock';
  }

  return {
    productId,
    tracked: true,
    unit: config.unit,
    currentStock,
    openingStock: config.openingStock,
    totalReceived,
    totalAdjusted,
    totalSold,
    lowStockThreshold: threshold,
    trackedSince: config.trackedSince,
    status,
    latestCost,
  };
}

/**
 * Strictly validate and normalize an InventoryDocument read from storage.
 * Throws an error on unknown schemaVersion or malformed structure so corrupted files are never overwritten.
 */
export function parseAndValidateInventoryDocument(raw: unknown): InventoryDocument {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Tệp kho hàng (inventory.json) không đúng cấu trúc đối tượng JSON.');
  }

  const obj = raw as Record<string, unknown>;
  const schemaVersion = obj.schemaVersion;
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error('Tệp kho hàng thiếu hoặc sai phiên bản schema (schemaVersion).');
  }
  if (schemaVersion > CURRENT_INVENTORY_SCHEMA_VERSION) {
    throw new Error(
      `Tệp kho hàng có phiên bản schema v${schemaVersion} mới hơn bản MunKek hiện tại (hỗ trợ tối đa v${CURRENT_INVENTORY_SCHEMA_VERSION}).`
    );
  }

  if (!obj.trackedProducts || typeof obj.trackedProducts !== 'object' || Array.isArray(obj.trackedProducts)) {
    throw new Error('Tệp kho hàng thiếu danh sách trackedProducts hợp lệ.');
  }
  if (!Array.isArray(obj.receipts)) {
    throw new Error('Tệp kho hàng thiếu danh sách receipts hợp lệ.');
  }
  if (!Array.isArray(obj.adjustments)) {
    throw new Error('Tệp kho hàng thiếu danh sách adjustments hợp lệ.');
  }

  const trackedProducts: Record<string, InventoryTrackingConfig> = {};
  for (const [key, val] of Object.entries(obj.trackedProducts as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      throw new Error(`Cấu hình theo dõi tồn của mã "${key}" bị hỏng.`);
    }
    const cfg = val as Record<string, unknown>;
    const productId = String(cfg.productId || key).trim();
    if (!productId) {
      throw new Error('Cấu hình theo dõi tồn thiếu mã sản phẩm.');
    }
    const trackedSince = typeof cfg.trackedSince === 'string' && cfg.trackedSince.trim() ? cfg.trackedSince.trim() : '';
    if (!trackedSince) {
      throw new Error(`Cấu hình theo dõi tồn của mã "${productId}" thiếu mốc thời gian trackedSince.`);
    }
    const openingStock = assertSafeNonNegativeInt(cfg.openingStock, `Tồn đầu kỳ của "${productId}"`);
    const unit = typeof cfg.unit === 'string' ? cfg.unit.trim() : '';
    let lowStockThreshold: number | undefined;
    if (cfg.lowStockThreshold !== undefined && cfg.lowStockThreshold !== null && cfg.lowStockThreshold !== '') {
      lowStockThreshold = assertSafeNonNegativeInt(cfg.lowStockThreshold, `Ngưỡng sắp hết của "${productId}"`);
    }
    trackedProducts[productId] = {
      productId,
      trackedSince,
      openingStock,
      unit,
      lowStockThreshold,
      updatedAt: typeof cfg.updatedAt === 'string' ? cfg.updatedAt : trackedSince,
    };
  }

  const receipts: PurchaseReceipt[] = obj.receipts.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Phiếu nhập thứ ${idx + 1} không hợp lệ.`);
    }
    const r = entry as Record<string, unknown>;
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : '';
    const receiptDate = typeof r.receiptDate === 'string' && r.receiptDate.trim() ? r.receiptDate.trim() : '';
    if (!id || !receiptDate) {
      throw new Error(`Phiếu nhập thứ ${idx + 1} thiếu mã phiếu hoặc ngày nhập.`);
    }
    const status = r.status === 'cancelled' ? 'cancelled' : r.status === 'active' ? 'active' : null;
    if (!status) {
      throw new Error(`Phiếu nhập "${id}" có trạng thái không hợp lệ.`);
    }
    if (!Array.isArray(r.items) || r.items.length === 0) {
      throw new Error(`Phiếu nhập "${id}" thiếu danh sách dòng hàng.`);
    }

    const items: PurchaseReceiptItem[] = r.items.map((line, lIdx) => {
      if (!line || typeof line !== 'object' || Array.isArray(line)) {
        throw new Error(`Dòng ${lIdx + 1} của phiếu "${id}" không hợp lệ.`);
      }
      const it = line as Record<string, unknown>;
      const lineId = typeof it.id === 'string' && it.id.trim() ? it.id.trim() : `${id}-L${lIdx + 1}`;
      const productId = typeof it.productId === 'string' && it.productId.trim() ? it.productId.trim() : '';
      const productName = typeof it.productName === 'string' && it.productName.trim() ? it.productName.trim() : '';
      if (!productId || !productName) {
        throw new Error(`Dòng ${lIdx + 1} của phiếu "${id}" thiếu mã hoặc tên sản phẩm.`);
      }
      const quantity = assertSafePositiveInt(it.quantity, `Số lượng dòng ${lIdx + 1} phiếu "${id}"`);
      let unitCost: number | undefined;
      if (it.unitCost !== undefined && it.unitCost !== null && it.unitCost !== '') {
        unitCost = assertSafeNonNegativeInt(it.unitCost, `Giá nhập dòng ${lIdx + 1} phiếu "${id}"`);
        safeMultiplyVnd(quantity, unitCost);
      }
      return {
        id: lineId,
        productId,
        productName,
        unit: typeof it.unit === 'string' ? it.unit.trim() : '',
        quantity,
        unitCost,
      };
    });

    // Validate aggregate total fits in safe integer
    computeReceiptTotals(items);

    return {
      id,
      receiptDate,
      receiptTime: typeof r.receiptTime === 'string' && r.receiptTime.trim() ? r.receiptTime.trim() : undefined,
      supplierName: typeof r.supplierName === 'string' && r.supplierName.trim() ? r.supplierName.trim() : undefined,
      note: typeof r.note === 'string' && r.note.trim() ? r.note.trim() : undefined,
      status,
      items,
      createdAt: typeof r.createdAt === 'string' && r.createdAt.trim() ? r.createdAt.trim() : new Date().toISOString(),
      updatedAt: typeof r.updatedAt === 'string' && r.updatedAt.trim() ? r.updatedAt.trim() : new Date().toISOString(),
      cancelledAt: typeof r.cancelledAt === 'string' && r.cancelledAt.trim() ? r.cancelledAt.trim() : undefined,
      stockAppliedAt: typeof r.stockAppliedAt === 'string' && r.stockAppliedAt.trim() ? r.stockAppliedAt.trim() : undefined,
    };
  });

  const adjustments: StockAdjustment[] = obj.adjustments.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Bản ghi điều chỉnh tồn thứ ${idx + 1} không hợp lệ.`);
    }
    const a = entry as Record<string, unknown>;
    const id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : '';
    const productId = typeof a.productId === 'string' && a.productId.trim() ? a.productId.trim() : '';
    if (!id || !productId) {
      throw new Error(`Bản ghi điều chỉnh thứ ${idx + 1} thiếu mã bản ghi hoặc mã sản phẩm.`);
    }
    const previousStock = Number(a.previousStock);
    const actualStock = assertSafeNonNegativeInt(a.actualStock, `Số đếm điều chỉnh "${id}"`);
    const delta = Number(a.delta);
    if (!Number.isSafeInteger(previousStock) || !Number.isSafeInteger(delta)) {
      throw new Error(`Bản ghi điều chỉnh "${id}" có giá trị tồn hoặc chênh lệch không hợp lệ.`);
    }
    return {
      id,
      productId,
      productName: typeof a.productName === 'string' ? a.productName.trim() : productId,
      unit: typeof a.unit === 'string' ? a.unit.trim() : '',
      previousStock,
      actualStock,
      delta,
      reason: typeof a.reason === 'string' && a.reason.trim() ? a.reason.trim() : 'Kiểm lại hàng',
      createdAt: typeof a.createdAt === 'string' && a.createdAt.trim() ? a.createdAt.trim() : new Date().toISOString(),
    };
  });

  return {
    schemaVersion,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
    revision: typeof obj.revision === 'number' && Number.isSafeInteger(obj.revision) ? obj.revision : 0,
    trackedProducts,
    receipts,
    adjustments,
  };
}
