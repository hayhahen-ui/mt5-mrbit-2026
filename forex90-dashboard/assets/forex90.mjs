import { validateSnapshot, currentQuotes, MAX_SNAPSHOT_AGE_MS, MAX_QUOTE_AGE_MS } from './forex90-contract.mjs';
const select = (id) => document.getElementById(id);
const set = (id, value) => { select(id).textContent = value; };
const time = new Intl.DateTimeFormat('vi-VN', { dateStyle:'short', timeStyle:'medium', timeZone:'Asia/Ho_Chi_Minh' });
const reasonLabels = {
  FIXTURE_ONLY: 'Chế độ kiểm thử dùng dữ liệu mẫu',
  CLOSED_CANDLES_UNVERIFIED: 'Chưa đối chiếu nến đã đóng',
  CALENDAR_UNVERIFIED: 'Chưa xác minh lịch tin',
  KNOWLEDGE_UNVERIFIED: 'Chưa xác minh bộ luật',
  SPREAD_UNVERIFIED: 'Chưa xác minh chênh lệch giá mua/bán',
  ENGINE_SETTINGS_UNVERIFIED: 'Chưa đối chiếu cấu hình bộ chấm điểm',
  FOREX_FEED_UNCONFIGURED: 'Chưa kết nối nguồn giá trong phiên cho 10 cặp Forex',
  QUOTES_INCOMPLETE: 'Thiếu giá hợp lệ của một hoặc cả hai mã thử',
  PROVIDER_ERROR: 'Nguồn cấp giá không phản hồi hợp lệ',
  INVALID_OR_STALE_QUOTE: 'Giá đã cũ hoặc sai dấu thời gian',
  REPLAY_OR_GAP_REJECTED: 'Bỏ giá trùng, đến muộn hoặc nhảy bất thường',
  WARMUP: 'Đang tích lũy dữ liệu cho bộ chấm điểm',
  MARKET_CLOSED: 'Thị trường đang đóng',
  SAFETY_VETO: 'Không qua cổng kiểm tra an toàn',
  SCAN_ERROR: 'Lỗi vòng quét',
  SNAPSHOT_STALE: 'Lần quét đã quá hạn',
};
const reason = (code) => reasonLabels[code] ?? code;
const date = (ts) => time.format(ts) + ' VN';
const list = (id, lines) => select(id).replaceChildren(...lines.map(line => {
  const li = document.createElement('li'); li.textContent = line; return li;
}));
let previous;
let staleTimer, quoteTimer;
function clear(message) {
  clearTimeout(quoteTimer);
  set('status', message);
  for (const id of ['mode','sequence','generated']) set(id, '—');
  for (const id of ['quotes','signals','trace','reasons']) select(id).replaceChildren();
}
function render(s) {
  set('status', 'Server đang chặn tạo tín hiệu.');
  set('mode', s.mode === 'fixture' ? 'DỮ LIỆU MẪU · KHÔNG PHẢI DỮ LIỆU THẬT' : 'Dữ liệu thị trường');
  set('sequence', String(s.sequence)); set('generated', date(s.generatedAt));
  list('reasons', s.reasons.map(reason));
  renderQuotes(s);
  list('signals', ['Server chưa bật tạo tín hiệu trong đợt đối chiếu này.']);
  list('trace', s.trace.map(t => t.symbol + ': ' + (t.reasons.map(reason).join(' · ') || 'Không có lý do chặn được trả về.')));
}
function renderQuotes(s) {
  clearTimeout(quoteTimer);
  const now = Date.now();
  const fresh = currentQuotes(s, now);
  select('quotes').replaceChildren(...fresh.map(q => {
    const tr = document.createElement('tr');
    for (const v of [q.symbol, String(q.price), q.provider, date(q.sourceAt), date(q.receivedAt)]) {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    }
    return tr;
  }));
  if (fresh.length) quoteTimer = setTimeout(() => renderQuotes(s), Math.max(0, Math.min(...fresh.map(q => q.sourceAt + MAX_QUOTE_AGE_MS)) - now));
}
async function refresh() {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 8_000);
  try {
    const response = await fetch('/api/forex90/snapshot', {cache:'no-store',credentials:'omit',redirect:'error',signal:abort.signal});
    if (!response.ok) throw new Error('Chưa đọc được kết quả từ server.');
    const s = validateSnapshot(await response.json(), Date.now(), previous);
    previous = s;
    clearTimeout(staleTimer);
    render(s);
    staleTimer = setTimeout(() => clear('Kết quả server hết hạn.'), Math.max(0, s.generatedAt + MAX_SNAPSHOT_AGE_MS - Date.now()));
  } catch {
    clearTimeout(staleTimer);
    clear('Không có kết quả server còn hiệu lực. Không hiển thị tín hiệu.');
  } finally {
    clearTimeout(timeout);
    setTimeout(refresh, 15_000);
  }
}
void refresh();
