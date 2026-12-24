import {
  type InventoryDocument,
  type InventoryTrackingConfig,
  type LatestPurchaseCost,
  type ProductStockSummary,
  type PurchaseReceipt,
  type PurchaseReceiptItem,
  type StockAdjustment,
  type StockHistoryEntry,
  type StockImpactPreviewItem,
  type StockShortageDetail,
  InsufficientStockError,
  NegativeStockError,
  assertSafeNonNegativeInt,
  assertSafePositiveInt,
  compareReceiptsNewestFirst,
  computeProductStockSummary,
  computeReceiptTotals,
  createEmptyInventoryDocument,
  doesOrderCountForProduct,
  getLatestPricedCost,
  getOrderDeductedQuantities,
  safeMultiplyVnd,
} from '../models/Inventory.ts';
import type { Order } from '../models/Order.ts';
import { type Product, getProductUnitLabel } from '../models/Product.ts';
import { storageService } from './storageService.ts';
import { runStockTransaction } from './stockLock.ts';
import { orderService } from './orderService.ts';
import { productService } from './productService.ts';
import { extractDatePart, getTodayString, removeVietnameseTones } from '../utils/formatters.ts';

export type InventoryStatus = 'READY' | 'CORRUPTED';

export interface ReceiptLineInput {
  id?: string;
  productId: string;
  productName?: string;
  unit?: string;
  quantity: number | string;
  unitCost?: number | string | null;
}

export interface InitialTrackingInput {
  openingStock: number | string;
  lowStockThreshold?: number | string | null;
}

export interface CreateReceiptInput {
  id?: string; // Optional stable ID preserved across retries
  receiptDate: string; // YYYY-MM-DD
  receiptTime?: string; // Optional HH:mm
  supplierName?: string;
  note?: string;
  items: ReceiptLineInput[];
  initialTracking?: Record<string, InitialTrackingInput>;
}

export interface UpdateReceiptInput {
  receiptDate: string;
  receiptTime?: string;
  supplierName?: string;
  note?: string;
  items: ReceiptLineInput[];
  initialTracking?: Record<string, InitialTrackingInput>;
}

export interface AdjustStockInput {
  productId: string;
  actualStock: number | string;
  reason: string;
  expectedCurrentStock?: number;
}

export interface ReceiptFilterOptions {
  searchQuery?: string;
  startDate?: string;
  endDate?: string;
  productId?: string;
  status?: 'active' | 'cancelled' | 'all';
}

function cloneDoc(doc: InventoryDocument): InventoryDocument {
  return JSON.parse(JSON.stringify(doc)) as InventoryDocument;
}

function bumpTimestampAfter(baseIso: string, minExclusiveIso?: string): string {
  if (!minExclusiveIso) return baseIso;
  if (baseIso > minExclusiveIso) return baseIso;
  const parsed = Date.parse(minExclusiveIso);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed + 1).toISOString();
  }
  return new Date(Date.now() + 1).toISOString();
}

function parseOptionalUnitCost(raw: number | string | null | undefined, lineNum: number): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string' && raw.trim() === '') return undefined;
  return assertSafeNonNegativeInt(raw, `Giá nhập dòng ${lineNum}`);
}

function parseOptionalThreshold(raw: number | string | null | undefined): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string' && raw.trim() === '') return undefined;
  return assertSafeNonNegativeInt(raw, 'Ngưỡng sắp hết');
}

class InventoryService {
  private doc: InventoryDocument = createEmptyInventoryDocument();
  private status: InventoryStatus = 'READY';
  private errorMessage = '';
  private isInitialized = false;
  private hasFileOnDisk = false;

  public async init(forceReload = false): Promise<{ status: InventoryStatus; error?: string }> {
    if (this.isInitialized && !forceReload) {
      return { status: this.status, error: this.errorMessage || undefined };
    }

    try {
      const res = await storageService.loadInventory();
      this.doc = res.document;
      this.hasFileOnDisk = res.exists;
      this.status = 'READY';
      this.errorMessage = '';
      this.isInitialized = true;
      return { status: 'READY' };
    } catch (err) {
      this.doc = createEmptyInventoryDocument();
      this.hasFileOnDisk = true;
      this.status = 'CORRUPTED';
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.isInitialized = true;
      return { status: 'CORRUPTED', error: this.errorMessage };
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.isInitialized) {
      await this.init();
    }
  }

  public getStatus(): InventoryStatus {
    return this.status;
  }

  public isCorrupted(): boolean {
    return this.status === 'CORRUPTED';
  }

  public getErrorMessage(): string {
    return this.errorMessage;
  }

  public assertWritable(): void {
    if (this.status === 'CORRUPTED') {
      throw new Error(
        this.errorMessage ||
          'Tệp dữ liệu kho (inventory.json) đang bị lỗi. Các thao tác ảnh hưởng tồn kho đã bị khóa để bảo vệ dữ liệu gốc.'
      );
    }
  }

