import {
  analyticsService,
  type AnalyticsPeriod,
  type AnalyticsReport,
  type CategoryAnalyticsRow,
  type ProductAnalyticsRow,
  type TrendBucket,
} from '../services/analyticsService.ts';
import { backupService } from '../services/backupService.ts';
import { formatCurrency, escapeHtml } from '../utils/formatters.ts';
import { toast } from '../components/Toast.ts';
import { icons } from '../utils/icons.ts';

type TrendMetric = 'revenue' | 'orders';

export class AnalyticsPage {
  private container: HTMLElement;
  private onNavigate: (page: string, param?: string) => void;

  private currentPeriod: AnalyticsPeriod = 'month';
  private customStartDate = '';
  private customEndDate = '';
  private trendMetric: TrendMetric = 'revenue';
  private showTrendTable = false;
  private showAllProducts = false;

  private report: AnalyticsReport | null = null;

  constructor(container: HTMLElement, onNavigate: (page: string, param?: string) => void) {
    this.container = container;
    this.onNavigate = onNavigate;
  }

  public async render(): Promise<void> {
    this.renderSkeleton();

    try {
      this.report = await analyticsService.generateReport(
        this.currentPeriod,
        this.customStartDate,
        this.customEndDate
      );
    } catch (err) {
      console.error('Lỗi khi tính toán báo cáo thống kê:', err);
      toast.show('Lỗi', 'Không thể tạo báo cáo thống kê.', 'error');
    }

    this.renderFullView();
  }

  private renderSkeleton(): void {
    this.container.innerHTML = `
      <div class="analytics-page">
        <div class="card empty-state">
          <div class="empty-state-title">Đang tổng hợp số liệu...</div>
          <p class="empty-state-desc">Đang đối chiếu đơn hàng theo kỳ báo cáo.</p>
        </div>
      </div>
    `;
  }

  private renderFullView(): void {
    if (!this.report) return;

    const r = this.report;
    const o = r.overview;
    const isEmpty = !r.isInvalidRange && o.totalOrders === 0;

    this.container.innerHTML = `
      <div class="analytics-page">
        <!-- Unified Carbon-style Period & Action Toolbar (Single Page Title lives in Top Bar) -->
        <div class="filter-bar analytics-toolbar">
          <div class="analytics-period-bar" role="tablist" aria-label="Chọn kỳ thống kê">
            ${this.renderPeriodTab('today', 'Hôm nay')}
            ${this.renderPeriodTab('7days', '7 ngày qua')}
            ${this.renderPeriodTab('month', 'Tháng này')}
            ${this.renderPeriodTab('last_month', 'Tháng trước')}
            ${this.renderPeriodTab('year', 'Năm nay')}
            ${this.renderPeriodTab('all', 'Toàn bộ')}
            ${this.renderPeriodTab('custom', 'Tùy chọn')}
          </div>

          <div class="analytics-toolbar-actions">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              id="btn-view-period-orders"
              ${r.isInvalidRange ? 'disabled' : ''}
              title="Mở Sổ đơn hàng theo đúng kỳ đang xem"
            >
              ${icons.orders} <span>Xem đơn trong kỳ</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              id="btn-export-period-csv"
              ${r.isInvalidRange || o.totalOrders === 0 ? 'disabled' : ''}
              title="Xuất đúng các đơn hàng trong kỳ hiện tại ra file CSV/Excel"
            >
              ${icons.download} <span>Xuất đơn trong kỳ (CSV)</span>
            </button>
          </div>
        </div>

        <!-- Custom Date Range Picker -->
        <div
          class="analytics-custom-date-bar"
          id="analytics-custom-date-bar"
          style="${this.currentPeriod === 'custom' ? 'display: flex;' : 'display: none;'}"
        >
          <label for="analytics-custom-start" class="filter-inline-label">Từ ngày:</label>
          <input
            type="date"
            id="analytics-custom-start"
            class="form-control form-control-sm"
            style="width: 142px;"
            value="${escapeHtml(this.customStartDate)}"
          />
          <label for="analytics-custom-end" class="filter-inline-label" style="margin-left: 6px;">Đến ngày:</label>
          <input
            type="date"
            id="analytics-custom-end"
            class="form-control form-control-sm"
            style="width: 142px;"
            value="${escapeHtml(this.customEndDate)}"
          />
          <button type="button" class="btn btn-primary btn-sm" id="analytics-custom-apply">
            Áp dụng
          </button>
        </div>

        <!-- Active Range Strip -->
        <div class="analytics-range-strip">
          <span>
            Phạm vi báo cáo: <strong>${escapeHtml(r.periodLabel)}</strong>
            <span class="range-dates">(${escapeHtml(r.dateRangeDisplay)})</span>
          </span>
          <span class="range-note">Tính cả hai đầu ngày • Loại trừ đơn đã hủy</span>
        </div>

        ${
          r.isInvalidRange
            ? this.renderInvalidRangeState(r.rangeError || 'Khoảng ngày không hợp lệ.')
            : isEmpty
              ? this.renderEmptyPeriodState(r)
              : this.renderPopulatedReport(r)
        }
      </div>
    `;

    this.attachEvents();
  }

