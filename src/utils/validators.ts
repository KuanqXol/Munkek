import { type DiscountType, type OrderItem, normalizeDiscountType } from '../models/Order.ts';
import type { ProductType } from '../models/Product.ts';

export interface OrderFormData {
  customerName?: string;
  phone?: string;
  address?: string;
  items: OrderItem[];
  discountType: DiscountType;
  discountValue: number | string;
  discountNote?: string;
  deposit?: number | string;
  orderDate: string;
  soldTime?: string;
  deliveryDate?: string;
  status?: string;
  note?: string;
}

export interface ProductFormData {
  name: string;
  type?: ProductType;
  category?: string;
  unit?: string;
  eggCount?: number | string;
  weight?: number | string;
  unitPrice: number | string;
  costPrice?: number | string;
  isAvailable?: boolean;
  description?: string;
}

export interface ValidationResult {
  isValid: boolean;
  errors: Record<string, string>;
}

export function validateOrderForm(data: OrderFormData): ValidationResult {
  const errors: Record<string, string> = {};

  // Customer info is completely optional and can be added later

  // Items in order: at least 1 valid product + quantity
  if (!data.items || data.items.length === 0) {
    errors.items = 'Vui lòng chọn hoặc nhập ít nhất 1 sản phẩm cho đơn hàng.';
  } else {
    for (let i = 0; i < data.items.length; i++) {
      const it = data.items[i];
      if (!it.productName || !it.productName.trim()) {
        errors.items = `Vui lòng nhập tên cho sản phẩm thứ ${i + 1}.`;
        break;
      }
      if (!it.quantity || Number(it.quantity) <= 0) {
        errors.items = `Số lượng của "${it.productName}" phải lớn hơn 0.`;
        break;
      }
      const rawPrice = it.unitPrice ?? it.customPrice ?? it.originalPrice;
      const price = Number(rawPrice);
      if (rawPrice === undefined || isNaN(price) || price < 0) {
        errors.items = `Đơn giá của "${it.productName}" không được để trống hoặc âm.`;
        break;
      }
    }
  }

  // Discount validation (unified across legacy & canonical aliases)
  const normDiscount = normalizeDiscountType(data.discountType);
  if (normDiscount === 'percent') {
    const pct = Number(data.discountValue);
    if (isNaN(pct) || pct < 0 || pct > 100) {
      errors.discountValue = 'Tỷ lệ giảm phải từ 0% đến 100%.';
    }
  } else if (normDiscount === 'fixed') {
    const amt = Number(data.discountValue);
    if (isNaN(amt) || amt < 0) {
      errors.discountValue = 'Số tiền giảm không được âm.';
    }
  } else if (normDiscount === 'final') {
    const ov = Number(data.discountValue);
    if (isNaN(ov) || ov < 0) {
      errors.discountValue = 'Giá chốt đơn không được âm.';
    }
  }

  // Optional deposit
  if (data.deposit !== undefined && data.deposit !== '') {
    const dep = Number(data.deposit);
    if (isNaN(dep) || dep < 0) {
      errors.deposit = 'Tiền đặt cọc không được âm.';
    }
  }

  // Sale date
  if (!data.orderDate) {
    errors.orderDate = 'Vui lòng chọn ngày bán.';
  }

  // Delivery date (optional; only validate ordering if provided)
  if (data.deliveryDate && data.orderDate && data.deliveryDate < data.orderDate) {
    errors.deliveryDate = 'Ngày hẹn giao không thể trước ngày bán.';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}

export function validateProductForm(data: ProductFormData): ValidationResult {
  const errors: Record<string, string> = {};

  if (!data.name || !data.name.trim()) {
    errors.name = 'Vui lòng nhập tên sản phẩm.';
  }

  const price = Number(data.unitPrice);
  if (data.unitPrice === '' || isNaN(price) || price < 0) {
    errors.unitPrice = 'Đơn giá bán không hợp lệ.';
  }

  if (data.costPrice !== undefined && data.costPrice !== '') {
    const cost = Number(data.costPrice);
    if (isNaN(cost) || cost < 0) {
      errors.costPrice = 'Giá vốn không được âm.';
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}
