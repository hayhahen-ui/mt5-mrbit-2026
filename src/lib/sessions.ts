/**
 * sessions.ts — Định nghĩa & tính trạng thái phiên giao dịch theo múi giờ chuẩn của sàn.
 * Dùng chung cho engine, M5 shadow, cổng mở lệnh và đồng hồ phiên.
 */

export interface SessionDef {
  id: 'sydney' | 'tokyo' | 'london' | 'newyork';
  label: string;
  flag: string;
  tz: string;
  openHour: number;
  closeHour: number;
}

const NY = 'America/New_York';
const VN = 'Asia/Ho_Chi_Minh';
const WEEKEND_HOUR = 17;

export const SESSIONS: SessionDef[] = [
  { id: 'sydney', label: 'Sydney', flag: '🇦🇺', tz: 'Australia/Sydney', openHour: 9, closeHour: 17 },
  { id: 'tokyo', label: 'Tokyo', flag: '🇯🇵', tz: 'Asia/Tokyo', openHour: 9, closeHour: 18 },
  { id: 'london', label: 'London', flag: '🇬🇧', tz: 'Europe/London', openHour: 8, closeHour: 17 },
  { id: 'newyork', label: 'New York', flag: '🇺🇸', tz: NY, openHour: 8, closeHour: WEEKEND_HOUR },
];

export const MARKET_NOTE = 'Cả 12 mã đóng lúc 17:00 ET thứ Sáu và mở lại lúc 17:00 ET Chủ nhật theo giờ New York. Kim loại CME mở lại lúc 18:00 ET Chủ nhật.';

const clocks = new Map<string, Intl.DateTimeFormat>();
function localCalendar(tz: string, at: Date): Date {
  let fmt = clocks.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      second: '2-digit', hourCycle: 'h23', timeZone: tz,
    });
    clocks.set(tz, fmt);
  }
  const parts = fmt.formatToParts(at);
  const get = (key: string) => Number(parts.find(p => p.type === key)?.value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')));
}

function atHour(tz: string, day: Date, hour: number): Date {
  const target = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour);
  let ms = target;
  for (let i = 0; i < 2; i++) {
    const delta = target - localCalendar(tz, new Date(ms)).getTime();
    if (!delta) break;
    ms += delta;
  }
  return new Date(ms);
}

function closedInNY(ny: Date): boolean {
  const day = ny.getUTCDay(), hour = ny.getUTCHours();
  return (day === 5 && hour >= WEEKEND_HOUR) || day === 6 || (day === 0 && hour < WEEKEND_HOUR);
}

export function marketClosed(now = new Date()): boolean {
  return closedInNY(localCalendar(NY, now));
}

export function marketStatus(now = new Date()) {
  const ny = localCalendar(NY, now);
  if (!closedInNY(ny)) return { open: true, nextOpen: null } as const;
  ny.setUTCDate(ny.getUTCDate() + (7 - ny.getUTCDay()) % 7);
  return { open: false, nextOpen: atHour(NY, ny, WEEKEND_HOUR) } as const;
}

const reopenVN = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VN, weekday: 'long', day: '2-digit', month: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function closedMessage(nextOpen: Date): string {
  return `Thị trường đóng cửa. Mở lại lúc ${reopenVN.format(nextOpen)} (giờ VN).`;
}

function clockParts(local: Date) {
  return { h: local.getUTCHours(), m: local.getUTCMinutes(), s: local.getUTCSeconds() };
}

export function partsInTz(tz: string, d: Date) {
  return clockParts(localCalendar(tz, d));
}

export function fmtClock(p: { h: number; m: number; s: number }): string {
  const z = (n: number) => String(n).padStart(2, '0');
  return `${z(p.h)}:${z(p.m)}:${z(p.s)}`;
}

export interface SessionState extends SessionDef {
  time: string;
  hoursVN: string;
  isOpen: boolean;
  minsToNext: number;
  nextLabel: 'mở sau' | 'đóng sau';
}

const timeVN = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: VN,
});

export function fmtTimeVN(at: Date): string {
  return timeVN.format(at);
}

export function evalSessions(now: Date): SessionState[] {
  const { nextOpen } = marketStatus(now);
  return SESSIONS.map((def) => {
    const local = localCalendar(def.tz, now);
    const day = nextOpen ? localCalendar(def.tz, nextOpen) : new Date(local);
    if (day.getUTCHours() >= def.closeHour) day.setUTCDate(day.getUTCDate() + 1);
    while (day.getUTCDay() === 6 || day.getUTCDay() === 0) day.setUTCDate(day.getUTCDate() + 1);
    const start = atHour(def.tz, day, def.openHour);
    const end = atHour(def.tz, day, def.closeHour);
    const isOpen = !nextOpen && now >= start && now < end;
    const target = isOpen ? end : start;
    const from = fmtTimeVN(start), to = fmtTimeVN(end);
    return {
      ...def,
      time: fmtClock(clockParts(local)),
      hoursVN: `${from}–${to}${to < from ? ' (+1)' : ''}`,
      isOpen,
      minsToNext: (target.getTime() - now.getTime()) / 60_000,
      nextLabel: isOpen ? 'đóng sau' : 'mở sau',
    };
  });
}

export function fmtDur(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = Math.floor(mins % 60);
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}p` : `${m}p`;
}
