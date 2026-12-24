export type DiscountType = 'none' | 'percent' | 'fixed' | 'final' | 'amount' | 'override' | 'target_total';

export type OrderStatus = 'pending' | 'preparing' | 'completed' | 'cancelled';
export type OrderStockMode = 'standard' | 'excluded_opening';

export interface OrderItem {
  productId?: string;
  productName: string;
  productCategory?: string; // Nhóm hàng snapshot tại thời điểm bán
  unit?: string; // Đơn vị snapshot tại thời điểm bán (cái, hộp, bó, thỏi...)
  unitPrice: number; // Đơn giá snapshot tại thời điểm bán
  quantity: number;
  lineTotal: number; // quantity * unitPrice
  costPrice?: number; // Giá vốn snapshot tại thời điểm bán (tùy chọn)
  originalPrice?: number;
  customPrice?: number;
  [key: string]: unknown;
}

export interface CustomerSnapshot {
  id?: string;
  name?: string;
  phone?: string;
  address?: string;
}

export interface Order {
  id: string; // e.g. "ORD-0001"
  orderDate: string; // YYYY-MM-DD (ngày bán, đồng bộ từ soldAt để lọc ngày & tương thích ngược)
  soldAt?: string; // YYYY-MM-DDTHH:mm hoặc ISO (thời điểm bán chỉnh được, độc lập với createdAt)
  deliveryDate?: string; // YYYY-MM-DD (ngày hẹn giao - thông tin bổ sung / dữ liệu cũ)
  createdAt: string; // ISO 8601 (thời điểm tạo bản ghi, giữ cố định)
  updatedAt: string; // ISO 8601

  // Customer information
  customer?: CustomerSnapshot;
  customerId?: string;
  customerName: string; // "Chưa ghi tên khách" nếu không nhập
  phone?: string;
  address?: string;
  note?: string; // Ghi chú tự do

  // Items
  items: OrderItem[];

  // Financials
  subtotal: number; // Tổng tiền các sản phẩm trước giảm giá
  discountType: DiscountType; // none | percent | fixed | final
  discountValue: number; // Giá trị nhập vào (% hoặc tiền giảm hoặc giá chốt)
  discountAmount: number; // Số tiền được giảm thực tế (VNĐ)
  finalTotal: number; // Thành tiền cuối cùng sau giảm giá
  discountNote?: string;

  // Inventory accounting metadata (set by service on creation, preserved across edits)
  stockTimestamp?: string; // ISO 8601 mốc tính kho khi tạo đơn; đơn cũ trước v1.1 thiếu mốc này
  stockMode?: OrderStockMode; // 'excluded_opening' = Ghi bổ sung đơn cũ đã tính vào tồn

  // Legacy fields for backward compatibility
  total: number; // Alias of finalTotal
  deposit?: number;
  remaining?: number;
  status?: OrderStatus | string; // Legacy status if present ('pending' | 'completed' | 'cancelled')
  productName?: string; // Legacy summary
  quantity?: number; // Legacy total qty
  unitPrice?: number;
  [key: string]: unknown;
}

export interface OrdersDocument {
  schemaVersion: number;
  appName?: string;
  updatedAt: string;
  orders: Order[];
}

export const CURRENT_SCHEMA_VERSION = 2;

export const UNNAMED_CUSTOMER_LABEL = 'Chưa ghi tên khách';

const LEGACY_UNNAMED_SET = new Set([
  '',
  'khách không xác định',
  'chưa ghi tên khách',
  'khách vãng lai',
]);

export function isUnnamedCustomer(name?: string | null): boolean {
  if (!name) return true;
  return LEGACY_UNNAMED_SET.has(String(name).trim().toLowerCase());
}

export function getDisplayCustomerName(name?: string | null): string {
  if (isUnnamedCustomer(name)) return UNNAMED_CUSTOMER_LABEL;
  return String(name).trim();
}

export function normalizeDiscountType(raw?: string | null): 'none' | 'percent' | 'fixed' | 'final' {
  if (raw === 'percent') return 'percent';
  if (raw === 'fixed' || raw === 'amount') return 'fixed';
  if (raw === 'final' || raw === 'override' || raw === 'target_total') return 'final';
  return 'none';
}

