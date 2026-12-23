import {
  type Product,
  type ProductType,
  DEFAULT_CATEGORY_SUGGESTIONS,
  DEFAULT_UNIT_SUGGESTIONS,
  getProductCategoryLabel,
  getProductUnitLabel,
  inferProductTypeFromCategory,
  normalizeProduct,
} from '../models/Product.ts';
import { storageService } from './storageService.ts';
import { removeVietnameseTones } from '../utils/formatters.ts';

class ProductService {
  private products: Product[] = [];
  private isInitialized = false;
  private pendingChange = Promise.resolve();

  public async init(): Promise<Product[]> {
    const raw = await storageService.loadProducts();
    this.products = raw.map((p, idx) => normalizeProduct(p as unknown as Record<string, unknown>, idx));
    this.isInitialized = true;
    return this.products;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.isInitialized) {
      await this.init();
    }
  }

  private changeProducts<T extends Product | boolean>(change: (products: Product[]) => T): Promise<T> {
    const operation = this.pendingChange.then(async () => {
      await this.ensureLoaded();
      const products = [...this.products];
      const result = change(products);
      if (result !== false) {
        await storageService.saveProducts(products);
        this.products = products;
      }
      return result;
    });
    this.pendingChange = operation.then(() => {}, () => {});
    return operation;
  }

  public async getAllProducts(): Promise<Product[]> {
    await this.ensureLoaded();
    return [...this.products];
  }

  /**
   * Get all visible products for the main POS screen
   */
  public async getVisibleProducts(): Promise<Product[]> {
    await this.ensureLoaded();
    return this.products
      .filter((p) => p.isVisible !== false)
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999));
  }

  public async getProductById(id: string): Promise<Product | undefined> {
    await this.ensureLoaded();
    return this.products.find((p) => p.id === id);
  }

  public getDistinctCategories(): string[] {
    const set = new Set<string>();
    for (const p of this.products) {
      const label = getProductCategoryLabel(p);
      if (label) set.add(label);
    }
    return Array.from(set);
  }

  public getSuggestedCategories(): string[] {
    const set = new Set<string>(DEFAULT_CATEGORY_SUGGESTIONS);
    for (const p of this.products) {
      const label = getProductCategoryLabel(p);
      if (label && label !== 'Chưa phân nhóm') set.add(label);
    }
    return Array.from(set);
  }

  public getSuggestedUnits(): string[] {
    const set = new Set<string>(DEFAULT_UNIT_SUGGESTIONS);
    for (const p of this.products) {
      const u = getProductUnitLabel(p);
      if (u) set.add(u);
    }
    return Array.from(set);
  }

  public generateNextId(type: ProductType = 'other', category?: string): string {
    const catLower = (category || '').toLowerCase();
    let prefix = 'SP';
    if (type === 'box' || catLower.includes('hộp')) {
      prefix = 'BOX';
    } else if (type === 'baked' || type === 'snowskin' || catLower.includes('bánh')) {
      prefix = 'BTT';
    } else if (catLower.includes('hoa')) {
      prefix = 'HOA';
    } else if (catLower.includes('son')) {
      prefix = 'SON';
    }

    let max = 0;
    const regex = new RegExp(`^${prefix}-(\\d+)$`, 'i');

    for (const p of this.products) {
      const match = p.id.match(regex);
      if (match && match[1]) {
        const num = parseInt(match[1], 10);
        if (num > max) max = num;
      }
    }
    return `${prefix}-${String(max + 1).padStart(2, '0')}`;
  }

  public async addProduct(input: Partial<Product> & { name: string; unitPrice: number }): Promise<Product> {
    return this.changeProducts((products) => {
      const cleanCategory = input.category?.trim() || undefined;
      const cleanUnit = input.unit?.trim() || undefined;
      const resolvedType = input.type || (cleanCategory ? inferProductTypeFromCategory(cleanCategory, 'other') : undefined);

      const newProduct: Product = normalizeProduct(
        {
          ...input,
          id: input.id || this.generateNextId(resolvedType || 'other', cleanCategory),
          name: input.name.trim(),
          unitPrice: Math.max(0, Number(input.unitPrice) || 0),
          costPrice:
            input.costPrice !== undefined && input.costPrice !== null
              ? Math.max(0, Number(input.costPrice))
              : undefined,
          imageUrl: input.imageUrl ? input.imageUrl.trim() : undefined,
          category: cleanCategory,
          unit: cleanUnit,
          type: resolvedType,
          eggCount: input.eggCount !== undefined ? Math.max(0, Number(input.eggCount)) : undefined,
          weight: input.weight !== undefined && Number(input.weight) > 0 ? Number(input.weight) : undefined,
          isAvailable: input.isAvailable !== false,
          isVisible: input.isVisible !== false,
          sortOrder: input.sortOrder ?? products.length + 1,
          description: input.description ? input.description.trim() : undefined,
        },
        products.length
      );

      products.push(newProduct);
      return newProduct;
    });
  }

  public async updateProduct(id: string, input: Partial<Product>): Promise<Product> {
    return this.changeProducts((products) => {
      const index = products.findIndex((p) => p.id === id);
      if (index === -1) {
        throw new Error(`Không tìm thấy sản phẩm có mã ${id}`);
      }

      const existing = products[index];
      const nextCategory = input.category !== undefined ? (input.category.trim() || undefined) : existing.category;
      const nextUnit = input.unit !== undefined ? (input.unit.trim() || undefined) : existing.unit;

      const merged: Record<string, unknown> = {
        ...existing,
        ...input,
        id, // keep ID unchanged
        category: nextCategory,
        unit: nextUnit,
      };

      // Preserve explicit clearing of optional attributes
      if ('weight' in input && (input.weight === undefined || Number(input.weight) <= 0)) {
        delete merged.weight;
      }
      if ('eggCount' in input && input.eggCount === undefined) {
        delete merged.eggCount;
      }
      if ('costPrice' in input && input.costPrice === undefined) {
        delete merged.costPrice;
      }
      if ('imageUrl' in input && !input.imageUrl) {
        delete merged.imageUrl;
      }
      if ('description' in input && !input.description) {
        delete merged.description;
      }

      const updated = normalizeProduct(merged, index);
      products[index] = updated;
      return updated;
    });
  }

  public async deleteProduct(id: string): Promise<boolean> {
    return this.changeProducts((products) => {
      const index = products.findIndex((product) => product.id === id);
      if (index === -1) return false;
      products.splice(index, 1);
      return true;
    });
  }

  public async toggleVisibility(id: string): Promise<boolean> {
    return this.changeProducts((products) => {
      const index = products.findIndex((product) => product.id === id);
      if (index === -1) return false;
      const product = products[index];
      products[index] = { ...product, isVisible: product.isVisible === false };
      return true;
    });
  }

  /**
   * Search and filter products with Vietnamese unaccented search and dynamic category matching
   */
  public filterProducts(searchQuery: string, category = 'all'): Product[] {
    const qClean = removeVietnameseTones(searchQuery.trim());

    return this.products.filter((p) => {
      if (category !== 'all') {
        const displayCat = getProductCategoryLabel(p).toLowerCase();
        const rawCat = p.category?.toLowerCase();
        const rawType = p.type?.toLowerCase();
        const target = category.toLowerCase();
        if (displayCat !== target && rawCat !== target && rawType !== target) {
          return false;
        }
      }
      if (!qClean) return true;

      const nameClean = removeVietnameseTones(p.name);
      const idClean = p.id.toLowerCase();
      const catClean = removeVietnameseTones(getProductCategoryLabel(p));
      const unitClean = removeVietnameseTones(getProductUnitLabel(p));
      const descClean = p.description ? removeVietnameseTones(p.description) : '';
      return (
        nameClean.includes(qClean) ||
        idClean.includes(qClean) ||
        catClean.includes(qClean) ||
        unitClean.includes(qClean) ||
        descClean.includes(qClean)
      );
    });
  }
}

export const productService = new ProductService();
