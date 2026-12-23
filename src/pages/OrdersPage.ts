import { orderService, type FilterOptions } from '../services/orderService.ts';
import {
  type Order,
  getDisplayCustomerName,
  getOrderPaymentSummary,
  isUnnamedCustomer,
} from '../models/Order.ts';
import {
  formatCurrency,
  formatDateGroupHeading,
  formatSoldDateTime,
  escapeHtml,
  getTodayString,
} from '../utils/formatters.ts';
import { showOrderDetailsModal } from '../components/OrderDetailsModal.ts';
import { showConfirmModal } from '../components/ConfirmModal.ts';
import { toast } from '../components/Toast.ts';
import { icons } from '../utils/icons.ts';

export class OrdersPage {
  private container: HTMLElement;
  private onNavigate: (page: string, param?: string) => void;

  private currentFilters: FilterOptions = {
    searchQuery: '',
    startDate: '',
    endDate: '',
    sortBy: 'newest',
  };

  private activePeriodQuick: 'all' | 'today' | '7days' | 'month' | 'custom' = 'all';

  constructor(
    container: HTMLElement,
    onNavigate: (page: string, param?: string) => void,
    initialPeriodParam?: string
  ) {
    this.container = container;
    this.onNavigate = onNavigate;
    if (initialPeriodParam && initialPeriodParam.startsWith('range:')) {
      const parts = initialPeriodParam.slice('range:'.length).split('|');
      const start = (parts[0] || '').trim();
      const end = (parts[1] || '').trim();
      if (start || end) {
        this.currentFilters.startDate = start;
        this.currentFilters.endDate = end;
        this.activePeriodQuick = 'custom';
      }
    }
  }

  public async render(): Promise<void> {
    await orderService.getAllOrders();
    this.renderLayout();
    this.applyFiltersAndRenderList();
  }

  private renderLayout(): void {
    this.container.innerHTML = `
      <div class="orders-ledger-page">
        <!-- Filter & Search Toolbar -->
        <div class="filter-bar orders-filter-bar">
          <div class="search-input-wrap orders-search-wrap">
            <span class="search-icon">${icons.search}</span>
            <input
              type="text"
              id="orders-search-input"
              class="form-control"
              placeholder="Tìm mã đơn, tên khách, SĐT, sản phẩm, nhóm hàng (không dấu)..."
              value="${escapeHtml(this.currentFilters.searchQuery || '')}"
              autocomplete="off"
            />
          </div>

          <div class="orders-quick-filters" role="group" aria-label="Lọc nhanh theo ngày">
            <button type="button" class="btn btn-secondary btn-sm quick-filter-btn ${this.activePeriodQuick === 'all' ? 'active' : ''}" data-p="all">
              Tất cả
            </button>
            <button type="button" class="btn btn-secondary btn-sm quick-filter-btn ${this.activePeriodQuick === 'today' ? 'active' : ''}" data-p="today">
              Hôm nay
            </button>
            <button type="button" class="btn btn-secondary btn-sm quick-filter-btn ${this.activePeriodQuick === '7days' ? 'active' : ''}" data-p="7days">
              7 ngày
            </button>
            <button type="button" class="btn btn-secondary btn-sm quick-filter-btn ${this.activePeriodQuick === 'month' ? 'active' : ''}" data-p="month">
              Tháng này
            </button>
          </div>

          <div class="orders-date-range">
            <input
              type="date"
              id="orders-filter-start"
              class="form-control form-control-sm"
              value="${escapeHtml(this.currentFilters.startDate || '')}"
              title="Từ ngày bán"
              aria-label="Từ ngày bán"
            />
            <span class="date-sep">–</span>
            <input
              type="date"
              id="orders-filter-end"
              class="form-control form-control-sm"
              value="${escapeHtml(this.currentFilters.endDate || '')}"
              title="Đến ngày bán"
              aria-label="Đến ngày bán"
            />
          </div>

          <select id="orders-filter-sort" class="filter-select orders-sort-select" aria-label="Sắp xếp đơn hàng">
            <option value="newest" ${this.currentFilters.sortBy === 'newest' ? 'selected' : ''}>Mới nhất trước</option>
            <option value="oldest" ${this.currentFilters.sortBy === 'oldest' ? 'selected' : ''}>Cũ nhất trước</option>
            <option value="total-desc" ${this.currentFilters.sortBy === 'total-desc' ? 'selected' : ''}>Giá trị cao nhất</option>
            <option value="total-asc" ${this.currentFilters.sortBy === 'total-asc' ? 'selected' : ''}>Giá trị thấp nhất</option>
          </select>

          <button type="button" class="btn btn-secondary btn-sm" id="orders-btn-reset-filters" title="Xóa bộ lọc">
            ${icons.refresh} <span>Đặt lại</span>
          </button>
        </div>

        <!-- Summary Strip -->
        <div id="orders-summary-strip" class="orders-summary-strip"></div>

        <!-- Grouped Ledger Container -->
        <div id="orders-table-wrapper"></div>
      </div>
    `;

    this.attachToolbarEvents();
  }

