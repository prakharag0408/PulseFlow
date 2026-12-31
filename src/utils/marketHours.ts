export interface MarketSessionStatus {
  exchange: 'NSE' | 'BSE' | 'MCX';
  isOpen: boolean;
  isPreOpen: boolean;
  isHoliday: boolean;
  label: string;
  hoursLabel: string;
}

// NSE/BSE Equity & F&O Trading Holidays (YYYY-MM-DD in IST)
export const NSE_BSE_HOLIDAYS = new Set<string>([
  // 2026
  '2026-01-26', // Republic Day
  '2026-03-03', // Holi
  '2026-03-26', // Shri Ram Navami
  '2026-03-31', // Shri Mahavir Jayanti
  '2026-04-03', // Good Friday
  '2026-04-14', // Dr. Baba Saheb Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day
  '2026-05-28', // Bakri Id
  '2026-06-26', // Muharram
  '2026-09-14', // Ganesh Chaturthi
  '2026-10-02', // Mahatma Gandhi Jayanti
  '2026-10-20', // Dussehra
  '2026-11-10', // Diwali-Balipratipada
  '2026-11-24', // Prakash Gurpurb Sri Guru Nanak Dev
  '2026-12-25', // Christmas
  // 2027
  '2027-01-26', // Republic Day
  '2027-03-22', // Holi
  '2027-03-26', // Good Friday
  '2027-04-14', // Ambedkar Jayanti
  '2027-08-15', // Independence Day
  '2027-10-02', // Gandhi Jayanti
  '2027-12-25', // Christmas
]);

export function getISTParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const year = Number(parts.year);
  const month = Number(parts.month); // 1-12
  const dayOfMonth = Number(parts.day);
  const hour = Number(parts.hour === '24' ? '0' : parts.hour);
  const minute = Number(parts.minute);
  const weekdayMap: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  const isoDate = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    year,
    month,
    dayOfMonth,
    weekday: weekdayMap[parts.weekday] ?? 0,
    minutes: hour * 60 + minute,
    isoDate,
  };
}

export function isTradingHoliday(isoDate: string): boolean {
  return NSE_BSE_HOLIDAYS.has(isoDate);
}

export function getMarketSessionStatus(exchange: 'NSE' | 'BSE' | 'MCX'): MarketSessionStatus {
  const ist = getISTParts();
  const isWeekday = ist.weekday >= 1 && ist.weekday <= 5;
  const holiday = exchange !== 'MCX' && isTradingHoliday(ist.isoDate);

  if (exchange === 'MCX') {
    const isOpen = isWeekday && ist.minutes >= 9 * 60 && ist.minutes < 23 * 60 + 30;
    return {
      exchange: 'MCX',
      isOpen,
      isPreOpen: false,
      isHoliday: false,
      label: isOpen ? 'MCX open' : 'MCX closed',
      hoursLabel: '09:00–23:30 IST',
    };
  }

  const isPreOpen = isWeekday && !holiday && ist.minutes >= 9 * 60 && ist.minutes < 9 * 60 + 15;
  const isOpen = isWeekday && !holiday && ist.minutes >= 9 * 60 + 15 && ist.minutes < 15 * 60 + 30;
  return {
    exchange,
    isOpen,
    isPreOpen,
    isHoliday: holiday,
    label: holiday
      ? `${exchange} holiday`
      : isOpen
        ? `${exchange} open`
        : isPreOpen
          ? `${exchange} pre-open`
          : `${exchange} closed`,
    hoursLabel: '09:15–15:30 IST',
  };
}
