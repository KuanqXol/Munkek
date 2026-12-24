import { type AppConfig, DEFAULT_CONFIG } from '../models/Config.ts';
import { type Product, normalizeProduct } from '../models/Product.ts';
import { type Order, type OrdersDocument, CURRENT_SCHEMA_VERSION, normalizeOrder } from '../models/Order.ts';
import {
  type InventoryDocument,
  createEmptyInventoryDocument,
  parseAndValidateInventoryDocument,
} from '../models/Inventory.ts';

export const CONFIG_FILE_NAME = 'config.json';
export const APP_CONFIG_FILE_NAME = 'munkek-config.json';
export const PRODUCTS_FILE_NAME = 'products.json';
export const ORDERS_FILE_NAME = 'orders.json';
export const CUSTOMERS_FILE_NAME = 'customers.json';
export const INVENTORY_FILE_NAME = 'inventory.json';

const LOCAL_STORAGE_CONFIG_KEY = 'munkek_app_config';
const LOCAL_STORAGE_PRODUCTS_KEY = 'munkek_products_data';
const LOCAL_STORAGE_ORDERS_KEY = 'munkek_orders_data';
const LOCAL_STORAGE_INVENTORY_KEY = 'munkek_inventory_data';
const LOCAL_STORAGE_ORDERS_REV_KEY = 'munkek_orders_rev';
const LOCAL_STORAGE_INVENTORY_REV_KEY = 'munkek_inventory_rev';

export type StorageStatus = 'READY' | 'NEEDS_SETUP' | 'UNAVAILABLE' | 'ERROR';

export class StaleTabWriteError extends Error {
  constructor(message = 'Dữ liệu đã thay đổi ở một tab trình duyệt khác. Vui lòng tải lại trang trước khi lưu để tránh sai lệch tồn kho.') {
    super(message);
    this.name = 'StaleTabWriteError';
  }
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

class StorageService {
  private config: AppConfig = { ...DEFAULT_CONFIG };
  private status: StorageStatus = 'NEEDS_SETUP';
  private errorMessage = '';
  private isSaving = false;
  private pendingSave: Promise<void> | null = null;
  private loadedOrdersRev: string | null = null;
  private loadedInventoryRev: string | null = null;

  private async writeTauriFileAtomically(fileName: string, serialized: string, label: string): Promise<void> {
    const { writeTextFile, rename, remove, exists } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');

    const dataDir = this.getDataFolderPath();
    if (!(await exists(dataDir))) {
      throw new Error(`Thư mục dữ liệu "${dataDir}" hiện không khả dụng hoặc đã mất kết nối.`);
    }

    const finalPath = await join(dataDir, fileName);
    const tempPath = await join(dataDir, `.${fileName}.${Date.now()}.tmp`);

    try {
      await writeTextFile(tempPath, serialized);
      try {
        await rename(tempPath, finalPath);
      } catch (renameErr) {
        // On Windows, rename can fail if target exists or is briefly locked; fall back to direct replace and clean up temp
        try {
          await writeTextFile(finalPath, serialized);
        } catch (fallbackErr) {
          throw fallbackErr || renameErr;
        } finally {
          await remove(tempPath).catch(() => {});
        }
      }
    } catch (writeErr) {
      await remove(tempPath).catch(() => {});
      console.error(`CRITICAL: Failed to write ${fileName} to disk:`, writeErr);
      throw new Error(`Không thể ghi ${label} vào đĩa: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`);
    }
  }

  private assertBrowserRevisionFresh(revKey: string, expectedRev: string | null): void {
    if (isTauriEnvironment()) return;
    if (expectedRev === null) return;
    const currentRev = localStorage.getItem(revKey);
    if (currentRev !== null && currentRev !== expectedRev) {
      throw new StaleTabWriteError();
    }
  }

  private bumpBrowserRevision(revKey: string): string {
    const nextRev = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(revKey, nextRev);
    return nextRev;
  }

  public syncBrowserRevisionsFromStorage(): void {
    if (isTauriEnvironment()) return;
    this.loadedOrdersRev = localStorage.getItem(LOCAL_STORAGE_ORDERS_REV_KEY);
    this.loadedInventoryRev = localStorage.getItem(LOCAL_STORAGE_INVENTORY_REV_KEY);
  }

  public getStatus(): StorageStatus {
    return this.status;
  }

  public getErrorMessage(): string {
    return this.errorMessage;
  }

