import { version } from '../../package.json' with { type: 'json' };
import { backupService } from '../services/backupService.ts';
import { isTauriEnvironment, storageService } from '../services/storageService.ts';
import { orderService } from '../services/orderService.ts';
import { productService } from '../services/productService.ts';
import { customerService } from '../services/customerService.ts';
import { inventoryService } from '../services/inventoryService.ts';
import { updateService } from '../services/updateService.ts';
import { toast } from '../components/Toast.ts';
import { showConfirmModal } from '../components/ConfirmModal.ts';
import { showUpdateDialog } from '../components/UpdateDialog.ts';
import { escapeHtml } from '../utils/formatters.ts';
import { icons } from '../utils/icons.ts';

export class SettingsPage {
  private container: HTMLElement;

  constructor(container: HTMLElement, _onNavigate: (page: string, param?: string) => void) {
    this.container = container;
  }

  public async render(): Promise<void> {
    await inventoryService.init();
    const dataFolderPath = storageService.getDataFolderPath();
    const [orders, products, customers, activeReceipts] = await Promise.all([
      orderService.getAllOrders(),
      productService.getAllProducts(),
      customerService.getAllCustomers(),
      inventoryService.getAllReceipts({ status: 'active' }),
    ]);
    const trackedCount = Object.keys(inventoryService.getTrackedProductsMap()).length;
    const isInventoryActive = inventoryService.hasInventoryData();
    const isInventoryCorrupted = inventoryService.isCorrupted();
    const isDesktop = isTauriEnvironment();

    this.container.innerHTML = `
      <div style="max-width: 840px; margin: 0 auto; padding-bottom: 36px;">
        ${
          isInventoryCorrupted
            ? `
          <div class="inventory-alert-banner is-error" role="alert" style="margin-bottom: 16px;">
            <strong>Tệp kho hàng (inventory.json) đang bị lỗi:</strong> ${escapeHtml(inventoryService.getErrorMessage())}
            <div class="inventory-alert-sub">
              MunKek giữ nguyên tệp gốc và tạm khóa thao tác ảnh hưởng tồn kho. Bạn có thể kiểm tra tệp trong thư mục dữ liệu hoặc mở một thư mục dữ liệu dự phòng khác.
            </div>
          </div>
        `
            : ''
        }

        <!-- Section 1: Data Location & Safety -->
        <div class="card" style="margin-bottom: 20px;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; gap: 10px; flex-wrap: wrap;">
            <div style="display: flex; align-items: center; gap: 10px;">
              <div style="color: var(--primary); display: flex;">${icons.folder}</div>
              <div>
                <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary);">
                  Thư mục lưu trữ dữ liệu
                </h3>
                <p style="font-size: 12px; color: var(--text-muted);">
                  Lưu đồng bộ orders.json, products.json, customers.json, inventory.json và thư mục images/
                </p>
              </div>
            </div>

            <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; color: ${isInventoryCorrupted ? '#b4232c' : '#15803d'}; background: ${isInventoryCorrupted ? '#fdeeee' : '#dcfce7'}; padding: 4px 10px; border-radius: var(--radius-full);">
              <span class="status-dot" style="${isInventoryCorrupted ? 'background: #b4232c;' : ''}"></span>
              ${isInventoryCorrupted ? 'Cần kiểm tra tệp kho' : 'Đang kết nối tốt'}
            </span>
          </div>

          <!-- Current Path Display -->
          <div style="background: #faf8f5; border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 12px 14px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
            <div style="min-width: 0; flex: 1;">
              <div style="font-size: 11px; font-weight: 700; color: var(--text-muted); margin-bottom: 2px;">
                ĐƯỜNG DẪN THƯ MỤC DỮ LIỆU:
              </div>
              <div style="font-family: monospace; font-size: 13px; color: var(--text-primary); word-break: break-all;">
                ${escapeHtml(dataFolderPath)}
              </div>
            </div>
            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
              <button class="btn btn-secondary btn-sm" id="btn-migrate-data-folder" type="button" ${!isDesktop ? 'disabled title="Chỉ dùng trên bản máy tính Windows"' : ''}>
                Chuyển &amp; sao chép sang thư mục mới
              </button>
              <button class="btn btn-secondary btn-sm" id="btn-pick-data-folder" type="button" ${!isDesktop ? 'disabled title="Chỉ dùng trên bản máy tính Windows"' : ''}>
                Mở thư mục dữ liệu khác
              </button>
            </div>
          </div>

          <!-- Storage Statistics -->
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 10px; margin-bottom: 14px;">
            <div style="background: #fff; border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 10px 12px; text-align: center;">
              <div style="font-size: 11px; color: var(--text-muted); font-weight: 600;">Đơn hàng</div>
              <div style="font-size: 18px; font-weight: 800; color: var(--primary);" class="tabular-num">${orders.length}</div>
            </div>
            <div style="background: #fff; border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 10px 12px; text-align: center;">
              <div style="font-size: 11px; color: var(--text-muted); font-weight: 600;">Sản phẩm</div>
              <div style="font-size: 18px; font-weight: 800; color: var(--text-primary);" class="tabular-num">${products.length}</div>
            </div>
            <div style="background: #fff; border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 10px 12px; text-align: center;">
              <div style="font-size: 11px; color: var(--text-muted); font-weight: 600;">Theo dõi tồn</div>
              <div style="font-size: 18px; font-weight: 800; color: var(--success);" class="tabular-num">${trackedCount}</div>
            </div>
            <div style="background: #fff; border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 10px 12px; text-align: center;">
              <div style="font-size: 11px; color: var(--text-muted); font-weight: 600;">Phiếu nhập</div>
              <div style="font-size: 18px; font-weight: 800; color: var(--text-primary);" class="tabular-num">${activeReceipts.length}</div>
            </div>
            <div style="background: #fff; border: 1px solid var(--border-color); border-radius: var(--radius-sm); padding: 10px 12px; text-align: center;">
              <div style="font-size: 11px; color: var(--text-muted); font-weight: 600;">Khách hàng</div>
              <div style="font-size: 18px; font-weight: 800; color: var(--accent);" class="tabular-num">${customers.length}</div>
            </div>
          </div>

          <div style="background: #ecfdf5; border: 1px solid #d1fae5; border-radius: var(--radius-sm); padding: 10px 14px; font-size: 12px; color: #047857; line-height: 1.55;">
            <strong>Sao lưu trọn bộ kho hàng &amp; ảnh:</strong> Để bảo vệ đầy đủ cả sổ đơn, sản phẩm, ảnh riêng và tồn kho, hãy sao chép nguyên thư mục dữ liệu ở trên (gồm <code>orders.json</code>, <code>products.json</code>, <code>customers.json</code>, <code>inventory.json</code> và <code>images/</code>) sang USB hoặc ổ đĩa dự phòng. Khi cần chuyển thư mục, dùng nút <strong>Chuyển &amp; sao chép sang thư mục mới</strong> để kiểm tra bản đích trước khi chuyển.
          </div>
        </div>

        <!-- Section 2: Excel Reports & Exports -->
        <div class="card" style="margin-bottom: 20px;">
          <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 14px;">
            <div style="color: var(--primary); display: flex;">${icons.download}</div>
            <div>
              <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary);">
                Xuất file báo cáo Excel
              </h3>
              <p style="font-size: 12px; color: var(--text-muted);">
                Xuất dữ liệu ra file mở được bằng Microsoft Excel chuẩn tiếng Việt (UTF-8 BOM không lỗi font)
              </p>
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px;">
            <div style="background: #faf8f5; border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; display: flex; flex-direction: column; justify-content: space-between;">
              <div>
                <div style="font-size: 14px; font-weight: 700; color: var(--text-primary); margin-bottom: 4px;">
                  Báo cáo Đơn hàng (${orders.length} đơn)
                </div>
                <p style="font-size: 12px; color: var(--text-muted); line-height: 1.5; margin-bottom: 12px;">
                  Xuất toàn bộ danh sách đơn hàng, khách hàng, chi tiết sản phẩm, giảm giá và thành tiền ra Excel.
                </p>
              </div>
              <button class="btn btn-secondary" id="btn-export-orders-csv" style="width: 100%;" type="button">
                Xuất đơn hàng ra Excel
              </button>
            </div>

            <div style="background: #faf8f5; border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; display: flex; flex-direction: column; justify-content: space-between;">
              <div>
                <div style="font-size: 14px; font-weight: 700; color: var(--text-primary); margin-bottom: 4px;">
                  Bảng giá Sản phẩm (${products.length} mặt hàng)
                </div>
                <p style="font-size: 12px; color: var(--text-muted); line-height: 1.5; margin-bottom: 12px;">
                  Xuất danh mục sản phẩm, nhóm hàng, đơn vị và đơn giá bán để lưu trữ hoặc in bảng giá.
                </p>
              </div>
              <button class="btn btn-secondary" id="btn-export-products-csv" style="width: 100%;" type="button">
                Xuất danh mục ra Excel
              </button>
            </div>
          </div>
        </div>

        <!-- Section 3: Orders-only JSON Backup & Restore -->
        <div class="card" style="margin-bottom: 20px;">
          <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 14px;">
            <div style="color: var(--primary); display: flex;">${icons.cash}</div>
            <div>
              <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary);">
                Sao lưu đơn hàng (JSON)
              </h3>
              <p style="font-size: 12px; color: var(--text-muted);">
                File JSON chỉ chứa danh sách đơn hàng — muốn khôi phục cả tồn kho, hãy sao lưu nguyên thư mục dữ liệu ở mục trên
              </p>
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px;">
            <!-- Backup -->
            <div style="border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; display: flex; flex-direction: column; justify-content: space-between; background: #ffffff;">
              <div>
                <div style="font-size: 14px; font-weight: 700; color: var(--text-primary); margin-bottom: 4px;">
                  Sao lưu đơn hàng
                </div>
                <p style="font-size: 12px; color: var(--text-muted); line-height: 1.5; margin-bottom: 12px;">
                  Xuất toàn bộ danh sách đơn hàng ra một file JSON riêng để lưu trữ nhanh hoặc gửi đối chiếu.
                </p>
              </div>
              <button class="btn btn-secondary" id="btn-backup-json" style="width: 100%;" type="button">
                Tạo bản sao lưu đơn hàng
              </button>
            </div>

            <!-- Restore with Inventory Guard -->
            <div style="border: 1px dashed ${isInventoryActive ? 'var(--border-color)' : '#d97706'}; background: ${isInventoryActive ? 'var(--bg-surface-muted)' : '#fffbeb'}; border-radius: var(--radius-md); padding: 14px; display: flex; flex-direction: column; justify-content: space-between;">
              <div>
                <div style="font-size: 14px; font-weight: 700; color: ${isInventoryActive ? 'var(--text-primary)' : '#92400e'}; margin-bottom: 4px;">
                  Phục hồi đơn hàng từ JSON
                </div>
                <p style="font-size: 12px; color: ${isInventoryActive ? 'var(--text-secondary)' : '#78350f'}; line-height: 1.5; margin-bottom: 12px;">
                  ${
                    isInventoryActive
                      ? 'Đang khóa ghi đè đơn hàng từ file JSON chỉ chứa đơn vì thư mục hiện tại đang theo dõi kho hàng. Để xem hoặc phục hồi bản JSON cũ, hãy dùng <strong>Mở thư mục dữ liệu khác</strong> (chọn một thư mục trống riêng) rồi nạp file tại đó.'
                      : 'Nạp lại đơn hàng từ file sao lưu đơn hàng trước đó. Hệ thống sẽ <strong>tự động tạo bản sao lưu an toàn</strong> dữ liệu hiện tại trước khi phục hồi.'
                  }
                </p>
              </div>
              <button class="btn ${isInventoryActive ? 'btn-secondary' : 'btn-primary'}" id="btn-restore-json" style="width: 100%;" type="button" ${isInventoryActive ? 'disabled' : ''}>
                ${isInventoryActive ? 'Đang khóa khi bật theo dõi kho' : 'Chọn file phục hồi đơn hàng'}
              </button>
            </div>
          </div>
        </div>

        <!-- Section 4: App Version & Updates -->
        <div class="card">
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;">
            <div style="display: flex; align-items: center; gap: 12px;">
              <div class="brand-icon" style="width: 38px; height: 38px;">
                ${icons.bakery}
              </div>
              <div>
                <div style="font-size: 15px; font-weight: 700; color: var(--text-primary);">
                  MunKek - Sổ Bán Hàng Offline
                </div>
                <div style="font-size: 12px; color: var(--text-muted);">
                  Phiên bản v${version} (Windows Offline)
                </div>
              </div>
            </div>

            <button class="btn btn-secondary" id="btn-check-update" type="button">
              Kiểm tra bản cập nhật mới
            </button>
          </div>
        </div>
      </div>
    `;

    this.attachEvents();
  }

