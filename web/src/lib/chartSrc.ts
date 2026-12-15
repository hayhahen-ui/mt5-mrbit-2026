export function chartSrc(tvSymbol: string): string {
  const params = new URLSearchParams({
    symbol: tvSymbol,
    interval: '15',
    theme: 'dark',
    style: '1',
    locale: 'vi',
    timezone: 'Asia/Ho_Chi_Minh',
    // TradingView nhận một khóa studies, các chỉ báo cách nhau bằng U+001F.
    studies: ['RSI@tv-basicstudies', 'MACD@tv-basicstudies'].join('\x1f'),
    hide_side_toolbar: '0',
    allow_symbol_change: '0',
    withdateranges: '1',
    show_popup_button: '1',
  });
  return 'https://www.tradingview.com/widgetembed/?' + params.toString();
}
