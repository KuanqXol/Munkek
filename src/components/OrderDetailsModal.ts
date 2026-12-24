import {
  type Order,
  ORDER_STATUS_LABELS,
  ORDER_STATUS_BADGE_CLASSES,
  DISCOUNT_TYPE_LABELS,
  getDisplayCustomerName,
  getOrderPaymentSummary,
  isUnnamedCustomer,
} from '../models/Order.ts';
import { getOrderDeductedQuantities } from '../models/Inventory.ts';
import { inventoryService } from '../services/inventoryService.ts';
import {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatSoldDateTime,
  getDeliveryUrgency,
  escapeHtml,
} from '../utils/formatters.ts';
import { toast } from './Toast.ts';

function getOrderStockImpactLabel(order: Order): string {
  if (order.status === 'cancelled') {
    return 'Không trừ tồn (đơn đã hủy)';
  }
  if (order.stockMode === 'excluded_opening') {
    return 'Không trừ tồn (ghi bổ sung đơn cũ đã tính vào tồn)';
  }
  if (!order.stockTimestamp) {
    return 'Không trừ tồn (đơn cũ ghi trước khi bật theo dõi kho)';
  }
  const tracked = inventoryService.getTrackedProductsMap();
  const deducted = getOrderDeductedQuantities(order, tracked);
  if (deducted.size === 0) {
    return 'Không trừ tồn (các sản phẩm chưa theo dõi tồn tại mốc tạo đơn)';
  }
  const parts: string[] = [];
  for (const [pid, qty] of deducted.entries()) {
    const unit = tracked[pid]?.unit || '';
    const lineName = order.items.find((it) => it.productId === pid)?.productName || pid;
    parts.push(`${lineName} (−${qty}${unit ? ` ${unit}` : ''})`);
  }
  return `Có trừ tồn kho: ${parts.join(', ')}`;
}