  public getConfig(): AppConfig {
    return this.config;
  }

  public getDataFolderPath(): string {
    return this.config.dataPath || './data';
  }

  public getConfigFilePath(): string {
    return this.config.configPath || CONFIG_FILE_NAME;
  }

  public async getDefaultSafeDataFolder(): Promise<string> {
    if (isTauriEnvironment()) {
      try {
        const { documentDir, join } = await import('@tauri-apps/api/path');
        const docDir = await documentDir();
        if (docDir) {
          return await join(docDir, 'MunKekData');
        }
      } catch (err) {
        console.warn('Could not resolve documentDir:', err);
      }
    }
    return './data';
  }

  /**
   * Initialize storage and determine whether app is ready, needs first-time setup, or is unavailable.
   */
  public async init(): Promise<{ status: StorageStatus; message?: string }> {
    if (!isTauriEnvironment()) {
      // Browser preview mode (Dev only)
      const stored = localStorage.getItem(LOCAL_STORAGE_CONFIG_KEY);
      if (stored) {
        try {
          this.config = { ...DEFAULT_CONFIG, ...JSON.parse(stored), isConfigured: true };
        } catch {
          this.config = { ...DEFAULT_CONFIG, isConfigured: true };
        }
      } else {
        this.config = { ...DEFAULT_CONFIG, isConfigured: true };
        localStorage.setItem(LOCAL_STORAGE_CONFIG_KEY, JSON.stringify(this.config));
      }
      this.status = 'READY';
      return { status: 'READY' };
    }

    try {
      const { exists, readTextFile, mkdir } = await import('@tauri-apps/plugin-fs');
      const { appConfigDir, join, resolve } = await import('@tauri-apps/api/path');

      let savedConfig: Partial<AppConfig> | null = null;
      let effectiveConfigPath = '';

      // 1. Check user appConfig directory (persisted across app updates)
      let userConfigPath = '';
      try {
        const configDir = await appConfigDir();
        if (!(await exists(configDir))) {
          await mkdir(configDir, { recursive: true });
        }
        userConfigPath = await join(configDir, APP_CONFIG_FILE_NAME);
        if (await exists(userConfigPath)) {
          const raw = await readTextFile(userConfigPath);
          savedConfig = JSON.parse(raw);
          effectiveConfigPath = userConfigPath;
        }
      } catch (cfgErr) {
        console.warn('Could not read user appConfigDir:', cfgErr);
      }

      // 2. Fallback: check working directory config.json (backward compatibility with v0.1.0)
      if (!savedConfig) {
        try {
          if (await exists(CONFIG_FILE_NAME)) {
            const raw = await readTextFile(CONFIG_FILE_NAME);
            savedConfig = JSON.parse(raw);
            effectiveConfigPath = CONFIG_FILE_NAME;
          }
        } catch (rootCfgErr) {
          console.warn('Could not read root config.json:', rootCfgErr);
        }
      }

      // 3. Fallback: check localStorage pointer in Tauri WebView
      if (!savedConfig) {
        try {
          const ls = localStorage.getItem(LOCAL_STORAGE_CONFIG_KEY);
          if (ls) {
            savedConfig = JSON.parse(ls);
          }
        } catch {}
      }

      // If configuration exists and has a dataPath
      if (savedConfig && savedConfig.dataPath && savedConfig.isConfigured !== false) {
        this.config = {
          ...DEFAULT_CONFIG,
          ...savedConfig,
          configPath: effectiveConfigPath || userConfigPath || CONFIG_FILE_NAME,
          isConfigured: true,
        };

        // Check if configured dataPath actually exists on disk
        const targetDataDir = this.config.dataPath;
        const dataDirExists = await exists(targetDataDir);

        if (!dataDirExists) {
          // Folder is missing (e.g. unplugged USB, moved folder)
          this.status = 'UNAVAILABLE';
          this.errorMessage = `Không tìm thấy thư mục dữ liệu tại: "${targetDataDir}". Thư mục có thể đã bị di chuyển, xóa hoặc ổ đĩa ngoài chưa được cắm.`;
          return { status: 'UNAVAILABLE', message: this.errorMessage };
        }

        // Folder exists! Ensure standard data files exist
        await this.ensureDataFolder();
        this.status = 'READY';
        return { status: 'READY' };
      }

      // 4. First-time launch: check if existing legacy data folder exists in root or appData
      const hasRootData = await exists('./data');
      if (hasRootData && (await exists('./data/orders.json'))) {
        // Found legacy data in root! Automatically adapt and mark ready
        const resolvedRootData = await resolve('./data');
        this.config = {
          ...DEFAULT_CONFIG,
          dataPath: resolvedRootData,
          configPath: effectiveConfigPath || userConfigPath,
          isConfigured: true,
        };
        await this.saveConfig(this.config);
        this.status = 'READY';
        return { status: 'READY' };
      }

      // No configured folder found: Prompt user with First Launch Setup screen
      this.status = 'NEEDS_SETUP';
      return { status: 'NEEDS_SETUP' };
    } catch (err) {
      console.error('Fatal storage init error:', err);
      this.status = 'ERROR';
      this.errorMessage = err instanceof Error ? err.message : String(err);
      return { status: 'ERROR', message: this.errorMessage };
    }
  }