export interface OrderPaymentSummary {
  total: number; // Giá trị đơn sau giảm (finalTotal)
  recordedDeposit: number; // Tiền cọc thực sự được ghi nhận trên đơn
  hasRecordedDeposit: boolean; // Có ghi nhận tiền cọc hợp lệ trong dữ liệu hay không
  collected: number; // Bằng recordedDeposit — không suy diễn thu đủ khi thiếu dữ liệu
  remaining: number | null; // Chỉ tính khi có ghi nhận cọc; null nếu chưa ghi nhận thông tin thanh toán
  hasLegacyPaymentTracking: boolean;
}

/**
 * Single source of truth for order value and recorded deposit across Details Modal, CSV export, and Analytics.
 * Never fabricates "paid in full" when deposit/payment confirmation is absent.
 */
export function getOrderPaymentSummary(
  order: Pick<Order, 'finalTotal' | 'total' | 'deposit' | 'status'>
): OrderPaymentSummary {
  const total = Math.max(0, Math.round(Number(order.finalTotal ?? order.total) || 0));
  const status = order.status ? String(order.status) : undefined;
  const hasExplicitDeposit =
    order.deposit !== undefined && order.deposit !== null && !isNaN(Number(order.deposit));
  const rawDeposit = hasExplicitDeposit ? Math.max(0, Math.round(Number(order.deposit))) : 0;

  if (status === 'cancelled') {
    return {
      total,
      recordedDeposit: 0,
      hasRecordedDeposit: false,
      collected: 0,
      remaining: 0,
      hasLegacyPaymentTracking: true,
    };
  }

  // Deposit explicitly present in the order record (including explicit 0 on tracked orders)
  if (hasExplicitDeposit) {
    const recordedDeposit = rawDeposit;
    const remaining = Math.max(0, total - recordedDeposit);
    return {
      total,
      recordedDeposit,
      hasRecordedDeposit: rawDeposit > 0,
      collected: recordedDeposit,
      remaining,
      hasLegacyPaymentTracking: true,
    };
  }

  return {
    total,
    recordedDeposit: 0,
    hasRecordedDeposit: false,
    collected: 0,
    remaining: null,
    hasLegacyPaymentTracking: Boolean(status || hasExplicitDeposit),
  };
}

/**
 * Allocate order-level discount proportionally across line items using Largest Remainder Method
 * with deterministic index tie-breaking so sum(lineNetRevenues) === order.finalTotal exactly.
 */
export function allocateOrderItemNetRevenues(
  order: Pick<Order, 'items' | 'subtotal' | 'discountAmount' | 'finalTotal'>
): number[] {
  const items = order.items || [];
  if (items.length === 0) return [];

  const targetTotal = Math.max(0, Math.round(Number(order.finalTotal) || 0));
  if (targetTotal === 0) {
    return items.map(() => 0);
  }

  const lineTotals = items.map((it) => {
    const qty = Math.max(1, Number(it.quantity) || 1);
    const price = Math.max(0, Number(it.unitPrice ?? it.customPrice ?? it.originalPrice) || 0);
    return Math.max(0, Math.round(Number(it.lineTotal ?? qty * price) || 0));
  });

  const sumLines = lineTotals.reduce((s, v) => s + v, 0);
  if (sumLines <= 0) {
    return items.map(() => 0);
  }

  // If no order-level discount and line totals already match targetTotal, return directly
  if (sumLines === targetTotal) {
    return lineTotals;
  }

  // Largest Remainder allocation: exact_i = (lineTotal_i * targetTotal) / sumLines
  const exacts = lineTotals.map((lt) => (lt * targetTotal) / sumLines);
  const floors = exacts.map((v) => Math.floor(v));
  const floorSum = floors.reduce((s, v) => s + v, 0);
  let remainder = targetTotal - floorSum;

  const ranked = exacts
    .map((val, idx) => ({ idx, frac: val - floors[idx] }))
    .sort((a, b) => {
      const diff = b.frac - a.frac;
      if (Math.abs(diff) > 1e-12) return diff;
      return a.idx - b.idx; // Stable deterministic tie-break by line index
    });

  const allocated = [...floors];
  for (let i = 0; i < ranked.length && remainder > 0; i++) {
    allocated[ranked[i].idx] += 1;
    remainder -= 1;
  }

  return allocated;
}

