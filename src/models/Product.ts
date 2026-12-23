import { removeVietnameseTones } from '../utils/formatters.ts';

export type ProductType = 'baked' | 'snowskin' | 'box' | 'combo' | 'other';

export const PRODUCT_IMAGE_PRESETS = {
  cake: { label: 'Bánh', url: new URL('../assets/product-presets/cake.jpg', import.meta.url).href },
  lipstick: { label: 'Son', url: new URL('../assets/product-presets/lipstick.jpg', import.meta.url).href },
  flower: { label: 'Hoa', url: new URL('../assets/product-presets/flower.jpg', import.meta.url).href },
  other: { label: 'Khác', url: new URL('../assets/product-presets/other.jpg', import.meta.url).href },
} as const;

export type ProductImagePreset = keyof typeof PRODUCT_IMAGE_PRESETS;

export interface Product {
  id: string; // e.g. "BTT-01", "BOX-01", "SP-01"
  name: string; // Tên sản phẩm
  unitPrice: number; // Đơn giá bán mặc định (VNĐ)
  costPrice?: number; // Giá vốn (tùy chọn, để tính lợi nhuận)
  imageUrl?: string; // images/<file> trong data hoặc bộ nhớ ảnh của trình duyệt. Có thể chứa URL cũ.
  imagePreset?: ProductImagePreset;
  category?: string; // Nhóm hàng tự đặt (VD: Bánh Trung Thu, Hoa, Son...)
  unit?: string; // Đơn vị tính tùy chỉnh (VD: cái, hộp, bó, cành, thỏi...)
  type?: ProductType; // Tương thích ngược với dữ liệu bánh cũ
  eggCount?: number; // Thuộc tính chuyên biệt bánh (tùy chọn)
  weight?: number; // Trọng lượng gram (tùy chọn)
  isAvailable?: boolean;
  isVisible?: boolean; // Hiển thị trên màn hình Tạo đơn hay ẩn
  sortOrder?: number;
  description?: string;
  [key: string]: unknown;
}

export const PRODUCT_TYPE_LABELS: Record<ProductType, string> = {
  baked: 'Bánh nướng',
  snowskin: 'Bánh dẻo',
  box: 'Vỏ hộp / Túi quà',
  combo: 'Set Combo Hộp',
  other: 'Khác',
};

export const PRODUCT_TYPE_BADGE_CLASSES: Record<ProductType, string> = {
  baked: 'badge-preparing',
  snowskin: 'badge-completed',
  box: 'badge-pending',
  combo: 'badge-preparing',
  other: 'badge-neutral',
};

export const DEFAULT_CATEGORY_SUGGESTIONS: string[] = [
  'Bánh Trung Thu',
  'Hoa',
  'Son',
  'Bánh nướng',
  'Bánh dẻo',
  'Vỏ hộp / Túi quà',
];

export const DEFAULT_UNIT_SUGGESTIONS: string[] = [
  'cái',
  'hộp',
  'bó',
  'cành',
  'thỏi',
  'set',
  'gói',
];

export const UNCATEGORIZED_LABEL = 'Chưa phân nhóm';

export function isProductImagePreset(value: unknown): value is ProductImagePreset {
  return typeof value === 'string' && Object.hasOwn(PRODUCT_IMAGE_PRESETS, value);
}

export function getProductImagePreset(product: Partial<Product>): ProductImagePreset {
  if (product.imagePreset) return product.imagePreset;

  const category = removeVietnameseTones(getProductCategoryLabel(product));
  if (/\bbanh\b/.test(category)) return 'cake';
  if (/\bson\b/.test(category)) return 'lipstick';
  if (/\bhoa\b/.test(category)) return 'flower';
  return 'other';
}

/**
 * Resolve display category label while remaining backward-compatible with legacy ProductType.
 */