  /**
   * Complete first-launch setup by selecting or creating a data directory
   */
  public async setupDataFolder(folderPath: string): Promise<void> {
    if (!isTauriEnvironment()) {
      this.config = { ...this.config, dataPath: folderPath, isConfigured: true };
      localStorage.setItem(LOCAL_STORAGE_CONFIG_KEY, JSON.stringify(this.config));
      this.status = 'READY';
      return;
    }

    const { exists, mkdir, writeTextFile, remove } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');

    // Ensure folder exists
    if (!(await exists(folderPath))) {
      await mkdir(folderPath, { recursive: true });
    }

    // Verify write permissions with probe file
    const probePath = await join(folderPath, '.probe_write_test');
    try {
      await writeTextFile(probePath, 'ok');
      await remove(probePath);
    } catch (err) {
      console.error('Probe write test failed for folder:', folderPath, err);
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Không thể ghi dữ liệu vào thư mục "${folderPath}" (${detail}). Vui lòng chọn thư mục khác.`);
    }

    this.config.dataPath = folderPath;
    this.config.isConfigured = true;
    this.config.lastOpened = new Date().toISOString();

    await this.saveConfig(this.config);
    await this.ensureDataFolder();
    this.status = 'READY';
  }

  /**
   * Save configuration to persistent location
   */
  public async saveConfig(newConfig: Partial<AppConfig>): Promise<void> {
    this.config = { ...this.config, ...newConfig, lastOpened: new Date().toISOString() };

    if (!isTauriEnvironment()) {
      localStorage.setItem(LOCAL_STORAGE_CONFIG_KEY, JSON.stringify(this.config));
      return;
    }

    try {
      const { writeTextFile, mkdir, exists } = await import('@tauri-apps/plugin-fs');
      const { appConfigDir, join } = await import('@tauri-apps/api/path');

      const serialized = JSON.stringify(this.config, null, 2);

      // Save in user appConfigDir
      try {
        const configDir = await appConfigDir();
        if (!(await exists(configDir))) {
          await mkdir(configDir, { recursive: true });
        }
        const userConfigPath = await join(configDir, APP_CONFIG_FILE_NAME);
        await writeTextFile(userConfigPath, serialized);
      } catch (e) {
        console.warn('Could not write to user appConfigDir:', e);
      }

      // Also save in root config.json if accessible
      try {
        await writeTextFile(CONFIG_FILE_NAME, serialized);
      } catch {}

      // Keep localStorage updated as in-memory mirror
      localStorage.setItem(LOCAL_STORAGE_CONFIG_KEY, serialized);
    } catch (err) {
      console.error('Error saving app configuration:', err);
      throw new Error(`Không thể lưu file cấu hình: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Ensure data folder contains valid orders.json and products.json
   */
  public async ensureDataFolder(): Promise<void> {
    if (!isTauriEnvironment()) return;

    const { exists, mkdir, writeTextFile } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');

    const dataDir = this.getDataFolderPath();
    if (!(await exists(dataDir))) {
      await mkdir(dataDir, { recursive: true });
    }

    // Check products.json
    const productsPath = await join(dataDir, PRODUCTS_FILE_NAME);
    if (!(await exists(productsPath))) {
      await writeTextFile(productsPath, '[]');
    }

    // Check customers.json
    const customersPath = await join(dataDir, CUSTOMERS_FILE_NAME);
    if (!(await exists(customersPath))) {
      await writeTextFile(customersPath, '[]');
    }

    // Check orders.json
    const ordersPath = await join(dataDir, ORDERS_FILE_NAME);
    if (!(await exists(ordersPath))) {
      const defaultDoc: OrdersDocument = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        appName: this.config.shopName || 'MunKek - Tiệm Bánh Trung Thu',
        updatedAt: new Date().toISOString(),
        orders: [],
      };
      await writeTextFile(ordersPath, JSON.stringify(defaultDoc, null, 2));
    }

    // Check backups folder
    const backupsDir = await join(dataDir, 'backups');
    if (!(await exists(backupsDir))) {
      await mkdir(backupsDir, { recursive: true });
    }
  }

  /**
   * Load Products from data/products.json
   */
  public async loadProducts(): Promise<Product[]> {
    if (isTauriEnvironment()) {
      const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');

      const filePath = await join(this.getDataFolderPath(), PRODUCTS_FILE_NAME);
      if (await exists(filePath)) {
        const raw = await readTextFile(filePath);
        if (raw && raw.trim()) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              return parsed.map((p, idx) => normalizeProduct(p as Record<string, unknown>, idx));
            }
          } catch (err) {
            console.error('Corrupted products.json, preserving file:', err);
            throw new Error(`File ${PRODUCTS_FILE_NAME} bị lỗi cấu trúc dữ liệu. Hệ thống không ghi đè để bảo vệ dữ liệu.`);
          }
        }
      }
      return [];
    }

