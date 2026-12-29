/**
 * Dynamic Indian F&O Expiry Calculator (IST-aware, post-15:30 rollover).
 * - Never mixes NIFTY and SENSEX expiries.
 * - If today is an expiry day and market is open (< 15:30 IST): shows TODAY.
 * - If today is an expiry day and market has closed (>= 15:30 IST): rolls to NEXT expiry.
 *
 * Schedule:
 *   NIFTY:  Weekly Tuesday
 *   SENSEX: Weekly Thursday
 *   BANKNIFTY / FINNIFTY / MIDCPNIFTY / F&O Stocks: Monthly last Tuesday
 */

const MARKET_CLOSE_MINUTES = 15 * 60 + 30; // 15:30 IST

function getISTNow(): { year: number; month: number; date: number; day: number; minutes: number } {
  const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  return {
    year: ist.getFullYear(),
    month: ist.getMonth(), // 0-11
    date: ist.getDate(),
    day: ist.getDay(), // 0=Sun..6=Sat
    minutes: ist.getHours() * 60 + ist.getMinutes(),
  };
}

function formatShortExpiry(d: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}`;
}

function getNextWeeklyExpiry(targetWeekday: number): Date {
  const now = getISTNow();
  const base = new Date(now.year, now.month, now.date);
  let diff = (targetWeekday - now.day + 7) % 7;
  // If today is expiry day AND market already closed (>= 15:30 IST), roll to next week
  if (diff === 0 && now.minutes >= MARKET_CLOSE_MINUTES) {
    diff = 7;
  }
  base.setDate(base.getDate() + diff);
  return base;
}

function getLastWeekdayOfMonth(year: number, month: number, weekday: number): Date {
  const lastDay = new Date(year, month + 1, 0); // last day of month
  const diff = (lastDay.getDay() - weekday + 7) % 7;
  return new Date(year, month, lastDay.getDate() - diff);
}

function getNextMonthlyExpiry(targetWeekday = 2): Date {
  const now = getISTNow();
  const todayMidnight = new Date(now.year, now.month, now.date);
  let candidate = getLastWeekdayOfMonth(now.year, now.month, targetWeekday);
  const isToday = candidate.getTime() === todayMidnight.getTime();
  const isPast = candidate.getTime() < todayMidnight.getTime();
  if (isPast || (isToday && now.minutes >= MARKET_CLOSE_MINUTES)) {
    candidate = getLastWeekdayOfMonth(now.year, now.month + 1, targetWeekday);
  }
  return candidate;
}

export function getNextExpiryLabel(symbol: string, exchange: 'NSE' | 'BSE' | 'MCX' = 'NSE'): string {
  const sym = symbol.toUpperCase();
  if (sym === 'NIFTY') {
    // NIFTY weekly expiry: Tuesday
    return formatShortExpiry(getNextWeeklyExpiry(2));
  }
  if (sym === 'SENSEX' || exchange === 'BSE') {
    // BSE SENSEX weekly expiry: Thursday
    return formatShortExpiry(getNextWeeklyExpiry(4));
  }
  // BANKNIFTY, FINNIFTY, MIDCPNIFTY & NSE F&O stocks: Monthly last Tuesday
  return formatShortExpiry(getNextMonthlyExpiry(2));
}

/**
 * Picks the active live expiry string from NSE/Dhan list,
 * automatically skipping expired dates and rolling over today's date after 15:30 IST.
 */
export function pickActiveExpiryFromList(rawExpiries: string[], fallbackSymbol: string, exchange: 'NSE' | 'BSE' | 'MCX'): string {
  if (!Array.isArray(rawExpiries) || rawExpiries.length === 0) {
    return getNextExpiryLabel(fallbackSymbol, exchange);
  }
  const now = getISTNow();
  const todayMidnight = new Date(now.year, now.month, now.date).getTime();

  for (const expStr of rawExpiries) {
    const parsed = new Date(expStr);
    if (Number.isNaN(parsed.getTime())) continue;
    const expMidnight = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
    if (expMidnight > todayMidnight) {
      return formatShortExpiry(parsed);
    }
    if (expMidnight === todayMidnight && now.minutes < MARKET_CLOSE_MINUTES) {
      return formatShortExpiry(parsed);
    }
  }
  return getNextExpiryLabel(fallbackSymbol, exchange);
}