export function showOrderDetailsModal(
  order: Order,
  onEditRequested: (orderId: string) => void
): void {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';

  const displayCustomer = getDisplayCustomerName(order.customer?.name || order.customerName);
  const unnamed = isUnnamedCustomer(order.customer?.name || order.customerName);
  const phone = order.customer?.phone || order.phone || '';
  const address = order.customer?.address || order.address || '';

  const soldInfo = formatSoldDateTime(order.soldAt, order.orderDate);
  const payment = getOrderPaymentSummary(order);

  const items = order.items || [];
  const totalQuantity = order.quantity || items.reduce((sum, it) => sum + (it.quantity || 1), 0);

  const hasExtraTracking = Boolean(
    order.deliveryDate || order.status || payment.hasRecordedDeposit
  );
  const statusLabel = order.status ? ORDER_STATUS_LABELS[order.status] || order.status : '';
  const statusBadge = order.status ? ORDER_STATUS_BADGE_CLASSES[order.status] || 'badge-neutral' : '';
  const urgency = order.deliveryDate ? getDeliveryUrgency(order.deliveryDate, order.status) : null;
  const stockImpactLabel = getOrderStockImpactLabel(order);

  overlay.innerHTML = `
    <div class="modal-card" style="max-width: 600px;">
      <div class="modal-header">
        <div>
          <div class="modal-kicker">Chi tiết giao dịch</div>
          <h3 class="modal-title" style="margin-top: 2px;">
            <span class="code-text">${escapeHtml(order.id)}</span>
            <span style="color: var(--text-muted); font-weight: 500; margin: 0 6px;">•</span>
            <span>${escapeHtml(displayCustomer)}</span>
          </h3>
        </div>
        <button class="modal-close-btn" id="modal-close-btn" type="button" aria-label="Đóng">✕</button>
      </div>

      <div class="modal-body" style="max-height: 74vh; overflow-y: auto;">
        <!-- Sale Time & Customer Info -->
        <div class="detail-info-grid">
          <div>
            <div class="detail-label">THỜI ĐIỂM BÁN</div>
            <div class="detail-value">${escapeHtml(soldInfo.fullLabel)}</div>
          </div>
          <div>
            <div class="detail-label">NGƯỜI MUA</div>
            <div class="detail-value ${unnamed ? 'is-muted' : ''}">${escapeHtml(displayCustomer)}</div>
          </div>
          ${
            phone
              ? `
            <div>
              <div class="detail-label">SỐ ĐIỆN THOẠI</div>
              <div class="detail-value">${escapeHtml(phone)}</div>
            </div>
          `
              : ''
          }
          ${
            address
              ? `
            <div style="${phone ? '' : 'grid-column: span 2;'}">
              <div class="detail-label">ĐỊA CHỈ</div>
              <div class="detail-value">${escapeHtml(address)}</div>
            </div>
          `
              : ''
          }
        </div>

        <!-- Product Items List -->
        <div style="margin-bottom: 16px;">
          <div style="font-size: 12px; font-weight: 700; color: var(--text-secondary); margin-bottom: 6px; display: flex; justify-content: space-between;">
            <span>SẢN PHẨM TRONG ĐƠN</span>
            <span>Tổng số lượng: <strong>${totalQuantity}</strong></span>
          </div>

          <div style="border: 1px solid var(--border-color); border-radius: var(--radius-sm); overflow: hidden;">
            <table class="data-table" style="font-size: 13px; margin: 0;">
              <thead>
                <tr>
                  <th>Sản phẩm</th>
                  <th style="width: 84px; text-align: center;">SL</th>
                  <th class="col-num" style="width: 115px;">Đơn giá</th>
                  <th class="col-num" style="width: 120px;">Thành tiền</th>
                </tr>
              </thead>
              <tbody>
                ${
                  items.length > 0
                    ? items
                        .map((it) => {
                          const price =
                            it.unitPrice ??
                            (it.customPrice !== undefined && it.customPrice >= 0 ? it.customPrice : it.originalPrice) ??
                            0;
                          const lineTotal = it.lineTotal ?? it.quantity * price;
                          const hasCustomDiscount =
                            it.originalPrice !== undefined && price < it.originalPrice;
                          const unitSuffix = it.unit ? ` ${escapeHtml(it.unit)}` : '';

                          return `
                        <tr>
                          <td>
                            <div style="font-weight: 700; color: var(--text-primary);">${escapeHtml(it.productName)}</div>
                            ${
                              it.productCategory
                                ? `<span style="font-size: 11px; color: var(--text-muted);">${escapeHtml(it.productCategory)}</span>`
                                : ''
                            }
                            ${
                              hasCustomDiscount
                                ? `<span style="font-size: 11px; color: var(--success); display: block;">Giá niêm yết: ${formatCurrency(it.originalPrice)} → bán ${formatCurrency(price)}</span>`
                                : ''
                            }
                          </td>
                          <td style="text-align: center; white-space: nowrap;"><strong>${it.quantity}</strong>${unitSuffix}</td>
                          <td class="col-num">${formatCurrency(price)}</td>
                          <td class="col-num" style="font-weight: 700; color: var(--primary);">
                            ${formatCurrency(lineTotal)}
                          </td>
                        </tr>
                      `;
                        })
                        .join('')
                    : `
                    <tr>
                      <td><strong>${escapeHtml(order.productName)}</strong></td>
                      <td style="text-align: center;"><strong>${order.quantity}</strong></td>
                      <td class="col-num">${formatCurrency(order.unitPrice)}</td>
                      <td class="col-num" style="font-weight: 700; color: var(--primary);">${formatCurrency(payment.total)}</td>
                    </tr>
                  `
                }
              </tbody>
            </table>
          </div>
        </div>

        <!-- Financial Summary -->
        <div class="detail-finance-box">
          <div class="detail-finance-row">
            <span style="color: var(--text-muted);">Tạm tính:</span>
            <span class="tabular-num">${formatCurrency(order.subtotal || payment.total)}</span>
          </div>

          ${
            order.discountType && order.discountType !== 'none' && order.discountAmount > 0
              ? `
            <div class="detail-finance-row" style="color: var(--success);">
              <span>
                Giảm giá (${escapeHtml(DISCOUNT_TYPE_LABELS[order.discountType] || order.discountType)}${order.discountNote ? ` — ${escapeHtml(String(order.discountNote))}` : ''}):
              </span>
              <span class="tabular-num">-${formatCurrency(order.discountAmount)}</span>
            </div>
          `
              : ''
          }

          <div class="detail-finance-total">
            <span>Giá trị đơn sau giảm:</span>
            <span class="tabular-num" style="color: var(--primary);">${formatCurrency(payment.total)}</span>
          </div>

          ${
            payment.hasRecordedDeposit
              ? `
            <div class="detail-finance-row" style="margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border-color);">
              <span style="color: var(--text-muted);">Tiền cọc đã ghi:</span>
              <span class="tabular-num" style="color: var(--success); font-weight: 700;">${formatCurrency(payment.recordedDeposit)}</span>
            </div>
            ${
              payment.remaining !== null && payment.remaining > 0
                ? `
              <div class="detail-finance-row" style="font-weight: 700; color: var(--warning);">
                <span>Còn lại theo cọc:</span>
                <span class="tabular-num">${formatCurrency(payment.remaining)}</span>
              </div>
            `
                : ''
            }
          `
              : ''
          }
        </div>

        ${
          order.note
            ? `
          <div class="detail-note-box">
            <strong>Ghi chú:</strong> ${escapeHtml(order.note)}
          </div>
        `
            : ''
        }

        ${
          hasExtraTracking && (order.deliveryDate || statusLabel)
            ? `
          <div class="detail-extra-box">
            <div class="detail-label" style="margin-bottom: 6px;">THÔNG TIN BỔ SUNG</div>
            <div style="display: flex; flex-wrap: wrap; gap: 10px; align-items: center; font-size: 13px;">
              ${statusLabel ? `<span class="badge ${statusBadge}">${escapeHtml(statusLabel)}</span>` : ''}
              ${
                order.deliveryDate
                  ? `<span>Hẹn giao: <strong>${formatDate(order.deliveryDate)}</strong></span>`
                  : ''
              }
              ${
                urgency
                  ? `<span class="urgency-badge ${urgency.className}">${escapeHtml(urgency.label)}</span>`
                  : ''
              }
            </div>
          </div>
        `
            : ''
        }

        <div class="detail-extra-box" style="margin-top: 12px;">
          <div class="detail-label" style="margin-bottom: 4px;">TÁC ĐỘNG TỒN KHO</div>
          <div style="font-size: 13px; color: var(--text-secondary);">${escapeHtml(stockImpactLabel)}</div>
        </div>

        <div class="detail-audit-line">
          Tạo bản ghi lúc: ${escapeHtml(formatDateTime(order.createdAt))}
          ${order.updatedAt && order.updatedAt !== order.createdAt ? ` • Cập nhật lần cuối: ${escapeHtml(formatDateTime(order.updatedAt))}` : ''}
        </div>
      </div>

      <div class="modal-footer">
        <button class="btn btn-secondary btn-sm" id="modal-btn-copy-summary" type="button">
          Sao chép tóm tắt
        </button>
        <button class="btn btn-secondary btn-sm" id="modal-btn-close" type="button">
          Đóng
        </button>
        <button class="btn btn-primary btn-sm" id="modal-btn-edit" type="button">
          Chỉnh sửa đơn
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const close = () => {
    document.removeEventListener('keydown', handleKeyDown);
    overlay.remove();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', handleKeyDown);

  overlay.querySelector('#modal-close-btn')?.addEventListener('click', close);
  overlay.querySelector('#modal-btn-close')?.addEventListener('click', close);

  overlay.querySelector('#modal-btn-edit')?.addEventListener('click', () => {
    close();
    onEditRequested(order.id);
  });

  overlay.querySelector('#modal-btn-copy-summary')?.addEventListener('click', async () => {
    const itemsText =
      items.length > 0
        ? items
            .map((it) => {
              const price = it.unitPrice ?? it.customPrice ?? it.originalPrice ?? 0;
              const unitStr = it.unit ? ` ${it.unit}` : '';
              return `- ${it.quantity}${unitStr} ${it.productName}: ${formatCurrency(it.lineTotal ?? it.quantity * price)}`;
            })
            .join('\n')
        : `- ${order.quantity}x ${order.productName}: ${formatCurrency(payment.total)}`;

    const lines = [
      `[MunKek] ĐƠN HÀNG #${order.id}`,
      `Thời gian bán: ${soldInfo.fullLabel}`,
      !unnamed ? `Khách hàng: ${displayCustomer}` : '',
      phone ? `SĐT: ${phone}` : '',
      address ? `Địa chỉ: ${address}` : '',
      '',
      'Sản phẩm:',
      itemsText,
      '',
      order.discountAmount > 0 ? `Tạm tính: ${formatCurrency(order.subtotal)}` : '',
      order.discountAmount > 0 ? `Giảm giá: -${formatCurrency(order.discountAmount)}` : '',
      `Tổng thanh toán: ${formatCurrency(payment.total)}`,
      payment.hasRecordedDeposit
        ? `Tiền cọc đã ghi: ${formatCurrency(payment.recordedDeposit)}${payment.remaining && payment.remaining > 0 ? ` | Còn lại theo cọc: ${formatCurrency(payment.remaining)}` : ''}`
        : '',
      order.deliveryDate ? `Ngày hẹn giao: ${formatDate(order.deliveryDate)}` : '',
      order.note ? `Ghi chú: ${order.note}` : '',
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

    try {
      await navigator.clipboard.writeText(lines.join('\n').trim());
      toast.show('Đã sao chép', 'Đã sao chép tóm tắt đơn hàng để gửi cho khách.', 'success');
    } catch {
      toast.show('Thông báo', 'Không thể sao chép tự động.', 'info');
    }
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      close();
    }
  });
}