    // Browser preview fallback
    const stored = localStorage.getItem(LOCAL_STORAGE_PRODUCTS_KEY);
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          return parsed.map((p, idx) => normalizeProduct(p as Record<string, unknown>, idx));
        }
      } catch {}
    }

    return [];
  }

  /**
   * Save Products with atomic write and error reporting
   */
  public async saveProducts(products: Product[]): Promise<void> {
    const serialized = JSON.stringify(products, null, 2);

    if (isTauriEnvironment()) {
      await this.writeTauriFileAtomically(PRODUCTS_FILE_NAME, serialized, 'danh mục sản phẩm');
      return;
    }

    localStorage.setItem(LOCAL_STORAGE_PRODUCTS_KEY, serialized);
  }

  /**
   * Load Inventory from data/inventory.json.
   * Missing file => v1.0.1 upgrade / fresh install (returns empty document with exists: false).
   * Corrupted file or unsupported schema => throws Error and preserves original file untouched.
   */
  public async loadInventory(): Promise<{ exists: boolean; document: InventoryDocument }> {
    if (isTauriEnvironment()) {
      const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');

      const filePath = await join(this.getDataFolderPath(), INVENTORY_FILE_NAME);
      if (!(await exists(filePath))) {
        return { exists: false, document: createEmptyInventoryDocument() };
      }

      const raw = await readTextFile(filePath);
      if (!raw || !raw.trim()) {
        throw new Error(`Tệp "${INVENTORY_FILE_NAME}" đang rỗng hoặc bị hỏng. MunKek không ghi đè để bảo vệ dữ liệu gốc.`);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (parseErr) {
        console.error('CRITICAL: inventory.json is corrupted JSON:', parseErr);
        throw new Error(`Tệp kho hàng "${INVENTORY_FILE_NAME}" bị lỗi định dạng JSON. MunKek giữ nguyên tệp gốc và khóa thao tác ảnh hưởng tồn kho cho tới khi xử lý.`);
      }

      const validated = parseAndValidateInventoryDocument(parsed);
      return { exists: true, document: validated };
    }

    // Browser preview mode
    this.loadedInventoryRev = localStorage.getItem(LOCAL_STORAGE_INVENTORY_REV_KEY);
    const stored = localStorage.getItem(LOCAL_STORAGE_INVENTORY_KEY);
    if (!stored) {
      return { exists: false, document: createEmptyInventoryDocument() };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stored);
    } catch {
      throw new Error('Dữ liệu kho hàng trong trình duyệt bị lỗi định dạng JSON. Hệ thống giữ nguyên dữ liệu gốc và khóa thao tác ảnh hưởng tồn kho.');
    }

    const validated = parseAndValidateInventoryDocument(parsed);
    return { exists: true, document: validated };
  }

  /**
   * Save Inventory with atomic write and browser multi-tab stale-revision check.
   */
  public async saveInventory(doc: InventoryDocument): Promise<void> {
    const nextDoc: InventoryDocument = {
      ...doc,
      updatedAt: new Date().toISOString(),
      revision: (doc.revision || 0) + 1,
    };
    const serialized = JSON.stringify(nextDoc, null, 2);

    if (isTauriEnvironment()) {
      await this.writeTauriFileAtomically(INVENTORY_FILE_NAME, serialized, 'dữ liệu kho hàng');
      return;
    }

    this.assertBrowserRevisionFresh(LOCAL_STORAGE_INVENTORY_REV_KEY, this.loadedInventoryRev);
    localStorage.setItem(LOCAL_STORAGE_INVENTORY_KEY, serialized);
    this.loadedInventoryRev = this.bumpBrowserRevision(LOCAL_STORAGE_INVENTORY_REV_KEY);
  }

  /**
   * Load Orders with data protection (never wipe corrupted file, normalize legacy records)
   */
  public async loadOrders(): Promise<Order[]> {
    if (isTauriEnvironment()) {
      const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');

      const filePath = await join(this.getDataFolderPath(), ORDERS_FILE_NAME);
      if (!(await exists(filePath))) {
        return [];
      }

      const raw = await readTextFile(filePath);
      if (!raw || !raw.trim()) {
        return [];
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (parseErr) {
        console.error('CRITICAL: orders.json is corrupted JSON:', parseErr);
        throw new Error(`File dữ liệu "${ORDERS_FILE_NAME}" bị hỏng hoặc lỗi định dạng. MunKek không ghi đè để bảo vệ dữ liệu gốc.`);
      }

      let rawOrders: unknown[] = [];
      if (Array.isArray(parsed)) {
        rawOrders = parsed;
      } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).orders)) {
        rawOrders = (parsed as Record<string, unknown>).orders as unknown[];
      }

      return rawOrders.map((o, idx) => normalizeOrder(o as Record<string, unknown>, idx));
    }

    // Browser preview mode
    this.loadedOrdersRev = localStorage.getItem(LOCAL_STORAGE_ORDERS_REV_KEY);
    const stored = localStorage.getItem(LOCAL_STORAGE_ORDERS_KEY);
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        const list = Array.isArray(parsed) ? parsed : parsed?.orders;
        if (Array.isArray(list)) {
          return list.map((o: Record<string, unknown>, idx: number) => normalizeOrder(o, idx));
        }
      } catch {}
    }

    return [];
  }

  /**
   * Save Orders with atomic write, concurrency lock, browser stale-tab guard, and NO silent fallback
   */
  public async saveOrders(orders: Order[]): Promise<void> {
    if (this.isSaving && this.pendingSave) {
      await this.pendingSave;
    }

    this.isSaving = true;

    this.pendingSave = (async () => {
      try {
        const doc: OrdersDocument = {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          appName: this.config.shopName || 'MunKek - Tiệm Bánh Trung Thu',
          updatedAt: new Date().toISOString(),
          orders,
        };
        const serialized = JSON.stringify(doc, null, 2);

        if (isTauriEnvironment()) {
          await this.writeTauriFileAtomically(ORDERS_FILE_NAME, serialized, 'dữ liệu đơn hàng');
          return;
        }

        // Browser preview mode only
        this.assertBrowserRevisionFresh(LOCAL_STORAGE_ORDERS_REV_KEY, this.loadedOrdersRev);
        localStorage.setItem(LOCAL_STORAGE_ORDERS_KEY, serialized);
        this.loadedOrdersRev = this.bumpBrowserRevision(LOCAL_STORAGE_ORDERS_REV_KEY);
      } finally {
        this.isSaving = false;
        this.pendingSave = null;
      }
    })();

    await this.pendingSave;
  }

  /**
   * Open native folder picker to select a directory without immediately switching config
   */
  public async selectFolderDialog(title = 'Chọn thư mục lưu trữ dữ liệu MunKek'): Promise<string | null> {
    if (!isTauriEnvironment()) {
      return null;
    }
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: true,
      multiple: false,
      title,
    });
    const folder = Array.isArray(selected) ? selected[0] : selected;
    return folder && typeof folder === 'string' ? folder : null;
  }

  /**
   * Open native folder picker to select custom external data folder
   */
  public async pickDataFolder(): Promise<string | null> {
    if (!isTauriEnvironment()) {
      return null;
    }

    try {
      const selected = await this.selectFolderDialog('Chọn thư mục lưu trữ dữ liệu MunKek (data)');
      if (selected) {
        await this.setupDataFolder(selected);
        return selected;
      }
    } catch (err) {
      console.error('Error in pickDataFolder:', err);
      throw err;
    }
    return null;
  }

  /**
   * Verify that a target directory's MunKek JSON files (if present) are readable and valid before switching to it.
   */
  public async verifyDataFolderContents(targetDir: string): Promise<void> {
    if (!isTauriEnvironment()) return;
    const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');

    const jsonFiles = [ORDERS_FILE_NAME, PRODUCTS_FILE_NAME, CUSTOMERS_FILE_NAME, INVENTORY_FILE_NAME];
    for (const fileName of jsonFiles) {
      const targetPath = await join(targetDir, fileName);
      if (await exists(targetPath)) {
        const raw = await readTextFile(targetPath);
        if (!raw || !raw.trim()) {
          throw new Error(`File "${fileName}" ở thư mục đích bị rỗng.`);
        }
        const parsed = JSON.parse(raw);
        if (fileName === INVENTORY_FILE_NAME) {
          parseAndValidateInventoryDocument(parsed);
        }
      }
    }
  }

  /**
   * Migrate existing data (orders, products, customers, inventory, and images/) from sourceDir to targetDir safely,
   * verifying the target copy before switching configuration.
   */
  public async migrateData(
    sourceDir: string,
    targetDir: string
  ): Promise<{ success: boolean; count: number; copiedFiles: string[]; copiedImages: number }> {
    if (!isTauriEnvironment()) {
      return { success: false, count: 0, copiedFiles: [], copiedImages: 0 };
    }

    const { exists, mkdir, readTextFile, copyFile, readDir, writeTextFile, remove } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');

    if (sourceDir.trim().toLowerCase() === targetDir.trim().toLowerCase()) {
      throw new Error('Thư mục đích trùng với thư mục dữ liệu đang sử dụng.');
    }

    if (!(await exists(targetDir))) {
      await mkdir(targetDir, { recursive: true });
    }

    // Verify write permission on targetDir first
    const probePath = await join(targetDir, '.probe_migrate_write');
    try {
      await writeTextFile(probePath, 'ok');
      await remove(probePath);
    } catch (err) {
      throw new Error(`Không có quyền ghi vào thư mục đích "${targetDir}": ${err instanceof Error ? err.message : String(err)}`);
    }

    const copiedFiles: string[] = [];
    let orderCount = 0;

    // Copy core JSON files synchronously so orders, products, customers, and inventory stay in sync
    const filesToCopy = [ORDERS_FILE_NAME, PRODUCTS_FILE_NAME, CUSTOMERS_FILE_NAME, INVENTORY_FILE_NAME];
    for (const fileName of filesToCopy) {
      const srcPath = await join(sourceDir, fileName);
      if (await exists(srcPath)) {
        const raw = await readTextFile(srcPath);
        // Validate JSON before copying
        const parsed = JSON.parse(raw);
        if (fileName === ORDERS_FILE_NAME) {
          const ordersList = Array.isArray(parsed) ? parsed : parsed?.orders || [];
          orderCount = ordersList.length;
        }
        if (fileName === INVENTORY_FILE_NAME) {
          parseAndValidateInventoryDocument(parsed);
        }
        const dstPath = await join(targetDir, fileName);
        await writeTextFile(dstPath, raw);
        copiedFiles.push(fileName);
      }
    }

    // Copy images/ folder if present
    let copiedImages = 0;
    const srcImagesDir = await join(sourceDir, 'images');
    if (await exists(srcImagesDir)) {
      const dstImagesDir = await join(targetDir, 'images');
      if (!(await exists(dstImagesDir))) {
        await mkdir(dstImagesDir, { recursive: true });
      }
      const entries = await readDir(srcImagesDir);
      for (const entry of entries) {
        if (!entry.name || entry.isDirectory) continue;
        const srcImg = await join(srcImagesDir, entry.name);
        const dstImg = await join(dstImagesDir, entry.name);
        await copyFile(srcImg, dstImg);
        copiedImages++;
      }
    }

    // Verify target folder integrity before switching config
    await this.verifyDataFolderContents(targetDir);

    // Point config to new target directory
    await this.setupDataFolder(targetDir);

    return { success: true, count: orderCount, copiedFiles, copiedImages };
  }
}

export const storageService = new StorageService();