  private renderPeriodTab(period: AnalyticsPeriod, label: string): string {
    const active = this.currentPeriod === period;
    return `
      <button
        type="button"
        role="tab"
        aria-selected="${active}"
        class="period-btn ${active ? 'active' : ''}"
        data-period="${period}"
      >
        ${label}
      </button>
    `;
  }

  private renderInvalidRangeState(errorMessage: string): string {
    return `
      <div class="card empty-state analytics-error-card" role="alert">
        <div class="empty-state-title" style="color: var(--danger);">Khoảng ngày không hợp lệ</div>
        <p class="empty-state-desc">${escapeHtml(errorMessage)}</p>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-reset-to-all">
          Xem toàn bộ dữ liệu
        </button>
      </div>
    `;
  }

  private renderEmptyPeriodState(r: AnalyticsReport): string {
    return `
      <div class="card empty-state">
        <div class="empty-state-icon">${icons.dashboard}</div>
        <div class="empty-state-title">Chưa có đơn hàng nào trong kỳ</div>
        <p class="empty-state-desc">
          Không có đơn hợp lệ nào trong khoảng <strong>${escapeHtml(r.dateRangeDisplay)}</strong>.
        </p>
        <div style="display: flex; gap: 10px; justify-content: center; flex-wrap: wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="btn-empty-view-all">
            Xem toàn bộ
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-empty-create-order">
            ${icons.plus} <span>Tạo đơn mới</span>
          </button>
        </div>
      </div>
    `;
  }