  private async reloadAllServices(): Promise<void> {
    await Promise.all([
      productService.init(),
      orderService.init(),
      customerService.init(true),
      inventoryService.init(true),
    ]);
  }

  private attachEvents(): void {
    // Migrate & copy entire folder (orders, products, customers, inventory, images/)
    this.container.querySelector('#btn-migrate-data-folder')?.addEventListener('click', async () => {
      try {
        const currentDir = storageService.getDataFolderPath();
        const targetDir = await storageService.selectFolderDialog('Chọn thư mục đích để sao chép và chuyển dữ liệu MunKek');
        if (!targetDir) return;

        const confirmed = await showConfirmModal({
          title: 'Xác nhận chuyển thư mục dữ liệu',
          message: `MunKek sẽ sao chép đồng bộ đơn hàng, sản phẩm, khách hàng, kho hàng (inventory.json) và thư mục ảnh (images/) từ "${escapeHtml(currentDir)}" sang "${escapeHtml(targetDir)}", kiểm tra tính hợp lệ rồi chuyển sang thư mục mới.`,
          confirmText: 'Sao chép & Chuyển',
          cancelText: 'Hủy',
        });
        if (!confirmed) return;

        const res = await storageService.migrateData(currentDir, targetDir);
        if (res.success) {
          await this.reloadAllServices();
          toast.show(
            'Đã chuyển thư mục dữ liệu',
            `Đã đồng bộ ${res.copiedFiles.length} tệp dữ liệu và ${res.copiedImages} ảnh sang "${targetDir}".`,
            'success'
          );
          await this.render();
        }
      } catch (err) {
        toast.show('Không thể chuyển thư mục', err instanceof Error ? err.message : String(err), 'error');
      }
    });

    // Open another existing/empty data folder (verifies contents first)
    this.container.querySelector('#btn-pick-data-folder')?.addEventListener('click', async () => {
      try {
        const selected = await storageService.selectFolderDialog('Chọn thư mục dữ liệu MunKek để mở');
        if (!selected) return;

        await storageService.verifyDataFolderContents(selected);
        await storageService.setupDataFolder(selected);
        await this.reloadAllServices();
        toast.show('Đã chuyển thư mục', `Đang mở thư mục dữ liệu: ${selected}`, 'success');
        await this.render();
      } catch (err) {
        toast.show('Không thể mở thư mục', err instanceof Error ? err.message : String(err), 'error');
      }
    });

    // Export Orders CSV
    this.container.querySelector('#btn-export-orders-csv')?.addEventListener('click', async () => {
      const btn = this.container.querySelector('#btn-export-orders-csv') as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = 'Đang xuất Excel...';

      const res = await backupService.exportCsv();
      btn.disabled = false;
      btn.textContent = 'Xuất đơn hàng ra Excel';

      toast.show(res.success ? 'Thành công' : 'Thông báo', res.message, res.success ? 'success' : 'info');
    });

    // Export Products CSV
    this.container.querySelector('#btn-export-products-csv')?.addEventListener('click', async () => {
      const btn = this.container.querySelector('#btn-export-products-csv') as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = 'Đang xuất danh mục...';

      const res = await backupService.exportProductsCsv();
      btn.disabled = false;
      btn.textContent = 'Xuất danh mục ra Excel';

      toast.show(res.success ? 'Thành công' : 'Thông báo', res.message, res.success ? 'success' : 'info');
    });

    // Backup Orders JSON
    this.container.querySelector('#btn-backup-json')?.addEventListener('click', async () => {
      const btn = this.container.querySelector('#btn-backup-json') as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = 'Đang sao lưu...';

      const res = await backupService.backupJson();
      btn.disabled = false;
      btn.textContent = 'Tạo bản sao lưu đơn hàng';

      toast.show(res.success ? 'Thành công' : 'Thông báo', res.message, res.success ? 'success' : 'info');
    });

    // Restore Orders JSON
    this.container.querySelector('#btn-restore-json')?.addEventListener('click', async () => {
      if (inventoryService.hasInventoryData()) {
        toast.show(
          'Đang khóa phục hồi đơn lẻ',
          'Hãy mở một thư mục dữ liệu riêng để phục hồi file JSON chỉ chứa đơn hàng.',
          'warning'
        );
        return;
      }

      const confirmed = await showConfirmModal({
        title: 'Xác nhận phục hồi đơn hàng',
        message: 'Hệ thống sẽ nạp danh sách đơn từ file JSON sao lưu. Trước khi thay thế, MunKek sẽ tự động tạo một bản sao lưu an toàn trong thư mục backups. Bạn có muốn tiếp tục?',
        confirmText: 'Chọn file để phục hồi',
        cancelText: 'Hủy bỏ',
        isDanger: false,
      });

      if (!confirmed) return;

      const res = await backupService.pickAndRestoreJson();
      if (res.success) {
        toast.show('Thành công', res.message, 'success');
        await this.render();
      } else {
        toast.show('Thông báo', res.message, 'warning');
      }
    });

    // Check updates
    this.container.querySelector('#btn-check-update')?.addEventListener('click', async () => {
      const btn = this.container.querySelector('#btn-check-update') as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = 'Đang kiểm tra...';

      try {
        const res = await updateService.checkForUpdates(false);
        btn.disabled = false;
        btn.textContent = 'Kiểm tra bản cập nhật mới';

        if (res.status === 'AVAILABLE') {
          showUpdateDialog(res.info);
        } else if (res.status === 'UP_TO_DATE') {
          toast.show('Đang là bản mới nhất', 'Bạn đang sử dụng phiên bản MunKek mới nhất.', 'info');
        } else {
          toast.show('Thông báo', res.message, 'info');
        }
      } catch {
        btn.disabled = false;
        btn.textContent = 'Kiểm tra bản cập nhật mới';
        toast.show('Thông báo', 'Không thể kiểm tra cập nhật (offline).', 'info');
      }
    });
  }
}