export function getProductCategoryLabel(product: Partial<Product>): string {
  if (product.category && product.category.trim()) {
    return product.category.trim();
  }
  if (product.type && PRODUCT_TYPE_LABELS[product.type]) {
    return PRODUCT_TYPE_LABELS[product.type];
  }
  return UNCATEGORIZED_LABEL;
}

/**
 * Resolve product unit label. Returns explicit unit if present; otherwise infers gently from legacy type.
 */
export function getProductUnitLabel(product: Partial<Product>, fallback = ''): string {
  if (product.unit && product.unit.trim()) {
    return product.unit.trim();
  }
  if (product.type === 'box' || product.type === 'combo') {
    return 'hộp';
  }
  if (product.type === 'baked' || product.type === 'snowskin') {
    return 'cái';
  }
  return fallback;
}

/**
 * Infer legacy ProductType from a custom category string for backward compatibility.
 */
export function inferProductTypeFromCategory(category?: string, fallback: ProductType = 'other'): ProductType {
  if (!category || !category.trim()) return fallback;
  const lower = category.toLowerCase();
  if (lower.includes('dẻo') || lower.includes('snowskin')) return 'snowskin';
  if (lower.includes('hộp') || lower.includes('túi') || lower.includes('quà')) return 'box';
  if (lower.includes('combo') || lower.includes('set')) return 'combo';
  if (lower.includes('nướng') || lower.includes('bánh trung thu')) return 'baked';
  return 'other';
}

/**
 * Format optional specialty attributes (e.g. mooncake weight, eggCount) only when populated.
 */
export function formatProductSpecialtyMeta(product: Partial<Product>): string[] {
  const parts: string[] = [];
  if (product.weight !== undefined && Number(product.weight) > 0) {
    parts.push(`${Number(product.weight)}g`);
  }
  if (product.eggCount !== undefined && Number(product.eggCount) > 0) {
    parts.push(`${Number(product.eggCount)} trứng`);
  }
  return parts;
}

/**
 * Normalize legacy or modern product JSON into a safe Product record while preserving unknown fields.
 */
export function normalizeProduct(raw: Record<string, unknown>, index = 0): Product {
  const id = String(raw.id || `SP-${String(index + 1).padStart(2, '0')}`).trim();
  const name = String(raw.name || 'Sản phẩm chưa đặt tên').trim();
  const unitPrice = Math.max(0, Number(raw.unitPrice) || 0);
  const costPrice =
    raw.costPrice !== undefined && raw.costPrice !== null && raw.costPrice !== ''
      ? Math.max(0, Number(raw.costPrice) || 0)
      : undefined;

  const rawCategory = typeof raw.category === 'string' ? raw.category.trim() : '';
  const rawUnit = typeof raw.unit === 'string' ? raw.unit.trim() : '';
  const rawType = typeof raw.type === 'string' ? (raw.type as ProductType) : undefined;
  const weight =
    raw.weight !== undefined && raw.weight !== null && raw.weight !== '' && Number(raw.weight) > 0
      ? Number(raw.weight)
      : undefined;
  const eggCount =
    raw.eggCount !== undefined && raw.eggCount !== null && raw.eggCount !== '' && Number(raw.eggCount) >= 0
      ? Number(raw.eggCount)
      : undefined;

  return {
    ...raw,
    id,
    name,
    unitPrice,
    costPrice,
    imageUrl: typeof raw.imageUrl === 'string' && raw.imageUrl.trim() ? raw.imageUrl.trim() : undefined,
    imagePreset: isProductImagePreset(raw.imagePreset) ? raw.imagePreset : undefined,
    category: rawCategory || undefined,
    unit: rawUnit || undefined,
    type: rawType,
    weight,
    eggCount,
    isAvailable: raw.isAvailable !== false,
    isVisible: raw.isVisible !== false,
    sortOrder: raw.sortOrder !== undefined ? Number(raw.sortOrder) : undefined,
    description: typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : undefined,
  };
}
