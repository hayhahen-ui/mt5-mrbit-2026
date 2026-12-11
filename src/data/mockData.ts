import { Asset, MarketContextState, AccountState, NewsEvent } from '../types';

export const INITIAL_ASSETS: Asset[] = [
  { symbol: 'XAUUSD', name: 'Gold / US Dollar', category: 'Metals', price: 2652.40, change24h: 1.25, spread: 1.4, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q5', digits: 2 },
  { symbol: 'XAGUSD', name: 'Silver / US Dollar', category: 'Metals', price: 42.980, change24h: 0, spread: 2.1, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'EURUSD', name: 'Euro / US Dollar', category: 'Forex', price: 1.0845, change24h: -0.32, spread: 0.8, trendH1: 'BEAR', signalDir: 'SELL', quality: 'Q4', digits: 5 },
  { symbol: 'GBPUSD', name: 'Great Britain Pound', category: 'Forex', price: 1.2982, change24h: 0.45, spread: 1.1, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q4', digits: 5 },
  { symbol: 'USDJPY', name: 'US Dollar / Yen', category: 'Forex', price: 152.65, change24h: 0.80, spread: 1.0, trendH1: 'BULL', signalDir: 'FLAT', quality: 'Q3', digits: 3 },
  { symbol: 'AUDUSD', name: 'Aussie / US Dollar', category: 'Forex', price: 0.6580, change24h: -0.15, spread: 0.9, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'NZDUSD', name: 'Kiwi / US Dollar', category: 'Forex', price: 0.5980, change24h: 0.10, spread: 1.0, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'USDCAD', name: 'US Dollar / Canadian', category: 'Forex', price: 1.3850, change24h: 0.20, spread: 1.2, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'USDCHF', name: 'US Dollar / Swiss Franc', category: 'Forex', price: 0.8950, change24h: -0.10, spread: 1.1, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'EURJPY', name: 'Euro / Yen', category: 'Forex', price: 171.50, change24h: 0.30, spread: 1.3, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'GBPJPY', name: 'Pound / Yen', category: 'Forex', price: 199.80, change24h: 0.40, spread: 1.5, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'EURGBP', name: 'Euro / Pound', category: 'Forex', price: 0.8450, change24h: -0.05, spread: 0.9, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
];

const tradableSymbols = new Set(INITIAL_ASSETS.map((asset) => asset.symbol));
export const isTradableSymbol = (symbol: string): boolean => tradableSymbols.has(symbol);

export const INITIAL_MARKET_CONTEXT: MarketContextState = {
  trendM15: 'BULL',
  trendH1: 'BULL',
  trendH4: 'BULL',
  trendD1: 'BULL',
  atr: 14.85,
  spread: 1.4,
  candleRemainingSec: 412,
  sessions: {
    sydney: false,
    tokyo: true,
    london: true,
    newYork: false
  },
  csm: [
    { currency: 'USD', score: 78 },
    { currency: 'EUR', score: 42 },
    { currency: 'GBP', score: 68 },
    { currency: 'JPY', score: 28 },
    { currency: 'AUD', score: 55 },
    { currency: 'CAD', score: 50 },
    { currency: 'CHF', score: 45 },
    { currency: 'NZD', score: 38 }
  ]
};

export const INITIAL_ACCOUNT: AccountState = {
  balance: 100000.00,
  equity: 101420.50,
  dailyStartingEquity: 100000.00,
  dailyDrawdownPct: 0.85,
  maxDailyLossPct: 4.0,
  isPropFirmLocked: false,
  leverage: 100,
  riskPct: 1.0
};

export const INITIAL_NEWS: NewsEvent[] = [
  { id: 'n1', time: '19:30', currency: 'USD', impact: 'HIGH', title: 'US Core CPI Inflation m/m', forecast: '0.3%', previous: '0.3%', inWindow: false },
  { id: 'n2', time: '21:00', currency: 'USD', impact: 'HIGH', title: 'FOMC Member Williams Speech', forecast: '-', previous: '-', inWindow: false },
  { id: 'n3', time: '15:00', currency: 'EUR', impact: 'MED', title: 'ECB Economic Bulletin', forecast: '-', previous: '-', inWindow: false },
  { id: 'n4', time: '13:00', currency: 'GBP', impact: 'MED', title: 'UK GDP Monthly Estimate', forecast: '0.2%', previous: '0.1%', inWindow: false },
  { id: 'n5', time: '08:30', currency: 'AUD', impact: 'HIGH', title: 'RBA Interest Rate Decision', forecast: '4.35%', previous: '4.35%', actual: '4.35%', inWindow: false }
];
