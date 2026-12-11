/** Lịch sử quote realtime dùng để vẽ đường giá. */

export interface Candle {
  t: number; // ms
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface QuotePoint {
  t: number; // ms
  price: number;
}

const MAX_POINTS = 300;

const quoteStore = new Map<string, QuotePoint[]>();

/** Gom mỗi lần poll thành 1 điểm giá (kể cả khi giá không đổi quá 30s) */
export function pushQuotePoint(symbol: string, price: number, ts: number): void {
  if (!(price > 0)) return;
  let arr = quoteStore.get(symbol);
  if (!arr) {
    arr = [];
    quoteStore.set(symbol, arr);
  }
  arr.push({ t: ts, price });
  if (arr.length > MAX_POINTS) arr.splice(0, arr.length - MAX_POINTS);
}

export function getQuoteHistory(symbol: string): QuotePoint[] {
  return quoteStore.get(symbol) || [];
}

/** Nhãn nguồn dữ liệu để UI hiển thị trung thực */
export function candleSourceLabel(_symbol?: string): string {
  return 'Đường giá từ quote realtime';
}
