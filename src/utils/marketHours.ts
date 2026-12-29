export interface MarketSessionStatus {
  exchange: 'NSE' | 'BSE' | 'MCX';
  isOpen: boolean;
  label: string;
  hoursLabel: string;
}

/**
 * Computes real IST market session status for NSE, BSE, and MCX.
 * NSE/BSE equity & F&O: Mon–Fri 09:15 – 15:30 IST
 * MCX commodities:      Mon–Fri 09:00 – 23:30 IST
 */
export function getMarketSessionStatus(exchange: 'NSE' | 'BSE' | 'MCX'): MarketSessionStatus {
  const now = new Date();
  const istString = now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' });
  const ist = new Date(istString);
  const day = ist.getDay(); // 0=Sun, 6=Sat
  const minutes = ist.getHours() * 60 + ist.getMinutes();

  const isWeekday = day >= 1 && day <= 5;
  if (exchange === 'MCX') {
    const isOpen = isWeekday && minutes >= 9 * 60 && minutes < 23 * 60 + 30;
    return {
      exchange: 'MCX',
      isOpen,
      label: isOpen ? 'MCX open' : 'MCX closed',
      hoursLabel: '09:00–23:30 IST',
    };
  }

  const isOpen = isWeekday && minutes >= 9 * 60 + 15 && minutes < 15 * 60 + 30;
  return {
    exchange,
    isOpen,
    label: isOpen ? `${exchange} open` : `${exchange} closed`,
    hoursLabel: '09:15–15:30 IST',
  };
}
