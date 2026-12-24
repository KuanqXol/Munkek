import {
  type Order,
  type OrderItem,
  type DiscountType,
  type CustomerSnapshot,
  type OrderStockMode,
  UNNAMED_CUSTOMER_LABEL,
  calculateOrderDiscountAndTotal,
  getDisplayCustomerName,
  isUnnamedCustomer,
  normalizeDiscountType,
  normalizeOrder,
} from '../models/Order.ts';
import { storageService } from './storageService.ts';
import { customerService } from './customerService.ts';
import { productService } from './productService.ts';
import { inventoryService } from './inventoryService.ts';
import { runStockTransaction } from './stockLock.ts';
import {
  extractDatePart,
  getCurrentLocalDateTimeString,
  getTodayString,
  removeVietnameseTones,
} from '../utils/formatters.ts';

export interface CreateOrderInput {
  items: OrderItem[];
  discountType: DiscountType;
  discountValue: number;
  customer?: CustomerSnapshot;
  customerName?: string;
  phone?: string;
  address?: string;
  orderDate?: string; // YYYY-MM-DD
  soldAt?: string; // YYYY-MM-DDTHH:mm or ISO
  deliveryDate?: string; // YYYY-MM-DD
  note?: string;
  deposit?: number;
  status?: string;
  discountNote?: string;
  stockMode?: OrderStockMode;
}

export type UpdateOrderInput = Partial<CreateOrderInput> & {
  items?: OrderItem[];
};

export interface FilterOptions {
  searchQuery?: string;
  startDate?: string;
  endDate?: string;
  minAmount?: number;
  maxAmount?: number;
  sortBy?: 'newest' | 'oldest' | 'total-desc' | 'total-asc';
}

class OrderService {
  private orders: Order[] = [];
  private isInitialized = false;