  public getDocumentSnapshot(): InventoryDocument {
    return cloneDoc(this.doc);
  }

  public hasTrackedProducts(): boolean {
    return Object.keys(this.doc.trackedProducts).length > 0;
  }

  public hasInventoryData(): boolean {
    return (
      this.hasFileOnDisk ||
      this.hasTrackedProducts() ||
      this.doc.receipts.length > 0 ||
      this.doc.adjustments.length > 0
    );
  }

  public isTracked(productId: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.doc.trackedProducts, productId);
  }

  public getTrackingConfig(productId: string): InventoryTrackingConfig | undefined {
    const cfg = this.doc.trackedProducts[productId];
    return cfg ? { ...cfg } : undefined;
  }

  public getTrackedProductsMap(): Record<string, InventoryTrackingConfig> {
    return cloneDoc(this.doc).trackedProducts;
  }

  public getMaxTrackedSince(): string | undefined {
    let maxTs: string | undefined;
    for (const cfg of Object.values(this.doc.trackedProducts)) {
      if (!maxTs || cfg.trackedSince > maxTs) {
        maxTs = cfg.trackedSince;
      }
    }
    return maxTs;
  }

  public generateNextReceiptId(receipts: ReadonlyArray<PurchaseReceipt> = this.doc.receipts): string {
    let max = 0;
    const regex = /^PN-(\d+)$/i;
    for (const r of receipts) {
      const m = r.id.match(regex);
      if (m && m[1]) {
        const n = parseInt(m[1], 10);
        if (n > max) max = n;
      }
    }
    return `PN-${String(max + 1).padStart(4, '0')}`;
  }

  public generateNextAdjustmentId(adjustments: ReadonlyArray<StockAdjustment> = this.doc.adjustments): string {
    let max = 0;
    const regex = /^DC-(\d+)$/i;
    for (const a of adjustments) {
      const m = a.id.match(regex);
      if (m && m[1]) {
        const n = parseInt(m[1], 10);
        if (n > max) max = n;
      }
    }
    return `DC-${String(max + 1).padStart(4, '0')}`;
  }

  private generateLineId(receiptId: string, index: number): string {
    const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `${receiptId}-L${index + 1}-${rand}`;
  }

  public async getAllReceipts(filters?: ReceiptFilterOptions): Promise<PurchaseReceipt[]> {
    await this.ensureLoaded();
    let list = [...this.doc.receipts];

    if (filters) {
      const statusFilter = filters.status || 'active';
      if (statusFilter !== 'all') {
        list = list.filter((r) => r.status === statusFilter);
      }

      if (filters.startDate) {
        list = list.filter((r) => r.receiptDate >= filters.startDate!);
      }
      if (filters.endDate) {
        list = list.filter((r) => r.receiptDate <= filters.endDate!);
      }
      if (filters.productId && filters.productId !== 'all') {
        list = list.filter((r) => r.items.some((it) => it.productId === filters.productId));
      }
      if (filters.searchQuery && filters.searchQuery.trim()) {
        const q = removeVietnameseTones(filters.searchQuery.trim());
        list = list.filter((r) => {
          if (r.id.toLowerCase().includes(q)) return true;
          if (r.supplierName && removeVietnameseTones(r.supplierName).includes(q)) return true;
          if (r.note && removeVietnameseTones(r.note).includes(q)) return true;
          return r.items.some(
            (it) =>
              it.productId.toLowerCase().includes(q) ||
              removeVietnameseTones(it.productName).includes(q)
          );
        });
      }
    }

    list.sort(compareReceiptsNewestFirst);
    return list.map((r) => JSON.parse(JSON.stringify(r)) as PurchaseReceipt);
  }

  public async getReceiptById(id: string): Promise<PurchaseReceipt | undefined> {
    await this.ensureLoaded();
    const found = this.doc.receipts.find((r) => r.id === id);
    return found ? (JSON.parse(JSON.stringify(found)) as PurchaseReceipt) : undefined;
  }

  public getLatestPricedCostForProduct(productId: string): LatestPurchaseCost | null {
    return getLatestPricedCost(productId, this.doc.receipts);
  }

  public getLatestAdjustmentAfter(productId: string, isoTimestamp: string): StockAdjustment | undefined {
    const matches = this.doc.adjustments
      .filter((a) => a.productId === productId && a.createdAt > isoTimestamp)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return matches[0] ? { ...matches[0] } : undefined;
  }

  public getStockSummarySync(
    productId: string,
    orders: ReadonlyArray<Order>,
    product?: Partial<Product>
  ): ProductStockSummary {
    return computeProductStockSummary(productId, this.doc, orders, product);
  }

  public async getStockSummary(productId: string): Promise<ProductStockSummary> {
    await this.ensureLoaded();
    const [orders, product] = await Promise.all([
      orderService.getAllOrders(),
      productService.getProductById(productId),
    ]);
    return computeProductStockSummary(productId, this.doc, orders, product);
  }

  public async getAllStockSummaries(
    productsOverride?: ReadonlyArray<Product>,
    ordersOverride?: ReadonlyArray<Order>
  ): Promise<Map<string, ProductStockSummary>> {
    await this.ensureLoaded();
    const [products, orders] = await Promise.all([
      productsOverride ? Promise.resolve(productsOverride) : productService.getAllProducts(),
      ordersOverride ? Promise.resolve(ordersOverride) : orderService.getAllOrders(),
    ]);
    const map = new Map<string, ProductStockSummary>();
    for (const p of products) {
      map.set(p.id, computeProductStockSummary(p.id, this.doc, orders, p));
    }
    for (const productId of Object.keys(this.doc.trackedProducts)) {
      if (!map.has(productId)) {
        map.set(productId, computeProductStockSummary(productId, this.doc, orders));
      }
    }
    return map;
  }

  /**
   * Ledger history explaining the current stock for a product from source documents.
   */
  public async getProductHistory(
    productId: string,
    ordersOverride?: ReadonlyArray<Order>
  ): Promise<StockHistoryEntry[]> {
    await this.ensureLoaded();
    const config = this.doc.trackedProducts[productId];
    if (!config) return [];

    const orders = ordersOverride ?? (await orderService.getAllOrders());
    const entries: StockHistoryEntry[] = [];

    // 1. Opening stock
    const openingDate = extractDatePart(config.trackedSince) || getTodayString();
    const openingDateObj = new Date(config.trackedSince);
    const openingTime = !Number.isNaN(openingDateObj.getTime())
      ? `${String(openingDateObj.getHours()).padStart(2, '0')}:${String(openingDateObj.getMinutes()).padStart(2, '0')}`
      : undefined;
    entries.push({
      id: `OPEN-${productId}`,
      type: 'opening',
      delta: config.openingStock,
      recordedDate: openingDate,
      recordedTime: openingTime,
      sortTimestamp: config.trackedSince,
      label: 'Tồn bắt đầu theo dõi',
      unit: config.unit,
    });

    // 2. Active purchase receipts
    for (const receipt of this.doc.receipts) {
      if (receipt.status !== 'active') continue;
      const matchedLines = receipt.items.filter((it) => it.productId === productId);
      if (matchedLines.length === 0) continue;
      const sumQty = matchedLines.reduce((s, it) => s + it.quantity, 0);
      const noteParts: string[] = [];
      if (receipt.supplierName) noteParts.push(`NCC: ${receipt.supplierName}`);
      if (matchedLines.length > 1) noteParts.push(`${matchedLines.length} dòng trên phiếu`);
      if (receipt.note) noteParts.push(receipt.note);

      entries.push({
        id: `REC-${receipt.id}-${productId}`,
        type: 'receipt',
        delta: sumQty,
        recordedDate: receipt.receiptDate,
        recordedTime: receipt.receiptTime,
        sortTimestamp: receipt.stockAppliedAt || receipt.createdAt,
        referenceId: receipt.id,
        referenceType: 'receipt',
        label: 'Nhập hàng',
        note: noteParts.join(' • ') || undefined,
        unit: config.unit,
      });
    }

    // 3. Counted active orders
    for (const order of orders) {
      if (!doesOrderCountForProduct(order, config)) continue;
      let orderQty = 0;
      for (const item of order.items || []) {
        if (item.productId === productId) {
          orderQty += Math.max(0, Math.round(Number(item.quantity) || 0));
        }
      }
      if (orderQty <= 0) continue;
      const saleDate = extractDatePart(order.soldAt) || order.orderDate;
      const timeMatch = order.soldAt?.match(/T(\d{2}:\d{2})/);
      entries.push({
        id: `ORD-${order.id}-${productId}`,
        type: 'order',
        delta: -orderQty,
        recordedDate: saleDate,
        recordedTime: timeMatch ? timeMatch[1] : undefined,
        sortTimestamp: order.stockTimestamp || order.createdAt,
        referenceId: order.id,
        referenceType: 'order',
        label: 'Bán hàng',
        note: order.customerName ? `Khách: ${order.customerName}` : undefined,
        unit: config.unit,
      });
    }

    // 4. Stock adjustments
    for (const adj of this.doc.adjustments) {
      if (adj.productId !== productId) continue;
      const adjDate = extractDatePart(adj.createdAt) || getTodayString();
      const adjObj = new Date(adj.createdAt);
      const adjTime = !Number.isNaN(adjObj.getTime())
        ? `${String(adjObj.getHours()).padStart(2, '0')}:${String(adjObj.getMinutes()).padStart(2, '0')}`
        : undefined;
      entries.push({
        id: adj.id,
        type: 'adjustment',
        delta: adj.delta,
        recordedDate: adjDate,
        recordedTime: adjTime,
        sortTimestamp: adj.createdAt,
        label: 'Điều chỉnh tồn',
        note: `${adj.previousStock} → ${adj.actualStock} • ${adj.reason}`,
        unit: config.unit,
      });
    }

    entries.sort((a, b) => b.sortTimestamp.localeCompare(a.sortTimestamp) || b.id.localeCompare(a.id));
    return entries;
  }

  private findMaxExistingOrderTimestampForProduct(
    productId: string,
    orders: ReadonlyArray<Order>
  ): string | undefined {
    let maxTs: string | undefined;
    for (const o of orders) {
      if (!o.stockTimestamp) continue;
      if (o.items.some((it) => it.productId === productId)) {
        if (!maxTs || o.stockTimestamp > maxTs) {
          maxTs = o.stockTimestamp;
        }
      }
    }
    return maxTs;
  }

  /**
   * Enable stock tracking for a product with its current opening count.
   */
  public async enableTracking(
    productId: string,
    openingStockInput: number | string,
    lowStockThresholdInput?: number | string | null
  ): Promise<InventoryTrackingConfig> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      this.assertWritable();

      if (this.doc.trackedProducts[productId]) {
        throw new Error(`Sản phẩm "${productId}" đã được bật theo dõi tồn kho.`);
      }

      const product = await productService.getProductById(productId);
      if (!product) {
        throw new Error(`Không tìm thấy sản phẩm có mã "${productId}".`);
      }

      const openingStock = assertSafeNonNegativeInt(openingStockInput, 'Tồn ban đầu');
      const lowStockThreshold = parseOptionalThreshold(lowStockThresholdInput);
      const orders = await orderService.getAllOrders();
      const maxExistingOrderTs = this.findMaxExistingOrderTimestampForProduct(productId, orders);
      const trackedSince = bumpTimestampAfter(new Date().toISOString(), maxExistingOrderTs);
      const lockedUnit = getProductUnitLabel(product, '');

      const nextDoc = cloneDoc(this.doc);
      const config: InventoryTrackingConfig = {
        productId,
        trackedSince,
        openingStock,
        unit: lockedUnit,
        lowStockThreshold,
        updatedAt: trackedSince,
      };
      nextDoc.trackedProducts[productId] = config;

      await storageService.saveInventory(nextDoc);
      this.doc = nextDoc;
      this.hasFileOnDisk = true;
      return { ...config };
    });
  }

  /**
   * Update optional low-stock threshold for a tracked product.
   */
  public async updateLowStockThreshold(
    productId: string,
    lowStockThresholdInput?: number | string | null
  ): Promise<InventoryTrackingConfig> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      this.assertWritable();

      const existing = this.doc.trackedProducts[productId];
      if (!existing) {
        throw new Error(`Sản phẩm "${productId}" chưa bật theo dõi tồn kho.`);
      }

      const lowStockThreshold = parseOptionalThreshold(lowStockThresholdInput);
      const nextDoc = cloneDoc(this.doc);
      nextDoc.trackedProducts[productId] = {
        ...existing,
        lowStockThreshold,
        updatedAt: new Date().toISOString(),
      };

      await storageService.saveInventory(nextDoc);
      this.doc = nextDoc;
      this.hasFileOnDisk = true;
      return { ...nextDoc.trackedProducts[productId] };
    });
  }

  private buildValidatedReceiptItems(
    receiptId: string,
    rawItems: ReceiptLineInput[],
    productsMap: Map<string, Product>,
    trackedProducts: Record<string, InventoryTrackingConfig>,
    initialTracking?: Record<string, InitialTrackingInput>
  ): PurchaseReceiptItem[] {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new Error('Phiếu nhập phải có ít nhất một sản phẩm.');
    }

    const built: PurchaseReceiptItem[] = rawItems.map((raw, idx) => {
      const productId = (raw.productId || '').trim();
      if (!productId) {
        throw new Error(`Dòng ${idx + 1} chưa chọn sản phẩm.`);
      }

      const product = productsMap.get(productId);
      const existingConfig = trackedProducts[productId];
      if (!product && !existingConfig) {
        throw new Error(`Sản phẩm mã "${productId}" ở dòng ${idx + 1} không tồn tại trong danh mục.`);
      }
      if (!existingConfig && (!initialTracking || !initialTracking[productId])) {
        throw new Error(
          `Sản phẩm "${product?.name || productId}" chưa theo dõi tồn. Vui lòng nhập tồn có sẵn trước lần nhập này hoặc chọn "Bắt đầu từ 0".`
        );
      }

      const quantity = assertSafePositiveInt(raw.quantity, `Số lượng dòng ${idx + 1}`);
      const unitCost = parseOptionalUnitCost(raw.unitCost, idx + 1);
      if (unitCost !== undefined) {
        safeMultiplyVnd(quantity, unitCost);
      }

      const unit = existingConfig
        ? existingConfig.unit
        : (raw.unit?.trim() || (product ? getProductUnitLabel(product, '') : ''));
      const productName = (raw.productName?.trim() || product?.name || productId).trim();

      return {
        id: raw.id?.trim() || this.generateLineId(receiptId, idx),
        productId,
        productName,
        unit,
        quantity,
        unitCost,
      };
    });

    // Validate aggregate totals fit safely in integer range
    computeReceiptTotals(built);
    return built;
  }

  /**
   * Create a purchase receipt (atomically enabling tracking for any untracked products included).
   */
  public async createReceipt(input: CreateReceiptInput): Promise<PurchaseReceipt> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      this.assertWritable();

      const receiptDate = (input.receiptDate || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(receiptDate)) {
        throw new Error('Vui lòng chọn ngày nhập hợp lệ.');
      }

      const receiptTime = input.receiptTime?.trim() || undefined;
      if (receiptTime && !/^\d{2}:\d{2}$/.test(receiptTime)) {
        throw new Error('Giờ nhập không hợp lệ (định dạng HH:mm).');
      }

      const [products, orders] = await Promise.all([
        productService.getAllProducts(),
        orderService.getAllOrders(),
      ]);
      const productsMap = new Map(products.map((p) => [p.id, p]));

      const candidateId = input.id?.trim() || this.generateNextReceiptId();
      if (this.doc.receipts.some((r) => r.id === candidateId)) {
        throw new Error(`Phiếu nhập mã "${candidateId}" đã được ghi trước đó.`);
      }

      const nextDoc = cloneDoc(this.doc);
      const nowIso = new Date().toISOString();

      // Validate items first against existing + initialTracking
      const items = this.buildValidatedReceiptItems(
        candidateId,
        input.items,
        productsMap,
        nextDoc.trackedProducts,
        input.initialTracking
      );

      // Enable tracking for any untracked products in this receipt within the same atomic save
      const distinctProductIds = Array.from(new Set(items.map((it) => it.productId)));
      for (const productId of distinctProductIds) {
        if (!nextDoc.trackedProducts[productId]) {
          const initCfg = input.initialTracking?.[productId];
          if (!initCfg) {
            throw new Error(`Thiếu tồn ban đầu cho sản phẩm mã "${productId}".`);
          }
          const openingStock = assertSafeNonNegativeInt(
            initCfg.openingStock,
            `Tồn có sẵn trước lần nhập của "${productsMap.get(productId)?.name || productId}"`
          );
          const lowStockThreshold = parseOptionalThreshold(initCfg.lowStockThreshold);
          const maxOrderTs = this.findMaxExistingOrderTimestampForProduct(productId, orders);
          const trackedSince = bumpTimestampAfter(nowIso, maxOrderTs);
          const product = productsMap.get(productId);
          nextDoc.trackedProducts[productId] = {
            productId,
            trackedSince,
            openingStock,
            unit: product ? getProductUnitLabel(product, '') : '',
            lowStockThreshold,
            updatedAt: trackedSince,
          };
          // Ensure item unit snapshots match locked tracking unit
          for (const line of items) {
            if (line.productId === productId) {
              line.unit = nextDoc.trackedProducts[productId].unit;
            }
          }
        }
      }

      const receipt: PurchaseReceipt = {
        id: candidateId,
        receiptDate,
        receiptTime,
        supplierName: input.supplierName?.trim() || undefined,
        note: input.note?.trim() || undefined,
        status: 'active',
        items,
        createdAt: nowIso,
        updatedAt: nowIso,
        stockAppliedAt: nowIso,
      };

      nextDoc.receipts.unshift(receipt);
      await storageService.saveInventory(nextDoc);
      this.doc = nextDoc;
      this.hasFileOnDisk = true;
      return JSON.parse(JSON.stringify(receipt)) as PurchaseReceipt;
    });
  }

  private computeReceiptDeltaPreview(
    oldReceipt: PurchaseReceipt,
    newItems: PurchaseReceiptItem[],
    orders: ReadonlyArray<Order>,
    productsMap: Map<string, Product>,
    extraTrackedProducts?: Record<string, InventoryTrackingConfig>
  ): StockImpactPreviewItem[] {
    const oldQtyByProd = new Map<string, number>();
    const newQtyByProd = new Map<string, number>();
    const nameFallback = new Map<string, string>();
    const unitFallback = new Map<string, string>();

    for (const it of oldReceipt.items) {
      oldQtyByProd.set(it.productId, (oldQtyByProd.get(it.productId) || 0) + it.quantity);
      nameFallback.set(it.productId, it.productName);
      unitFallback.set(it.productId, it.unit);
    }
    for (const it of newItems) {
      newQtyByProd.set(it.productId, (newQtyByProd.get(it.productId) || 0) + it.quantity);
      nameFallback.set(it.productId, it.productName);
      unitFallback.set(it.productId, it.unit);
    }

    const allProductIds = Array.from(new Set([...oldQtyByProd.keys(), ...newQtyByProd.keys()]));
    const impacts: StockImpactPreviewItem[] = [];

    for (const productId of allProductIds) {
      const oldQty = oldQtyByProd.get(productId) || 0;
      const newQty = newQtyByProd.get(productId) || 0;
      const delta = newQty - oldQty;
      if (delta === 0) continue;

      const product = productsMap.get(productId);
      const trackedCfg = this.doc.trackedProducts[productId] || extraTrackedProducts?.[productId];
      const currentSummary = this.doc.trackedProducts[productId]
        ? computeProductStockSummary(productId, this.doc, orders, product)
        : null;
      const currentStock = currentSummary?.currentStock ?? trackedCfg?.openingStock ?? 0;
      const resultingStock = currentStock + delta;

      impacts.push({
        productId,
        productName: product?.name || nameFallback.get(productId) || productId,
        unit: trackedCfg?.unit ?? unitFallback.get(productId) ?? '',
        currentStock,
        delta,
        resultingStock,
        isNegative: resultingStock < 0,
        latestAdjustmentAfter: this.getLatestAdjustmentAfter(productId, oldReceipt.createdAt),
      });
    }

    return impacts;
  }

  public async previewReceiptUpdate(
    receiptId: string,
    input: UpdateReceiptInput
  ): Promise<{ impacts: StockImpactPreviewItem[]; canApply: boolean; hasQuantityChange: boolean }> {
    await this.ensureLoaded();
    const existing = this.doc.receipts.find((r) => r.id === receiptId);
    if (!existing) {
      throw new Error(`Không tìm thấy phiếu nhập mã "${receiptId}".`);
    }
    if (existing.status !== 'active') {
      throw new Error(`Phiếu nhập "${receiptId}" đã bị hủy và không thể chỉnh sửa.`);
    }

    const [products, orders] = await Promise.all([
      productService.getAllProducts(),
      orderService.getAllOrders(),
    ]);
    const productsMap = new Map(products.map((p) => [p.id, p]));

    const tempTracked: Record<string, InventoryTrackingConfig> = { ...this.doc.trackedProducts };
    if (input.initialTracking) {
      for (const [pid, initCfg] of Object.entries(input.initialTracking)) {
        if (!tempTracked[pid]) {
          const p = productsMap.get(pid);
          tempTracked[pid] = {
            productId: pid,
            trackedSince: new Date().toISOString(),
            openingStock: assertSafeNonNegativeInt(initCfg.openingStock, 'Tồn ban đầu'),
            unit: p ? getProductUnitLabel(p, '') : '',
            updatedAt: new Date().toISOString(),
          };
        }
      }
    }

    const validatedItems = this.buildValidatedReceiptItems(
      receiptId,
      input.items,
      productsMap,
      this.doc.trackedProducts,
      input.initialTracking
    );

    const impacts = this.computeReceiptDeltaPreview(existing, validatedItems, orders, productsMap, tempTracked);
    const canApply = !impacts.some((i) => i.isNegative);
    return {
      impacts,
      canApply,
      hasQuantityChange: impacts.length > 0,
    };
  }

  public async updateReceipt(receiptId: string, input: UpdateReceiptInput): Promise<PurchaseReceipt> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      this.assertWritable();

      const idx = this.doc.receipts.findIndex((r) => r.id === receiptId);
      if (idx === -1) {
        throw new Error(`Không tìm thấy phiếu nhập mã "${receiptId}".`);
      }
      const existing = this.doc.receipts[idx];
      if (existing.status !== 'active') {
        throw new Error(`Phiếu nhập "${receiptId}" đã bị hủy và không thể chỉnh sửa.`);
      }

      const receiptDate = (input.receiptDate || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(receiptDate)) {
        throw new Error('Vui lòng chọn ngày nhập hợp lệ.');
      }
      const receiptTime = input.receiptTime?.trim() || undefined;
      if (receiptTime && !/^\d{2}:\d{2}$/.test(receiptTime)) {
        throw new Error('Giờ nhập không hợp lệ (định dạng HH:mm).');
      }

      const [products, orders] = await Promise.all([
        productService.getAllProducts(),
        orderService.getAllOrders(),
      ]);
      const productsMap = new Map(products.map((p) => [p.id, p]));

      const nextDoc = cloneDoc(this.doc);
      const nowIso = new Date().toISOString();

      const newItems = this.buildValidatedReceiptItems(
        receiptId,
        input.items,
        productsMap,
        nextDoc.trackedProducts,
        input.initialTracking
      );

      // Prepare newly tracked products if any untracked product was added during edit
      const extraTracked: Record<string, InventoryTrackingConfig> = {};
      for (const productId of new Set(newItems.map((it) => it.productId))) {
        if (!nextDoc.trackedProducts[productId]) {
          const initCfg = input.initialTracking?.[productId];
          if (!initCfg) {
            throw new Error(`Thiếu tồn ban đầu cho sản phẩm mã "${productId}".`);
          }
          const openingStock = assertSafeNonNegativeInt(initCfg.openingStock, 'Tồn có sẵn trước lần nhập');
          const lowStockThreshold = parseOptionalThreshold(initCfg.lowStockThreshold);
          const maxOrderTs = this.findMaxExistingOrderTimestampForProduct(productId, orders);
          const trackedSince = bumpTimestampAfter(nowIso, maxOrderTs);
          const p = productsMap.get(productId);
          const cfg: InventoryTrackingConfig = {
            productId,
            trackedSince,
            openingStock,
            unit: p ? getProductUnitLabel(p, '') : '',
            lowStockThreshold,
            updatedAt: trackedSince,
          };
          nextDoc.trackedProducts[productId] = cfg;
          extraTracked[productId] = cfg;
          for (const line of newItems) {
            if (line.productId === productId) line.unit = cfg.unit;
          }
        }
      }

      // Check stock impact for ALL affected products before writing
      const impacts = this.computeReceiptDeltaPreview(existing, newItems, orders, productsMap, extraTracked);
      if (impacts.some((i) => i.isNegative)) {
        throw new NegativeStockError(impacts);
      }

      const updatedReceipt: PurchaseReceipt = {
        ...existing,
        id: existing.id, // Immutable
        createdAt: existing.createdAt, // Immutable
        receiptDate,
        receiptTime,
        supplierName: input.supplierName?.trim() || undefined,
        note: input.note?.trim() || undefined,
        items: newItems,
        updatedAt: nowIso,
      };

      nextDoc.receipts[idx] = updatedReceipt;
      await storageService.saveInventory(nextDoc);
      this.doc = nextDoc;
      this.hasFileOnDisk = true;
      return JSON.parse(JSON.stringify(updatedReceipt)) as PurchaseReceipt;
    });
  }

  public async previewReceiptCancel(
    receiptId: string
  ): Promise<{ impacts: StockImpactPreviewItem[]; canCancel: boolean }> {
    await this.ensureLoaded();
    const existing = this.doc.receipts.find((r) => r.id === receiptId);
    if (!existing) {
      throw new Error(`Không tìm thấy phiếu nhập mã "${receiptId}".`);
    }
    if (existing.status !== 'active') {
      throw new Error(`Phiếu nhập "${receiptId}" đã bị hủy trước đó.`);
    }

    const [products, orders] = await Promise.all([
      productService.getAllProducts(),
      orderService.getAllOrders(),
    ]);
    const productsMap = new Map(products.map((p) => [p.id, p]));
    const impacts = this.computeReceiptDeltaPreview(existing, [], orders, productsMap);
    return {
      impacts,
      canCancel: !impacts.some((i) => i.isNegative),
    };
  }

  public async cancelReceipt(receiptId: string): Promise<PurchaseReceipt> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      this.assertWritable();

      const idx = this.doc.receipts.findIndex((r) => r.id === receiptId);
      if (idx === -1) {
        throw new Error(`Không tìm thấy phiếu nhập mã "${receiptId}".`);
      }
      const existing = this.doc.receipts[idx];
      if (existing.status !== 'active') {
        throw new Error(`Phiếu nhập "${receiptId}" đã bị hủy trước đó.`);
      }

      const [products, orders] = await Promise.all([
        productService.getAllProducts(),
        orderService.getAllOrders(),
      ]);
      const productsMap = new Map(products.map((p) => [p.id, p]));
      const impacts = this.computeReceiptDeltaPreview(existing, [], orders, productsMap);
      if (impacts.some((i) => i.isNegative)) {
        throw new NegativeStockError(impacts);
      }

      const nowIso = new Date().toISOString();
      const nextDoc = cloneDoc(this.doc);
      nextDoc.receipts[idx] = {
        ...existing,
        status: 'cancelled',
        cancelledAt: nowIso,
        updatedAt: nowIso,
      };

      await storageService.saveInventory(nextDoc);
      this.doc = nextDoc;
      this.hasFileOnDisk = true;
      return JSON.parse(JSON.stringify(nextDoc.receipts[idx])) as PurchaseReceipt;
    });
  }

  /**
   * Adjust stock to a counted physical quantity (>= 0), re-reading current stock before saving.
   */
  public async adjustStock(
    input: AdjustStockInput
  ): Promise<{ unchanged: boolean; message: string; adjustment?: StockAdjustment; currentStock: number }> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      this.assertWritable();

      const config = this.doc.trackedProducts[input.productId];
      if (!config) {
        throw new Error(`Sản phẩm mã "${input.productId}" chưa bật theo dõi tồn kho.`);
      }

      const actualStock = assertSafeNonNegativeInt(input.actualStock, 'Tồn thực tế kiểm đếm');
      const [orders, product] = await Promise.all([
        orderService.getAllOrders(),
        productService.getProductById(input.productId),
      ]);

      const summary = computeProductStockSummary(input.productId, this.doc, orders, product);
      const currentStock = summary.currentStock ?? 0;

      if (input.expectedCurrentStock !== undefined && currentStock !== input.expectedCurrentStock) {
        throw new Error(
          `Tồn hiện tại của "${product?.name || input.productId}" đã thay đổi kể từ lúc mở biểu mẫu (từ ${input.expectedCurrentStock} thành ${currentStock}${config.unit ? ` ${config.unit}` : ''}). Vui lòng kiểm tra lại số đếm trước khi lưu.`
        );
      }

      if (actualStock === currentStock) {
        return {
          unchanged: true,
          message: 'Tồn đã khớp',
          currentStock,
        };
      }

      const cleanReason = (input.reason || '').trim();
      if (!cleanReason) {
        throw new Error('Vui lòng nhập hoặc chọn lý do điều chỉnh tồn.');
      }

      const nowIso = new Date().toISOString();
      const nextDoc = cloneDoc(this.doc);
      const adjustment: StockAdjustment = {
        id: this.generateNextAdjustmentId(nextDoc.adjustments),
        productId: input.productId,
        productName: product?.name || input.productId,
        unit: config.unit,
        previousStock: currentStock,
        actualStock,
        delta: actualStock - currentStock,
        reason: cleanReason,
        createdAt: nowIso,
      };

      nextDoc.adjustments.unshift(adjustment);
      await storageService.saveInventory(nextDoc);
      this.doc = nextDoc;
      this.hasFileOnDisk = true;

      return {
        unchanged: false,
        message: `Đã điều chỉnh tồn (${adjustment.delta > 0 ? `+${adjustment.delta}` : adjustment.delta}${config.unit ? ` ${config.unit}` : ''}).`,
        adjustment: { ...adjustment },
        currentStock: actualStock,
      };
    });
  }

  /**
   * Synchronous stock validation invoked inside orderService's serialized stock transaction.
   * Ensures creating, editing, or un-cancelling an order never drives any tracked product below 0.
   */
  public validateOrderStockChange(
    prevOrder: Order | undefined,
    nextOrder: Order,
    allCurrentOrders: ReadonlyArray<Order>,
    products: ReadonlyArray<Product>
  ): void {
    this.assertWritable();

    const prevDeducted = prevOrder
      ? getOrderDeductedQuantities(prevOrder, this.doc.trackedProducts)
      : new Map<string, number>();
    const nextDeducted = getOrderDeductedQuantities(nextOrder, this.doc.trackedProducts);

    if (nextDeducted.size === 0) return;

    const productsMap = new Map(products.map((p) => [p.id, p]));
    const shortages: StockShortageDetail[] = [];

    for (const [productId, nextQty] of nextDeducted.entries()) {
      const prevQty = prevDeducted.get(productId) || 0;
      const additionalNeeded = nextQty - prevQty;
      if (additionalNeeded <= 0) continue;

      const product = productsMap.get(productId);
      const summary = computeProductStockSummary(productId, this.doc, allCurrentOrders, product);
      const currentStock = summary.currentStock ?? 0;
      const availableForOrder = currentStock + prevQty;

      if (currentStock - additionalNeeded < 0) {
        const lineName =
          product?.name ||
          nextOrder.items.find((it) => it.productId === productId)?.productName ||
          productId;
        shortages.push({
          productId,
          productName: lineName,
          unit: summary.unit,
          available: Math.max(0, availableForOrder),
          requested: nextQty,
        });
      }
    }

    if (shortages.length > 0) {
      throw new InsufficientStockError(shortages);
    }
  }

  /**
   * Check whether a product ID is referenced anywhere in inventory tracking, receipts, adjustments, or orders.
   */
  public hasProductReferences(productId: string, orders: ReadonlyArray<Order>): boolean {
    if (this.doc.trackedProducts[productId]) return true;
    if (this.doc.receipts.some((r) => r.items.some((it) => it.productId === productId))) return true;
    if (this.doc.adjustments.some((a) => a.productId === productId)) return true;
    if (orders.some((o) => (o.items || []).some((it) => it.productId === productId))) return true;
    return false;
  }

  /**
   * Collect all product IDs currently in use across catalog, orders, receipts, adjustments, and tracking config
   * to prevent ID reuse.
   */
  public getAllReferencedProductIds(orders: ReadonlyArray<Order>): Set<string> {
    const ids = new Set<string>();
    for (const pid of Object.keys(this.doc.trackedProducts)) ids.add(pid);
    for (const r of this.doc.receipts) {
      for (const it of r.items) ids.add(it.productId);
    }
    for (const a of this.doc.adjustments) ids.add(a.productId);
    for (const o of orders) {
      for (const it of o.items || []) {
        if (it.productId) ids.add(it.productId);
      }
    }
    return ids;
  }
}

export const inventoryService = new InventoryService();