export const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: 'Chờ giao',
  preparing: 'Đang làm',
  completed: 'Hoàn tất',
  cancelled: 'Đã hủy',
};

export const ORDER_STATUS_BADGE_CLASSES: Record<string, string> = {
  pending: 'badge-pending',
  preparing: 'badge-preparing',
  completed: 'badge-completed',
  cancelled: 'badge-cancelled',
};

export const DISCOUNT_TYPE_LABELS: Record<DiscountType, string> = {
  none: 'Không giảm giá',
  percent: 'Giảm theo phần trăm (%)',
  fixed: 'Giảm một số tiền (VNĐ)',
  amount: 'Giảm một số tiền (VNĐ)',
  final: 'Giảm còn giá cuối (VNĐ)',
  override: 'Giảm còn giá cuối (VNĐ)',
  target_total: 'Giảm còn giá cuối (VNĐ)',
};

/**
 * Calculate discount amount and final total accurately according to the 3 modes
 */
export function calculateOrderDiscountAndTotal(
  subtotal: number,
  discountType: DiscountType,
  discountValue: number
): { discountAmount: number; finalTotal: number } {
  const cleanSubtotal = Math.max(0, Math.round(Number(subtotal) || 0));
  const cleanVal = Math.max(0, Number(discountValue) || 0);

  if (discountType === 'percent') {
    const pct = Math.max(0, Math.min(100, cleanVal));
    const discountAmount = Math.min(cleanSubtotal, Math.round((cleanSubtotal * pct) / 100));
    const finalTotal = Math.max(0, cleanSubtotal - discountAmount);
    return { discountAmount, finalTotal };
  }

  if (discountType === 'fixed' || discountType === 'amount') {
    const discountAmount = Math.max(0, Math.min(cleanSubtotal, Math.round(cleanVal)));
    const finalTotal = Math.max(0, cleanSubtotal - discountAmount);
    return { discountAmount, finalTotal };
  }

  if (discountType === 'final' || discountType === 'override' || discountType === 'target_total') {
    const target = Math.max(0, Math.min(cleanSubtotal, Math.round(cleanVal)));
    const discountAmount = Math.max(0, cleanSubtotal - target);
    return { discountAmount, finalTotal: target };
  }

  // 'none'
  return { discountAmount: 0, finalTotal: cleanSubtotal };
}

/**
 * Normalizes any order object (legacy v0.1.0 or v0.2.0) into a clean, resilient Order.
 */
