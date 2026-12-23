/**
 * Escape HTML special characters to prevent raw template injection
 */
export function escapeHtml(str: string | number | null | undefined): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Remove Vietnamese accents/diacritics for fast unaccented search
 * e.g. "Bánh Thập Cẩm" -> "banh thap cam"
 */
export function removeVietnameseTones(str: string | null | undefined): string {
  if (!str) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

/**
 * Format currency into Vietnamese Dong standard (e.g. 150.000 ₫)
 */
export function formatCurrency(amount: number | undefined | null): string {
  if (amount === null || amount === undefined || isNaN(Number(amount))) {
    return '0 ₫';
  }
  return new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(Number(amount));
}

/**
 * Format YYYY-MM-DD to DD/MM/YYYY
 */
export function formatDate(dateString: string | undefined | null): string {
  if (!dateString) return '';
  const parts = String(dateString).split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return String(dateString);
}

/**
 * Format ISO datetime string to DD/MM/YYYY HH:mm
 */
export function formatDateTime(isoString: string | undefined | null): string {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return String(isoString);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const mins = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hours}:${mins}`;
  } catch {
    return String(isoString);
  }
}

/**
 * Get current date string in YYYY-MM-DD format (local time)
 */
export function getTodayString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Get current local datetime string in YYYY-MM-DDTHH:mm format
 */
export function getCurrentLocalDateTimeString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const mins = String(now.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${mins}`;
}

/**
 * Extract YYYY-MM-DD part from soldAt or date string
 */
export function extractDatePart(dateOrDateTime?: string | null): string {
  if (!dateOrDateTime) return '';
  const trimmed = String(dateOrDateTime).trim();
  const isoDateMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoDateMatch) return isoDateMatch[1];
  const parsed = new Date(trimmed);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return '';
}

/**
 * Split soldAt into editable date (YYYY-MM-DD) and optional time (HH:mm).
 * Legacy orders without soldAt return time = '' so time is never fabricated.
 */
export function splitSoldDateTime(
  soldAt?: string | null,
  fallbackOrderDate?: string | null
): { date: string; time: string; hasTime: boolean } {
  if (soldAt && String(soldAt).trim()) {
    const raw = String(soldAt).trim();
    const localMatch = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
    if (localMatch && !raw.endsWith('Z') && !/[+-]\d{2}:\d{2}$/.test(raw)) {
      return { date: localMatch[1], time: localMatch[2], hasTime: true };
    }
    const d = new Date(raw);
    if (!isNaN(d.getTime())) {
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return { date, time, hasTime: true };
    }
  }

  const dateOnly = extractDatePart(fallbackOrderDate);
  return { date: dateOnly, time: '', hasTime: false };
}

/**
 * Format sold time transparently: shows HH:mm when recorded, or "Chưa ghi giờ" for legacy orders.
 */
export function formatSoldDateTime(
  soldAt?: string | null,
  orderDate?: string | null
): { dateLabel: string; timeLabel: string; fullLabel: string; hasTime: boolean } {
  const { date, time, hasTime } = splitSoldDateTime(soldAt, orderDate);
  const dateLabel = date ? formatDate(date) : 'Chưa rõ ngày';
  if (hasTime && time) {
    return {
      dateLabel,
      timeLabel: time,
      fullLabel: `${dateLabel} • ${time}`,
      hasTime: true,
    };
  }
  return {
    dateLabel,
    timeLabel: 'Chưa ghi giờ',
    fullLabel: `${dateLabel} (chưa ghi giờ)`,
    hasTime: false,
  };
}

/**
 * Format date group heading for Orders ledger (e.g. "Hôm nay — 23/12/2026")
 */
export function formatDateGroupHeading(dateStr: string): string {
  const today = getTodayString();
  const formatted = formatDate(dateStr);
  if (dateStr === today) return `Hôm nay — ${formatted}`;
  const diff = getDaysFromToday(dateStr);
  if (diff === -1) return `Hôm qua — ${formatted}`;
  return formatted || 'Chưa rõ ngày';
}

/**
 * Calculate difference in calendar days between today and target date.
 */
export function getDaysFromToday(targetDateStr: string | undefined | null): number {
  if (!targetDateStr) return 0;
  const todayStr = getTodayString();
  const today = new Date(todayStr + 'T00:00:00');
  const target = new Date(targetDateStr + 'T00:00:00');
  const diffTime = target.getTime() - today.getTime();
  return Math.round(diffTime / (1000 * 60 * 60 * 24));
}

export interface DeliveryUrgency {
  label: string;
  className: string;
  days: number;
}

/**
 * Determine delivery urgency and badge styling based on target delivery date
 */
export function getDeliveryUrgency(deliveryDate?: string | null, status?: string): DeliveryUrgency {
  if (status === 'completed') {
    return { label: 'Đã hoàn tất', className: 'urgency-normal', days: 0 };
  }
  if (status === 'cancelled') {
    return { label: 'Đã hủy', className: 'urgency-normal', days: 0 };
  }
  if (!deliveryDate) {
    return { label: 'Không hẹn ngày', className: 'urgency-normal', days: 0 };
  }

  const days = getDaysFromToday(deliveryDate);
  if (days < 0) {
    return { label: `Quá hạn ${Math.abs(days)} ngày`, className: 'urgency-overdue', days };
  }
  if (days === 0) {
    return { label: 'Giao hôm nay', className: 'urgency-today', days };
  }
  if (days === 1) {
    return { label: 'Giao ngày mai', className: 'urgency-soon', days };
  }
  if (days <= 3) {
    return { label: `Giao sau ${days} ngày`, className: 'urgency-soon', days };
  }
  return { label: `Còn ${days} ngày`, className: 'urgency-normal', days };
}