  private renderPopulatedReport(r: AnalyticsReport): string {
    const o = r.overview;
    const p = r.products;
    const f = r.finance;
    const unitSummary = this.formatUnitSummary(o.quantityByUnit, o.totalItemsSold);

    const revComparisonHtml =
      r.comparison && r.comparison.revenueChangePercent !== null
        ? `<span class="kpi-delta ${r.comparison.revenueChangePercent >= 0 ? 'is-up' : 'is-down'}">
             ${r.comparison.revenueChangePercent >= 0 ? '+' : ''}${r.comparison.revenueChangePercent}% so với ${escapeHtml(r.comparison.previousRangeLabel)}
           </span>`
        : '';

    const hasSecondaryNotes = o.ordersWithDepositCount > 0 || (f.hasCostData && f.estimatedGrossProfit !== null);

    return `
      <!-- 1. Three Core Reconcilable KPIs -->
      <section class="analytics-kpi-3" aria-label="Chỉ số bán hàng chính">
        <div class="kpi-card kpi-card-primary">
          <div class="kpi-label">Giá trị đơn sau giảm</div>
          <div class="kpi-value tabular-num">${formatCurrency(o.totalNetOrderValue)}</div>
          <div class="kpi-meta">
            ${
              o.totalDiscountAmount > 0
                ? `Tạm tính ${formatCurrency(o.totalGrossValue)} • Giảm ${formatCurrency(o.totalDiscountAmount)}`
                : 'Không có khoản giảm giá trong kỳ'
            }
          </div>
          ${revComparisonHtml ? `<div class="kpi-delta-row">${revComparisonHtml}</div>` : ''}
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Số đơn đã ghi</div>
          <div class="kpi-value tabular-num">${o.totalOrders} <span class="kpi-unit">đơn</span></div>
          <div class="kpi-meta">
            Số lượng bán: <strong>${escapeHtml(unitSummary)}</strong>
          </div>
          <div class="kpi-link-row">
            <button type="button" class="link-btn-sm" id="btn-kpi-open-orders">
              Đối chiếu ${o.totalOrders} đơn trong kỳ →
            </button>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Trung bình mỗi đơn</div>
          <div class="kpi-value tabular-num">${o.avgOrderValue !== null ? formatCurrency(o.avgOrderValue) : '—'}</div>
          <div class="kpi-meta">
            Trung bình <strong>${o.avgItemsPerOrder}</strong> sản phẩm / đơn
            ${o.totalKnownCustomers > 0 ? ` • ${o.totalKnownCustomers} khách có tên` : ''}
          </div>
        </div>
      </section>

      <!-- 2. Sales Trend Bar Chart (Zero Baseline + Accessible Data Table) -->
      <section class="card analytics-panel" aria-label="Xu hướng bán hàng theo thời gian">
        <div class="panel-header">
          <div>
            <h3 class="panel-title">Xu hướng bán hàng (${escapeHtml(r.trendSeries.granularityLabel)})</h3>
            <p class="panel-subtitle">
              ${
                this.trendMetric === 'revenue'
                  ? 'Giá trị đơn sau giảm (VNĐ) theo từng mốc thời gian — trục gốc từ 0'
                  : 'Số đơn đã ghi theo từng mốc thời gian — trục gốc từ 0'
              }
            </p>
          </div>

          <div class="trend-controls">
            <div class="segmented-control" role="group" aria-label="Chọn chỉ số biểu đồ">
              <button
                type="button"
                class="seg-btn ${this.trendMetric === 'revenue' ? 'active' : ''}"
                data-trend-metric="revenue"
              >
                Giá trị đơn
              </button>
              <button
                type="button"
                class="seg-btn ${this.trendMetric === 'orders' ? 'active' : ''}"
                data-trend-metric="orders"
              >
                Số đơn
              </button>
            </div>

            <button
              type="button"
              class="btn btn-secondary btn-sm"
              id="btn-toggle-trend-table"
              aria-expanded="${this.showTrendTable}"
            >
              ${this.showTrendTable ? 'Ẩn bảng số' : 'Xem bảng số'}
            </button>
          </div>
        </div>

        <div class="panel-body">
          ${this.renderTrendChart(r.trendSeries.buckets)}
          ${this.showTrendTable ? this.renderTrendDataTable(r.trendSeries.buckets, o.totalNetOrderValue, o.totalOrders) : ''}
        </div>
      </section>

      <!-- 3. Product Breakdown Table & Category Horizontal Bar Comparison -->
      <div class="analytics-detail-grid">
        <!-- Left: Product Contribution Table (Ranked by Net Order Value) -->
        <section class="card analytics-panel" aria-label="Chi tiết theo sản phẩm">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">Đóng góp theo sản phẩm</h3>
              <p class="panel-subtitle">Xếp theo giá trị đơn sau giảm (đã phân bổ giảm giá cấp đơn)</p>
            </div>
            ${
              p.itemsByRevenue.length > 8
                ? `
              <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-all-prods">
                ${this.showAllProducts ? 'Thu gọn (Top 8)' : `Xem tất cả (${p.itemsByRevenue.length})`}
              </button>
            `
                : ''
            }
          </div>
          <div class="panel-body" style="padding: 0;">
            ${this.renderProductsTable(p.itemsByRevenue, o.totalNetOrderValue)}
          </div>
        </section>

        <!-- Right: Category Comparison (ONS Horizontal Bar Chart) -->
        <section class="card analytics-panel" aria-label="So sánh theo nhóm hàng">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">So sánh theo nhóm hàng</h3>
              <p class="panel-subtitle">So bằng giá trị sau giảm • Tách số lượng theo đúng đơn vị</p>
            </div>
          </div>
          <div class="panel-body">
            ${this.renderCategoryComparison(p.byCategory)}
          </div>
        </section>
      </div>

      <!-- 4. Secondary Notes (Truthful Recorded Deposit & Covered Gross Profit Only) -->
      ${
        hasSecondaryNotes
          ? `
        <section class="analytics-secondary-grid" aria-label="Thông tin bổ sung">
          ${
            o.ordersWithDepositCount > 0
              ? `
            <div class="card secondary-info-card">
              <div class="secondary-info-title">Tiền cọc đã ghi trong kỳ</div>
              <div class="secondary-info-value tabular-num">${formatCurrency(o.totalRecordedDeposit)}</div>
              <p class="secondary-info-note">
                Ghi nhận trên <strong>${o.ordersWithDepositCount}/${o.totalOrders}</strong> đơn có nhập cọc. Các đơn không nhập cọc không được suy diễn là đã thu đủ.
              </p>
            </div>
          `
              : ''
          }

          ${
            f.hasCostData && f.estimatedGrossProfit !== null
              ? `
            <div class="card secondary-info-card">
              <div class="secondary-info-title">Ước tính lợi nhuận gộp (phần có giá vốn)</div>
              <div class="secondary-info-value tabular-num ${f.estimatedGrossProfit < 0 ? 'is-loss' : 'is-profit'}">
                ${f.estimatedGrossProfit < 0 ? '-' : ''}${formatCurrency(Math.abs(f.estimatedGrossProfit))}
                ${f.grossMarginPercent !== null ? `<span class="secondary-margin">(${f.grossMarginPercent}%)</span>` : ''}
              </div>
              <p class="secondary-info-note">
                Phạm vi bao phủ: <strong>${f.coveredLineCount}/${f.totalLineCount}</strong> dòng sản phẩm có giá vốn lúc bán
                (Giá trị ${formatCurrency(f.coveredRevenue)} − Vốn ${formatCurrency(f.totalCost)}).
              </p>
            </div>
          `
              : ''
          }
        </section>
      `
          : ''
      }
    `;
  }

