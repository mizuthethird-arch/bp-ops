const madridDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' });

/** The business date that ends at `now`: the calendar day before today in Europe/Madrid, as YYYY-MM-DD. */
export function previousBusinessDate(now: Date): string {
  const today = new Date(`${madridDate.format(now)}T00:00:00Z`);
  today.setUTCDate(today.getUTCDate() - 1);
  return today.toISOString().slice(0, 10);
}