  public async init(): Promise<Order[]> {
    this.orders = await storageService.loadOrders();
    this.isInitialized = true;
    return this.orders;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.isInitialized) {
      await this.init();
    }
  }

  public async getAllOrders(): Promise<Order[]> {
    await this.ensureLoaded();
    return [...this.orders];
  }

  public async getOrderById(id: string): Promise<Order | undefined> {
    await this.ensureLoaded();
    return this.orders.find((o) => o.id === id);
  }

  public generateNextId(): string {
    let max = 0;
    const regex = /^ORD-(\d+)$/i;

    for (const o of this.orders) {
      const match = o.id.match(regex);
      if (match && match[1]) {
        const num = parseInt(match[1], 10);
        if (num > max) max = num;
      }
    }
    return `ORD-${String(max + 1).padStart(4, '0')}`;
  }

  /**
   * Fast order recording: minimal actions, instant calculation, serialized stock validation,
   * and safe commit (in-memory array is updated ONLY after storage write succeeds).
   */
  public async addOrder(input: CreateOrderInput): Promise<Order> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      await inventoryService.init();
      inventoryService.assertWritable();

      if (!input.items || input.items.length === 0) {
        throw new Error('Đơn hàng phải có ít nhất một sản phẩm.');
      }

      const items: OrderItem[] = input.items.map((it) => {
        const qty = Math.max(1, Math.round(Number(it.quantity) || 1));
        const uPrice = Math.max(
          0,
          Number(it.unitPrice ?? it.customPrice ?? it.originalPrice) || 0
        );
        return {
          productId: it.productId,
          productName: it.productName.trim(),
          productCategory: it.productCategory ? it.productCategory.trim() : undefined,
          unit: it.unit ? it.unit.trim() : undefined,
          unitPrice: uPrice,
          originalPrice: it.originalPrice !== undefined ? Math.max(0, Number(it.originalPrice)) : uPrice,
          customPrice: it.customPrice !== undefined ? Math.max(0, Number(it.customPrice)) : undefined,
          quantity: qty,
          lineTotal: qty * uPrice,
          costPrice: it.costPrice !== undefined ? Math.max(0, Number(it.costPrice)) : undefined,
        };
      });

      const subtotal = items.reduce((sum, it) => sum + it.lineTotal, 0);
      const normDiscountType = normalizeDiscountType(input.discountType);
      const { discountAmount, finalTotal } = calculateOrderDiscountAndTotal(
        subtotal,
        normDiscountType,
        input.discountValue
      );

      const now = new Date().toISOString();
      const maxTrackedSince = inventoryService.getMaxTrackedSince();
      const stockTimestamp = maxTrackedSince && now < maxTrackedSince ? maxTrackedSince : now;
      const stockMode: OrderStockMode = input.stockMode === 'excluded_opening' ? 'excluded_opening' : 'standard';

      const soldAt = input.soldAt ? input.soldAt.trim() : getCurrentLocalDateTimeString();
      const orderDate = input.orderDate || extractDatePart(soldAt) || getTodayString();
      const rawCustomerName = (input.customer?.name || input.customerName || '').trim();
      const customerName = isUnnamedCustomer(rawCustomerName) ? UNNAMED_CUSTOMER_LABEL : rawCustomerName;
      const phone = (input.customer?.phone || input.phone || '').trim();
      const address = (input.customer?.address || input.address || '').trim();

      const rawOrder: Record<string, unknown> = {
        id: this.generateNextId(),
        orderDate,
        soldAt,
        deliveryDate: input.deliveryDate ? input.deliveryDate.trim() : undefined,
        createdAt: now,
        updatedAt: now,
        stockTimestamp,
        stockMode,
        customer: {
          id: input.customer?.id,
          name: customerName,
          phone: phone || undefined,
          address: address || undefined,
        },
        customerId: input.customer?.id,
        customerName,
        phone: phone || undefined,
        address: address || undefined,
        note: input.note ? input.note.trim() : undefined,
        deposit: input.deposit !== undefined ? Number(input.deposit) : undefined,
        status: input.status,
        discountNote: input.discountNote,
        items,
        subtotal,
        discountType: normDiscountType,
        discountValue: input.discountValue,
        discountAmount,
        finalTotal,
        total: finalTotal,
      };

      const candidateOrder = normalizeOrder(rawOrder);

      // Validate stock against current saved orders BEFORE creating customer or mutating state
      const products = await productService.getAllProducts();
      inventoryService.validateOrderStockChange(undefined, candidateOrder, this.orders, products);

      // If a real customer name is provided, auto-link or save to customer directory
      let customerId: string | undefined = input.customer?.id;
      if (!customerId && !isUnnamedCustomer(customerName)) {
        try {
          const c = await customerService.findOrCreateCustomer(customerName, phone, address);
          customerId = c.id;
        } catch (err) {
          console.warn('Could not auto-link customer:', err);
        }
      }

      const newOrder = normalizeOrder({
        ...candidateOrder,
        customerId,
        customer: {
          ...candidateOrder.customer,
          id: customerId,
        },
      });

      const nextOrders = [newOrder, ...this.orders];
      await storageService.saveOrders(nextOrders);
      this.orders = nextOrders;
      return newOrder;
    });
  }

  /**
   * Update an existing order at any time with serialized stock delta verification
   * and safe commit (in-memory array is updated ONLY after storage write succeeds).
   */
  public async updateOrder(id: string, input: UpdateOrderInput): Promise<Order> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      await inventoryService.init();
      inventoryService.assertWritable();

      const index = this.orders.findIndex((o) => o.id === id);
      if (index === -1) {
        throw new Error(`Không tìm thấy đơn hàng mã ${id}`);
      }

      const existing = this.orders[index];
      const items = (input.items || existing.items).map((it, itemIdx) => {
        const qty = Math.max(1, Math.round(Number(it.quantity) || 1));
        const uPrice = Math.max(
          0,
          Number(it.unitPrice ?? it.customPrice ?? it.originalPrice) || 0
        );
        // Preserve existing costPrice snapshot when item wasn't explicitly changed to another cost
        const matchingExisting = existing.items[itemIdx];
        const preservedCost =
          it.costPrice !== undefined
            ? Math.max(0, Number(it.costPrice))
            : matchingExisting &&
                matchingExisting.productId === it.productId &&
                matchingExisting.productName === it.productName.trim()
              ? matchingExisting.costPrice
              : undefined;

        return {
          productId: it.productId,
          productName: it.productName.trim(),
          productCategory: it.productCategory ? it.productCategory.trim() : undefined,
          unit: it.unit ? it.unit.trim() : undefined,
          unitPrice: uPrice,
          originalPrice: it.originalPrice !== undefined ? Math.max(0, Number(it.originalPrice)) : uPrice,
          customPrice: it.customPrice !== undefined ? Math.max(0, Number(it.customPrice)) : undefined,
          quantity: qty,
          lineTotal: qty * uPrice,
          costPrice: preservedCost,
        };
      });

      const subtotal = items.reduce((sum, it) => sum + it.lineTotal, 0);
      const discountType = normalizeDiscountType(input.discountType ?? existing.discountType);
      const discountValue = input.discountValue !== undefined ? input.discountValue : existing.discountValue;

      const { discountAmount, finalTotal } = calculateOrderDiscountAndTotal(
        subtotal,
        discountType,
        discountValue
      );

      const hasCustomerUpdate =
        input.customer !== undefined || input.customerName !== undefined;
      const rawCustomerName =
        input.customer?.name !== undefined
          ? input.customer.name.trim()
          : input.customerName !== undefined
            ? input.customerName.trim()
            : existing.customerName;
      const customerName = getDisplayCustomerName(rawCustomerName);
      const phone =
        input.customer?.phone !== undefined
          ? input.customer.phone.trim()
          : input.phone !== undefined
            ? input.phone.trim()
            : existing.phone || '';
      const address =
        input.customer?.address !== undefined
          ? input.customer.address.trim()
          : input.address !== undefined
            ? input.address.trim()
            : existing.address || '';

      // Sale timestamp (soldAt) is editable independently from immutable createdAt and stockTimestamp
      let nextSoldAt: string | undefined = existing.soldAt;
      if ('soldAt' in input) {
        nextSoldAt = input.soldAt && input.soldAt.trim() ? input.soldAt.trim() : undefined;
      }
      const nextOrderDate =
        (nextSoldAt ? extractDatePart(nextSoldAt) : '') ||
        input.orderDate ||
        existing.orderDate;

      const nextDeposit =
        'deposit' in input
          ? input.deposit !== undefined && !isNaN(Number(input.deposit))
            ? Math.max(0, Number(input.deposit))
            : undefined
          : existing.deposit;

      const nextStatus =
        'status' in input
          ? input.status && String(input.status).trim()
            ? String(input.status).trim()
            : undefined
          : existing.status;

      const candidateRaw: Record<string, unknown> = {
        ...existing,
        createdAt: existing.createdAt, // Always preserve original record creation timestamp
        stockTimestamp: existing.stockTimestamp, // Always preserve stock accounting timestamp
        stockMode: existing.stockMode, // Always preserve stock accounting mode
        orderDate: nextOrderDate,
        soldAt: nextSoldAt,
        deliveryDate:
          'deliveryDate' in input
            ? input.deliveryDate && input.deliveryDate.trim()
              ? input.deliveryDate.trim()
              : undefined
            : existing.deliveryDate,
        customer: {
          id: hasCustomerUpdate ? input.customer?.id : existing.customerId,
          name: customerName,
          phone: phone || undefined,
          address: address || undefined,
        },
        customerId: hasCustomerUpdate ? input.customer?.id : existing.customerId,
        customerName,
        phone: phone || undefined,
        address: address || undefined,
        note:
          'note' in input
            ? input.note && input.note.trim()
              ? input.note.trim()
              : undefined
            : existing.note,
        deposit: nextDeposit,
        status: nextStatus,
        discountNote:
          'discountNote' in input
            ? input.discountNote && input.discountNote.trim()
              ? input.discountNote.trim()
              : undefined
            : existing.discountNote,
        items,
        subtotal,
        discountType,
        discountValue,
        discountAmount,
        finalTotal,
        total: finalTotal,
        updatedAt: new Date().toISOString(),
      };

      const candidateOrder = normalizeOrder(candidateRaw, index);

      // Validate stock delta BEFORE persisting or mutating state
      const products = await productService.getAllProducts();
      inventoryService.validateOrderStockChange(existing, candidateOrder, this.orders, products);

      let customerId = candidateOrder.customerId;
      if (!customerId && !isUnnamedCustomer(customerName)) {
        try {
          const c = await customerService.findOrCreateCustomer(customerName, phone, address);
          customerId = c.id;
        } catch (err) {
          console.warn('Could not auto-link customer:', err);
        }
      }

      const updated = normalizeOrder(
        {
          ...candidateOrder,
          customerId,
          customer: {
            ...candidateOrder.customer,
            id: customerId,
          },
        },
        index
      );

      const nextOrders = [...this.orders];
      nextOrders[index] = updated;
      await storageService.saveOrders(nextOrders);
      this.orders = nextOrders;
      return updated;
    });
  }

  public async deleteOrder(id: string): Promise<boolean> {
    return runStockTransaction(async () => {
      await this.ensureLoaded();
      await inventoryService.init();
      inventoryService.assertWritable();

      const index = this.orders.findIndex((o) => o.id === id);
      if (index === -1) return false;

      const nextOrders = [...this.orders];
      nextOrders.splice(index, 1);
      await storageService.saveOrders(nextOrders);
      this.orders = nextOrders;
      return true;
    });
  }

  /**
   * Search and filter orders with Vietnamese unaccented search
   */
  public filterOrders(options: FilterOptions): Order[] {
    let result = [...this.orders];

    if (options.searchQuery && options.searchQuery.trim()) {
      const qClean = removeVietnameseTones(options.searchQuery.trim());
      const digitsOnly = options.searchQuery.replace(/\D/g, '');

      result = result.filter((o) => {
        const idMatches = o.id.toLowerCase().includes(qClean);
        const nameMatches = removeVietnameseTones(o.customerName).includes(qClean);
        const phoneMatches = digitsOnly.length >= 3 && o.phone && o.phone.replace(/\D/g, '').includes(digitsOnly);
        const productMatches = o.items.some(
          (it) =>
            removeVietnameseTones(it.productName).includes(qClean) ||
            (it.productCategory && removeVietnameseTones(it.productCategory).includes(qClean))
        );
        const noteMatches = o.note && removeVietnameseTones(o.note).includes(qClean);

        return idMatches || nameMatches || phoneMatches || productMatches || noteMatches;
      });
    }

    if (options.startDate) {
      result = result.filter((o) => o.orderDate >= options.startDate!);
    }
    if (options.endDate) {
      result = result.filter((o) => o.orderDate <= options.endDate!);
    }

    if (options.minAmount !== undefined) {
      result = result.filter((o) => o.finalTotal >= options.minAmount!);
    }
    if (options.maxAmount !== undefined) {
      result = result.filter((o) => o.finalTotal <= options.maxAmount!);
    }

    const sortBy = options.sortBy || 'newest';
    const sortKey = (o: Order) => o.soldAt || `${o.orderDate}T00:00`;
    result.sort((a, b) => {
      if (sortBy === 'newest') {
        return (
          b.orderDate.localeCompare(a.orderDate) ||
          sortKey(b).localeCompare(sortKey(a)) ||
          b.createdAt.localeCompare(a.createdAt)
        );
      }
      if (sortBy === 'oldest') {
        return (
          a.orderDate.localeCompare(b.orderDate) ||
          sortKey(a).localeCompare(sortKey(b)) ||
          a.createdAt.localeCompare(b.createdAt)
        );
      }
      if (sortBy === 'total-desc') {
        return b.finalTotal - a.finalTotal;
      }
      if (sortBy === 'total-asc') {
        return a.finalTotal - b.finalTotal;
      }
      return 0;
    });

    return result;
  }

  public async replaceAllOrders(newOrders: Order[]): Promise<void> {
    return runStockTransaction(async () => {
      const normalized = newOrders.map((o, idx) => normalizeOrder(o as unknown as Record<string, unknown>, idx));
      await storageService.saveOrders(normalized);
      this.orders = normalized;
      this.isInitialized = true;
    });
  }
}

export const orderService = new OrderService();

/**
 * Calculate totals and remaining balance for order items
 */
export function calculateOrderTotals(
  items: OrderItem[],
  discountType: DiscountType = 'none',
  discountValue = 0,
  deposit = 0
): {
  subtotal: number;
  discountAmount: number;
  total: number;
  finalTotal: number;
  remaining: number;
} {
  const subtotal = items.reduce((sum, it) => {
    const price = (it.customPrice !== undefined && it.customPrice >= 0 ? it.customPrice : it.originalPrice) ?? it.unitPrice ?? 0;
    const qty = Math.max(1, it.quantity || 1);
    return sum + price * qty;
  }, 0);

  const { discountAmount, finalTotal } = calculateOrderDiscountAndTotal(subtotal, discountType, discountValue);
  const remaining = Math.max(0, finalTotal - (deposit || 0));

  return {
    subtotal,
    discountAmount,
    total: finalTotal,
    finalTotal,
    remaining,
  };
}