  /**
   * Render vertical column chart from zero baseline (ONS guidelines: clear 0 axis, labels, units)
   */
  private renderTrendChart(buckets: TrendBucket[]): string {
    if (!buckets || buckets.length === 0) {
      return `<div class="empty-state-desc" style="text-align: center; padding: 20px;">Chưa có dữ liệu biểu đồ.</div>`;
    }

    const isRevenue = this.trendMetric === 'revenue';
    const values = buckets.map((b) => (isRevenue ? b.revenue : b.orderCount));
    const maxVal = Math.max(...values, 1);

    // Compute clean Y-axis ticks from 0
    const yMid = Math.round(maxVal / 2);
    const fmtTick = (val: number) => {
      if (!isRevenue) return `${val} đơn`;
      if (val === 0) return '0';
      if (val >= 1000000) return `${(val / 1000000).toFixed(val % 1000000 === 0 ? 0 : 1)}tr`;
      if (val >= 1000) return `${Math.round(val / 1000)}k`;
      return `${val}`;
    };

    // Determine X-axis label thinning for dense periods (e.g. 30-31 daily bars)
    const labelStep = buckets.length > 16 ? Math.ceil(buckets.length / 10) : buckets.length > 10 ? 2 : 1;

    return `
      <div class="trend-chart-wrap" role="img" aria-label="Biểu đồ cột ${isRevenue ? 'giá trị đơn sau giảm' : 'số đơn'} theo thời gian">
        <div class="trend-y-axis" aria-hidden="true">
          <span class="tabular-num">${escapeHtml(fmtTick(maxVal))}</span>
          <span class="tabular-num">${escapeHtml(fmtTick(yMid))}</span>
          <span class="tabular-num">0</span>
        </div>

        <div class="trend-plot-area">
          <div class="trend-gridlines" aria-hidden="true">
            <div class="trend-gridline"></div>
            <div class="trend-gridline"></div>
            <div class="trend-gridline is-zero"></div>
          </div>

          <div class="trend-bars-row" style="grid-template-columns: repeat(${buckets.length}, minmax(0, 1fr));">
            ${buckets
              .map((b, idx) => {
                const val = isRevenue ? b.revenue : b.orderCount;
                const pct = maxVal > 0 ? (val / maxVal) * 100 : 0;
                const showLabel = idx === 0 || idx === buckets.length - 1 || idx % labelStep === 0;
                const tooltip = `${b.fullLabel}: ${formatCurrency(b.revenue)} (${b.orderCount} đơn)`;

                return `
                  <div class="trend-col" title="${escapeHtml(tooltip)}">
                    <div class="trend-bar-track">
                      <div
                        class="trend-bar-fill ${val === 0 ? 'is-zero-bar' : ''}"
                        style="height: ${val > 0 ? Math.max(pct, 3) : 0}%;"
                        tabindex="0"
                        aria-label="${escapeHtml(tooltip)}"
                      >
                        ${val > 0 && buckets.length <= 12 ? `<span class="trend-bar-value tabular-num">${escapeHtml(fmtTick(val))}</span>` : ''}
                      </div>
                    </div>
                    <div class="trend-x-label">${showLabel ? escapeHtml(b.label) : ''}</div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  private renderTrendDataTable(buckets: TrendBucket[], totalRevenue: number, totalOrders: number): string {
    return `
      <div class="trend-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Mốc thời gian</th>
              <th class="col-num" style="width: 110px;">Số đơn</th>
              <th class="col-num" style="width: 160px;">Giá trị sau giảm</th>
            </tr>
          </thead>
          <tbody>
            ${buckets
              .map(
                (b) => `
              <tr>
                <td>${escapeHtml(b.fullLabel)}</td>
                <td class="col-num">${b.orderCount}</td>
                <td class="col-num">${formatCurrency(b.revenue)}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
          <tfoot>
            <tr class="table-total-row">
              <td><strong>Tổng cộng</strong></td>
              <td class="col-num"><strong>${totalOrders}</strong></td>
              <td class="col-num"><strong class="money-primary">${formatCurrency(totalRevenue)}</strong></td>
            </tr>
          </tfoot>
        </table>
      </div>
    `;
  }

  private renderProductsTable(items: ProductAnalyticsRow[], totalNetValue: number): string {
    if (!items || items.length === 0) {
      return `<div class="empty-state-desc" style="padding: 20px; text-align: center;">Không có sản phẩm nào.</div>`;
    }

    const displayed = this.showAllProducts ? items : items.slice(0, 8);

    return `
      <div style="overflow-x: auto;">
        <table class="data-table analytics-products-table">
          <thead>
            <tr>
              <th>Sản phẩm</th>
              <th style="width: 116px;">Nhóm hàng</th>
              <th class="col-num" style="width: 88px;">Số lượng</th>
              <th class="col-num" style="width: 72px;">Số đơn</th>
              <th class="col-num" style="width: 138px;">Giá trị sau giảm</th>
            </tr>
          </thead>
          <tbody>
            ${displayed
              .map(
                (prod) => `
              <tr>
                <td>
                  <div class="cell-primary-title">${escapeHtml(prod.productName)}</div>
                  ${
                    prod.hasDuplicateName && prod.productId
                      ? `<div class="code-text" style="font-size: 11px;">Mã: ${escapeHtml(prod.productId)}</div>`
                      : ''
                  }
                </td>
                <td class="cell-muted">${escapeHtml(prod.category)}</td>
                <td class="col-num">${prod.quantity} ${escapeHtml(prod.unit)}</td>
                <td class="col-num">${prod.orderCount}</td>
                <td class="col-num">
                  <div class="money-primary">${formatCurrency(prod.revenue)}</div>
                  <div class="cell-sub-meta tabular-num">${prod.percent}%</div>
                </td>
              </tr>
            `
              )
              .join('')}
          </tbody>
          <tfoot>
            <tr class="table-total-row">
              <td colspan="4"><strong>Tổng khớp toàn kỳ (${items.length} dòng sản phẩm)</strong></td>
              <td class="col-num"><strong class="money-primary">${formatCurrency(totalNetValue)}</strong></td>
            </tr>
          </tfoot>
        </table>
      </div>
    `;
  }

  private renderCategoryComparison(categories: CategoryAnalyticsRow[]): string {
    if (!categories || categories.length === 0) {
      return `<div class="empty-state-desc" style="text-align: center; padding: 20px;">Chưa có dữ liệu nhóm hàng.</div>`;
    }

    const maxRev = Math.max(...categories.map((c) => c.revenue), 1);

    return `
      <div class="category-bars-list">
        ${categories
          .map((cat) => {
            const widthPct = maxRev > 0 ? Math.round((cat.revenue / maxRev) * 100) : 0;
            const unitSummary = this.formatUnitSummary(cat.quantityByUnit, cat.totalQuantity);
            return `
              <div class="category-bar-item">
                <div class="category-bar-head">
                  <div style="min-width: 0;">
                    <div class="category-bar-name">${escapeHtml(cat.category)}</div>
                    <div class="category-bar-meta">
                      ${escapeHtml(unitSummary)} • ${cat.orderCount} đơn
                    </div>
                  </div>
                  <div style="text-align: right; flex-shrink: 0;">
                    <div class="money-primary tabular-num">${formatCurrency(cat.revenue)}</div>
                    <div class="cell-sub-meta tabular-num">${cat.percent}%</div>
                  </div>
                </div>
                <div class="meter-bar-track" aria-hidden="true">
                  <div class="meter-bar-fill" style="width: ${cat.revenue > 0 ? Math.max(widthPct, 2) : 0}%;"></div>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  private formatUnitSummary(
    quantityByUnit: Array<{ unit: string; quantity: number }>,
    totalFallback: number
  ): string {
    if (!quantityByUnit || quantityByUnit.length === 0) {
      return `${totalFallback} món`;
    }
    return quantityByUnit.map((u) => `${u.quantity} ${u.unit}`).join(' • ');
  }

  private navigateToPeriodOrders(): void {
    if (!this.report || this.report.isInvalidRange) return;
    if (this.report.startDate || this.report.endDate) {
      this.onNavigate('orders', `range:${this.report.startDate || ''}|${this.report.endDate || ''}`);
    } else {
      this.onNavigate('orders');
    }
  }

  private attachEvents(): void {
    this.container.querySelectorAll('.period-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const period = (e.currentTarget as HTMLElement).getAttribute('data-period') as AnalyticsPeriod;
        if (!period) return;
        this.currentPeriod = period;
        if (period !== 'custom') {
          this.render();
        } else {
          this.container.querySelectorAll('.period-btn').forEach((b) => {
            const isSel = b === e.currentTarget;
            b.classList.toggle('active', isSel);
            b.setAttribute('aria-selected', String(isSel));
          });
          const customBar = this.container.querySelector('#analytics-custom-date-bar') as HTMLElement;
          if (customBar) customBar.style.display = 'flex';
        }
      });
    });

    this.container.querySelector('#analytics-custom-apply')?.addEventListener('click', () => {
      const startEl = this.container.querySelector('#analytics-custom-start') as HTMLInputElement;
      const endEl = this.container.querySelector('#analytics-custom-end') as HTMLInputElement;
      this.customStartDate = startEl ? startEl.value : '';
      this.customEndDate = endEl ? endEl.value : '';
      this.render();
    });

    this.container.querySelector('#btn-empty-view-all')?.addEventListener('click', () => {
      this.currentPeriod = 'all';
      this.render();
    });

    this.container.querySelector('#btn-reset-to-all')?.addEventListener('click', () => {
      this.currentPeriod = 'all';
      this.customStartDate = '';
      this.customEndDate = '';
      this.render();
    });

    this.container.querySelector('#btn-empty-create-order')?.addEventListener('click', () => {
      this.onNavigate('pos');
    });

    this.container.querySelector('#btn-view-period-orders')?.addEventListener('click', () => {
      this.navigateToPeriodOrders();
    });

    this.container.querySelector('#btn-kpi-open-orders')?.addEventListener('click', () => {
      this.navigateToPeriodOrders();
    });

    this.container.querySelector('#btn-export-period-csv')?.addEventListener('click', async () => {
      if (!this.report || this.report.isInvalidRange || this.report.filteredOrders.length === 0) return;
      const slug =
        this.report.startDate && this.report.endDate
          ? `${this.report.startDate}_den_${this.report.endDate}`
          : this.currentPeriod;
      try {
        const res = await backupService.exportOrdersCsvForPeriod(this.report.filteredOrders, slug);
        if (res.success) {
          toast.show('Đã xuất CSV theo kỳ', res.message, 'success');
        } else {
          toast.show('Thông báo', res.message, 'info');
        }
      } catch (err) {
        toast.show('Lỗi xuất file', String(err instanceof Error ? err.message : err), 'error');
      }
    });

    this.container.querySelectorAll('[data-trend-metric]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const metric = (e.currentTarget as HTMLElement).getAttribute('data-trend-metric') as TrendMetric;
        if (metric && metric !== this.trendMetric) {
          this.trendMetric = metric;
          this.renderFullView();
        }
      });
    });

    this.container.querySelector('#btn-toggle-trend-table')?.addEventListener('click', () => {
      this.showTrendTable = !this.showTrendTable;
      this.renderFullView();
    });

    this.container.querySelector('#btn-toggle-all-prods')?.addEventListener('click', () => {
      this.showAllProducts = !this.showAllProducts;
      this.renderFullView();
    });
  }
}