  private attachToolbarEvents(): void {
    const searchInput = this.container.querySelector('#orders-search-input') as HTMLInputElement;
    const startInput = this.container.querySelector('#orders-filter-start') as HTMLInputElement;
    const endInput = this.container.querySelector('#orders-filter-end') as HTMLInputElement;
    const sortSelect = this.container.querySelector('#orders-filter-sort') as HTMLSelectElement;
    const resetBtn = this.container.querySelector('#orders-btn-reset-filters');

    searchInput?.addEventListener('input', () => {
      this.currentFilters.searchQuery = searchInput.value;
      this.applyFiltersAndRenderList();
    });

    const syncCustomDates = () => {
      this.currentFilters.startDate = startInput?.value || '';
      this.currentFilters.endDate = endInput?.value || '';
      this.activePeriodQuick = this.currentFilters.startDate || this.currentFilters.endDate ? 'custom' : 'all';
      this.container.querySelectorAll('.quick-filter-btn').forEach((b) => {
        const p = b.getAttribute('data-p');
        b.classList.toggle('active', p === this.activePeriodQuick);
      });
      this.applyFiltersAndRenderList();
    };

    startInput?.addEventListener('change', syncCustomDates);
    endInput?.addEventListener('change', syncCustomDates);

    sortSelect?.addEventListener('change', () => {
      this.currentFilters.sortBy = sortSelect.value as 'newest' | 'oldest' | 'total-desc' | 'total-asc';
      this.applyFiltersAndRenderList();
    });

    this.container.querySelectorAll('.quick-filter-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const p = (e.currentTarget as HTMLElement).getAttribute('data-p') as 'all' | 'today' | '7days' | 'month';
        this.activePeriodQuick = p;

        this.container.querySelectorAll('.quick-filter-btn').forEach((b) => b.classList.remove('active'));
        (e.currentTarget as HTMLElement).classList.add('active');

        const today = getTodayString();
        if (p === 'today') {
          this.currentFilters.startDate = today;
          this.currentFilters.endDate = today;
        } else if (p === '7days') {
          const d = new Date();
          d.setDate(d.getDate() - 6);
          const y = d.getFullYear();
          const m = String(d.getMonth() + 1).padStart(2, '0');
          const day = String(d.getDate()).padStart(2, '0');
          this.currentFilters.startDate = `${y}-${m}-${day}`;
          this.currentFilters.endDate = today;
        } else if (p === 'month') {
          const now = new Date();
          const y = now.getFullYear();
          const m = String(now.getMonth() + 1).padStart(2, '0');
          this.currentFilters.startDate = `${y}-${m}-01`;
          this.currentFilters.endDate = today;
        } else {
          this.currentFilters.startDate = '';
          this.currentFilters.endDate = '';
        }

        if (startInput) startInput.value = this.currentFilters.startDate || '';
        if (endInput) endInput.value = this.currentFilters.endDate || '';
        this.applyFiltersAndRenderList();
      });
    });

    resetBtn?.addEventListener('click', () => {
      this.currentFilters = {
        searchQuery: '',
        startDate: '',
        endDate: '',
        sortBy: 'newest',
      };
      this.activePeriodQuick = 'all';
      if (searchInput) searchInput.value = '';
      if (startInput) startInput.value = '';
      if (endInput) endInput.value = '';
      if (sortSelect) sortSelect.value = 'newest';
      this.container.querySelectorAll('.quick-filter-btn').forEach((b) => b.classList.remove('active'));
      this.container.querySelector('.quick-filter-btn[data-p="all"]')?.classList.add('active');
      this.applyFiltersAndRenderList();
    });
  }

  private applyFiltersAndRenderList(): void {
    const tableWrapper = this.container.querySelector('#orders-table-wrapper');
    const summaryStrip = this.container.querySelector('#orders-summary-strip');
    if (!tableWrapper) return;

    const filtered = orderService.filterOrders(this.currentFilters);
    const activeOrders = filtered.filter((o) => o.status !== 'cancelled');
    const totalRevenue = activeOrders.reduce((sum, o) => sum + (o.finalTotal ?? o.total ?? 0), 0);
    const totalItems = activeOrders.reduce((sum, o) => {
      const items = o.items || [];
      return sum + (items.length > 0 ? items.reduce((s, it) => s + (it.quantity || 1), 0) : o.quantity || 1);
    }, 0);

    if (summaryStrip) {
      summaryStrip.innerHTML = `
        <div class="orders-summary-left">
          <span><strong>${filtered.length}</strong> đơn hàng</span>
          <span class="dot-sep">•</span>
          <span><strong>${totalItems}</strong> sản phẩm</span>
        </div>
        <div class="orders-summary-right">
          <span>Tổng giá trị:</span>
          <strong class="tabular-num">${formatCurrency(totalRevenue)}</strong>
        </div>
      `;
    }

    if (filtered.length === 0) {
      const hasFilters = Boolean(
        this.currentFilters.searchQuery?.trim() || this.currentFilters.startDate || this.currentFilters.endDate
      );
      tableWrapper.innerHTML = `
        <div class="card empty-state">
          <div class="empty-state-icon">${icons.orders}</div>
          <div class="empty-state-title">
            ${hasFilters ? 'Không tìm thấy đơn hàng nào khớp bộ lọc' : 'Chưa có đơn hàng nào được ghi nhận'}
          </div>
          <p class="empty-state-desc">
            ${
              hasFilters
                ? 'Thử xóa từ khóa, mở rộng khoảng ngày bán hoặc xem lại toàn bộ sổ đơn.'
                : 'Bắt đầu ghi đơn đầu tiên trên màn hình Tạo đơn.'
            }
          </p>
          <div style="display: flex; gap: 10px; justify-content: center;">
            ${
              hasFilters
                ? `<button type="button" class="btn btn-secondary" id="btn-empty-reset">Xem tất cả đơn</button>`
                : ''
            }
            <button type="button" class="btn btn-primary" id="btn-empty-add-order">
              ${icons.plus} <span>Tạo đơn mới</span>
            </button>
          </div>
        </div>
      `;

      tableWrapper.querySelector('#btn-empty-reset')?.addEventListener('click', () => {
        this.currentFilters = {
          searchQuery: '',
          startDate: '',
          endDate: '',
          sortBy: 'newest',
        };
        this.activePeriodQuick = 'all';
        this.render();
      });

      tableWrapper.querySelector('#btn-empty-add-order')?.addEventListener('click', () => {
        this.onNavigate('pos');
      });
      return;
    }

    const shouldGroupByDate =
      this.currentFilters.sortBy === 'newest' || this.currentFilters.sortBy === 'oldest';

    if (shouldGroupByDate) {
      const groups = this.groupOrdersByDate(filtered);
      tableWrapper.innerHTML = groups
        .map((group) => {
          const dayTotal = group.orders
            .filter((o) => o.status !== 'cancelled')
            .reduce((sum, o) => sum + (o.finalTotal ?? o.total ?? 0), 0);

          return `
            <section class="ledger-day-group">
              <div class="ledger-day-header">
                <div class="ledger-day-title">${escapeHtml(formatDateGroupHeading(group.date))}</div>
                <div class="ledger-day-stats">
                  <span>${group.orders.length} đơn</span>
                  <span class="dot-sep">•</span>
                  <strong class="tabular-num">${formatCurrency(dayTotal)}</strong>
                </div>
              </div>
              ${this.renderOrdersTable(group.orders)}
            </section>
          `;
        })
        .join('');
    } else {
      tableWrapper.innerHTML = `<section class="ledger-day-group">${this.renderOrdersTable(filtered)}</section>`;
    }

    this.attachTableActionEvents(tableWrapper);
  }

  private groupOrdersByDate(orders: Order[]): Array<{ date: string; orders: Order[] }> {
    const map = new Map<string, Order[]>();
    for (const o of orders) {
      const key = o.orderDate || 'unknown';
      const arr = map.get(key);
      if (arr) arr.push(o);
      else map.set(key, [o]);
    }
    return Array.from(map.entries()).map(([date, list]) => ({ date, orders: list }));
  }

  private renderOrdersTable(orders: Order[]): string {
    return `
      <div class="table-container ledger-table-wrap">
        <table class="data-table orders-table">
          <thead>
            <tr>
              <th style="width: 118px;">Thời gian / Mã</th>
              <th style="width: 185px;">Khách hàng</th>
              <th>Sản phẩm & Số lượng</th>
              <th class="col-num" style="width: 142px;">Tổng tiền</th>
              <th class="col-actions" style="width: 148px;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${orders.map((order) => this.renderTableRow(order)).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  private renderTableRow(order: Order): string {
    const items = order.items || [];
    const totalQty = items.length > 0 ? items.reduce((sum, it) => sum + (it.quantity || 1), 0) : order.quantity || 1;
    const itemsSummary =
      items.length > 0
        ? items
            .map((it) => {
              const unitStr = it.unit ? ` ${it.unit}` : '';
              return `${it.quantity}${unitStr} ${it.productName}`;
            })
            .join(', ')
        : order.productName || 'Sản phẩm';

    const discountAmount = order.discountAmount || 0;
    const finalTotal = order.finalTotal ?? order.total;
    const payment = getOrderPaymentSummary(order);
    const soldInfo = formatSoldDateTime(order.soldAt, order.orderDate);
    const displayCustomer = getDisplayCustomerName(order.customer?.name || order.customerName);
    const unnamed = isUnnamedCustomer(order.customer?.name || order.customerName);
    const phone = order.customer?.phone || order.phone;
    const isCancelled = order.status === 'cancelled';

    return `
      <tr class="order-table-row ${isCancelled ? 'is-cancelled' : ''}" data-order-id="${escapeHtml(order.id)}">
        <td class="col-time-code">
          <div class="order-time-label ${soldInfo.hasTime ? '' : 'is-missing-time'}" title="${escapeHtml(soldInfo.fullLabel)}">
            ${escapeHtml(soldInfo.hasTime ? soldInfo.timeLabel : soldInfo.dateLabel)}
          </div>
          <div class="order-code-pill">${escapeHtml(order.id)}</div>
          ${!soldInfo.hasTime ? `<div class="order-time-sub">Chưa ghi giờ</div>` : ''}
        </td>

        <td>
          <div class="order-customer-name ${unnamed ? 'is-unnamed' : ''}">
            ${escapeHtml(displayCustomer)}
          </div>
          ${phone ? `<div class="cell-sub-meta">${escapeHtml(phone)}</div>` : ''}
        </td>

        <td class="col-items">
          <div class="order-items-summary" title="${escapeHtml(itemsSummary)}">
            ${escapeHtml(itemsSummary)}
          </div>
          <div class="cell-sub-meta">
            <span>Tổng SL: <strong>${totalQty}</strong></span>
            ${order.note ? `<span> • ${escapeHtml(order.note)}</span>` : ''}
          </div>
        </td>

        <td class="col-num">
          <div class="order-total-amount tabular-num">${formatCurrency(finalTotal)}</div>
          ${
            discountAmount > 0
              ? `<div class="order-discount-sub tabular-num">Giảm -${formatCurrency(discountAmount)}</div>`
              : ''
          }
          ${
            payment.hasRecordedDeposit && payment.remaining !== null && payment.remaining > 0 && !isCancelled
              ? `<div class="order-remaining-sub tabular-num">Cọc: ${formatCurrency(payment.recordedDeposit)} • Còn: ${formatCurrency(payment.remaining)}</div>`
              : ''
          }
          ${isCancelled ? `<div class="order-cancelled-sub">Đã hủy</div>` : ''}
        </td>

        <td class="col-actions" onclick="event.stopPropagation();">
          <div class="row-actions">
            <button type="button" class="btn btn-secondary btn-sm btn-order-view" data-id="${escapeHtml(order.id)}" title="Xem chi tiết">
              Xem
            </button>
            <button type="button" class="btn btn-secondary btn-sm btn-order-edit" data-id="${escapeHtml(order.id)}" title="Chỉnh sửa đơn">
              Sửa
            </button>
            <button type="button" class="btn btn-secondary btn-sm btn-icon-danger btn-order-delete" data-id="${escapeHtml(order.id)}" title="Xóa đơn" aria-label="Xóa đơn ${escapeHtml(order.id)}">
              ${icons.trash}
            </button>
          </div>
        </td>
      </tr>
    `;
  }

  private attachTableActionEvents(container: Element): void {
    container.querySelectorAll('.order-table-row').forEach((row) => {
      row.addEventListener('click', async () => {
        const id = row.getAttribute('data-order-id');
        if (!id) return;
        const order = await orderService.getOrderById(id);
        if (order) {
          showOrderDetailsModal(order, (editId) => this.onNavigate('edit-order', editId));
        }
      });
    });

    container.querySelectorAll('.btn-order-view').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = (btn as HTMLElement).getAttribute('data-id');
        if (!id) return;
        const order = await orderService.getOrderById(id);
        if (order) {
          showOrderDetailsModal(order, (editId) => this.onNavigate('edit-order', editId));
        }
      });
    });

    container.querySelectorAll('.btn-order-edit').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = (btn as HTMLElement).getAttribute('data-id');
        if (id) {
          this.onNavigate('edit-order', id);
        }
      });
    });

    container.querySelectorAll('.btn-order-delete').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = (btn as HTMLElement).getAttribute('data-id');
        if (!id) return;

        const order = await orderService.getOrderById(id);
        const customerName = getDisplayCustomerName(order?.customer?.name || order?.customerName);

        const confirmed = await showConfirmModal({
          title: `Xác nhận xóa đơn ${id}`,
          message: `Bạn có chắc muốn xóa đơn hàng ${id} (${customerName})? Hành động này sẽ xóa đơn khỏi sổ bán hàng và cập nhật lại thống kê.`,
          confirmText: 'Xóa đơn hàng',
          cancelText: 'Giữ lại',
          isDanger: true,
        });

        if (confirmed) {
          await orderService.deleteOrder(id);
          toast.show('Đã xóa', `Đã xóa đơn hàng ${id}.`, 'info');
          this.applyFiltersAndRenderList();
        }
      });
    });
  }
}