export function normalizeOrder(raw: Record<string, unknown>, index = 0): Order {
  const id = String(raw.id || `ORD-${String(index + 1).padStart(4, '0')}`);

  // Customer resolution
  let customerId = raw.customerId ? String(raw.customerId) : undefined;
  let customerName = '';
  let phone = '';
  let address = '';

  if (raw.customer && typeof raw.customer === 'object') {
    const c = raw.customer as Record<string, unknown>;
    customerName = String(c.name || '').trim();
    phone = String(c.phone || '').trim();
    address = String(c.address || '').trim();
    if (c.id) customerId = String(c.id);
  }
  if (!customerName && raw.customerName) {
    customerName = String(raw.customerName).trim();
  }
  if (!phone && raw.phone) {
    phone = String(raw.phone).trim();
  }
  if (isUnnamedCustomer(customerName)) {
    customerName = UNNAMED_CUSTOMER_LABEL;
  }

  // Items resolution
  let items: OrderItem[] = [];
  if (Array.isArray(raw.items) && raw.items.length > 0) {
    items = raw.items.map((it: Record<string, unknown>) => {
      const pName = String(it.productName || 'Sản phẩm').trim();
      const uPrice = Math.max(0, Number(it.unitPrice ?? it.customPrice ?? it.originalPrice) || 0);
      const qty = Math.max(1, Number(it.quantity) || 1);
      const lineTotal = Math.max(0, Number(it.lineTotal ?? qty * uPrice) || 0);
      const costPrice = it.costPrice !== undefined ? Math.max(0, Number(it.costPrice)) : undefined;
      const productCategory =
        typeof it.productCategory === 'string' && it.productCategory.trim()
          ? it.productCategory.trim()
          : undefined;
      const unit = typeof it.unit === 'string' && it.unit.trim() ? it.unit.trim() : undefined;

      return {
        ...it,
        productId: it.productId ? String(it.productId) : undefined,
        productName: pName,
        productCategory,
        unit,
        unitPrice: uPrice,
        quantity: qty,
        lineTotal,
        costPrice,
        originalPrice: it.originalPrice !== undefined ? Number(it.originalPrice) : uPrice,
        customPrice: it.customPrice !== undefined ? Number(it.customPrice) : undefined,
      };
    });
  } else if (raw.productName) {
    // Legacy single-item order
    const pName = String(raw.productName).trim();
    const qty = Math.max(1, Number(raw.quantity) || 1);
    const uPrice = Math.max(0, Number(raw.unitPrice) || 0);
    const lineTotal = Math.max(0, Number(raw.total ?? qty * uPrice) || 0);

    items = [
      {
        productName: pName,
        unitPrice: uPrice,
        quantity: qty,
        lineTotal,
        originalPrice: uPrice,
      },
    ];
  }

  // Calculate Subtotal from items
  const subtotal = items.reduce((sum, it) => sum + it.lineTotal, 0);

  // Discount resolution
  const discountType: DiscountType = normalizeDiscountType(raw.discountType as string | undefined);

  let discountValue = Math.max(0, Number(raw.discountValue) || 0);
  let discountAmount = Math.max(0, Number(raw.discountAmount) || 0);
  let finalTotal = Math.max(0, Number(raw.finalTotal ?? raw.total) || subtotal);

  if (discountType !== 'none') {
    const calc = calculateOrderDiscountAndTotal(subtotal, discountType, discountValue);
    discountAmount = calc.discountAmount;
    finalTotal = calc.finalTotal;
  } else {
    discountAmount = 0;
    finalTotal = subtotal;
  }

  // Dates (keep soldAt optional for legacy records so we never fabricate a sale time)
  const now = new Date().toISOString();
  const soldAt = typeof raw.soldAt === 'string' && raw.soldAt.trim() ? raw.soldAt.trim() : undefined;
  const soldDateMatch = soldAt ? soldAt.match(/^(\d{4}-\d{2}-\d{2})/) : null;
  const orderDate = String(raw.orderDate || (soldDateMatch ? soldDateMatch[1] : now.split('T')[0]));
  const deliveryDate = typeof raw.deliveryDate === 'string' && raw.deliveryDate.trim() ? raw.deliveryDate.trim() : undefined;
  const createdAt = String(raw.createdAt || now);
  const updatedAt = String(raw.updatedAt || now);
  const note = raw.note ? String(raw.note).trim() : undefined;
  const deposit = raw.deposit !== undefined && raw.deposit !== null && raw.deposit !== '' ? Math.max(0, Number(raw.deposit) || 0) : undefined;
  const status = typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : undefined;
  const stockTimestamp =
    typeof raw.stockTimestamp === 'string' && raw.stockTimestamp.trim() ? raw.stockTimestamp.trim() : undefined;
  const stockMode: OrderStockMode | undefined =
    raw.stockMode === 'excluded_opening'
      ? 'excluded_opening'
      : raw.stockMode === 'standard'
        ? 'standard'
        : undefined;
  const payment = getOrderPaymentSummary({ finalTotal, total: finalTotal, deposit, status });

  // Legacy summary helpers
  const totalQty = items.reduce((s, it) => s + it.quantity, 0);
  const primaryName =
    items.length === 1
      ? items[0].productName
      : items.map((it) => `${it.quantity}x ${it.productName}`).join(', ');

  return {
    ...raw,
    id,
    orderDate,
    soldAt,
    deliveryDate,
    createdAt,
    updatedAt,
    customer: {
      id: customerId,
      name: customerName,
      phone: phone || undefined,
      address: address || undefined,
    },
    customerId,
    customerName,
    phone: phone || undefined,
    address: address || undefined,
    note,
    items,
    subtotal,
    discountType,
    discountValue,
    discountAmount,
    finalTotal,
    total: finalTotal,
    productName: primaryName,
    quantity: totalQty,
    unitPrice: items[0]?.unitPrice || 0,
    deposit,
    remaining: payment.remaining ?? undefined,
    status,
    stockTimestamp,
    stockMode,
  };
}
