import assert from 'node:assert/strict';
import test from 'node:test';
import { chartSrc } from '../src/lib/chartSrc.ts';

test('CHART dùng giờ Việt Nam và một tham số studies chứa cả RSI và MACD', () => {
  const { searchParams } = new URL(chartSrc('OANDA:XAUUSD'));
  assert.equal(searchParams.get('timezone'), 'Asia/Ho_Chi_Minh');
  assert.deepEqual(searchParams.getAll('studies'), ['RSI@tv-basicstudies\u001fMACD@tv-basicstudies']);
});

test('CHART giữ nguyên mã TradingView và các tùy chọn hiển thị khi đổi mã', () => {
  for (const symbol of ['OANDA:XAUUSD', 'OANDA:XAGUSD', 'FX:EURGBP']) {
    const url = new URL(chartSrc(symbol));
    assert.equal(url.origin + url.pathname, 'https://www.tradingview.com/widgetembed/');
    const { timezone, studies, ...options } = Object.fromEntries(url.searchParams);
    assert.deepEqual(options, {
      symbol, interval: '15', theme: 'dark', style: '1', locale: 'vi',
      hide_side_toolbar: '0', allow_symbol_change: '0', withdateranges: '1', show_popup_button: '1',
    });
  }
});
