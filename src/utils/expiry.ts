/**
 * Dynamic Indian F&O Expiry Calculator (IST-aware, holiday-adjusted, post-15:30 rollover).
 * - Never mixes NIFTY and SENSEX expiries.
 * - Shifts expiry backward to the preceding trading day when expiry falls on a holiday/weekend.
 */

import { getISTParts, isTradingHoliday } from './marketHours';

const MARKET_CLOSE_MINUTES = 15 * 60 + 30;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatShortExpiry(d: Date): string {
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

function shiftIfHoliday(d: Date): Date {
  const shifted = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  while (shifted.getDay() === 0 || shifted.getDay() === 6 || isTradingHoliday(toIsoDate(shifted))) {
    shifted.setDate(shifted.getDate() - 1);
  }
  return shifted;
}

function getNextWeeklyExpiry(targetWeekday: number): Date {
  const now = getISTParts();
  const today = new Date(now.year, now.month - 1, now.dayOfMonth);
  let diff = (targetWeekday - now.weekday + 7) % 7;
  let candidate = shiftIfHoliday(new Date(now.year, now.month - 1, now.dayOfMonth + diff));

  const isPast = candidate.getTime() < today.getTime();
  const isTodayClosed = candidate.getTime() === today.getTime() && now.minutes >= MARKET_CLOSE_MINUTES;
  if (isPast || isTodayClosed) {
    candidate = shiftIfHoliday(new Date(now.year, now.month - 1, now.dayOfMonth + diff + 7));
  }
  return candidate;
}

function getLastWeekdayOfMonth(year: number, monthIdx0: number, weekday: number): Date {
  const lastDay = new Date(year, monthIdx0 + 1, 0);
  const diff = (lastDay.getDay() - weekday + 7) % 7;
  return shiftIfHoliday(new Date(year, monthIdx0, lastDay.getDate() - diff));
}

function getNextMonthlyExpiry(targetWeekday = 2): Date {
  const now = getISTParts();
  const today = new Date(now.year, now.month - 1, now.dayOfMonth);
  let candidate = getLastWeekdayOfMonth(now.year, now.month - 1, targetWeekday);
  const isTodayClosed = candidate.getTime() === today.getTime() && now.minutes >= MARKET_CLOSE_MINUTES;
  if (candidate.getTime() < today.getTime() || isTodayClosed) {
    candidate = getLastWeekdayOfMonth(now.year, now.month, targetWeekday);
  }
  return candidate;
}

export function getNextExpiryLabel(symbol: string, exchange: 'NSE' | 'BSE' | 'MCX' = 'NSE'): string {
  const sym = symbol.toUpperCase();
  if (sym === 'NIFTY') return formatShortExpiry(getNextWeeklyExpiry(2));
  if (sym === 'SENSEX' || exchange === 'BSE') return formatShortExpiry(getNextWeeklyExpiry(4));
  return formatShortExpiry(getNextMonthlyExpiry(2));
}

function parseNseDateToLocalMidnight(raw: string): Date | null {
  // Handle "29-Dec-2026" or "2026-12-29" explicitly without local-TZ drift
  const m1 = String(raw).trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (m1) {
    const monIdx = MONTHS.findIndex((m) => m.toLowerCase() === m1[2].toLowerCase());
    if (monIdx >= 0) return new Date(Number(m1[3]), monIdx, Number(m1[1]));
  }
  const m2 = String(raw).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m2) {
    return new Date(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  }
  return null;
}

export function pickActiveExpiryFromList(
  rawExpiries: string[],
  fallbackSymbol: string,
  exchange: 'NSE' | 'BSE' | 'MCX'
): string {
  if (!Array.isArray(rawExpiries) || rawExpiries.length === 0) {
    return getNextExpiryLabel(fallbackSymbol, exchange);
  }
  const now = getISTParts();
  const todayMidnight = new Date(now.year, now.month - 1, now.dayOfMonth).getTime();

  for (const expStr of rawExpiries) {
    const parsed = parseNseDateToLocalMidnight(expStr);
    if (!parsed) continue;
    const t = parsed.getTime();
    if (t > todayMidnight) return formatShortExpiry(parsed);
    if (t === todayMidnight && now.minutes < MARKET_CLOSE_MINUTES) return formatShortExpiry(parsed);
  }
  return getNextExpiryLabel(fallbackSymbol, exchange);
}
