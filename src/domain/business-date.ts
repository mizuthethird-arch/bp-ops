const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSE_HOUR = 6;

const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' });
const hourFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' });

const dayBefore = (date: string) => new Date(Date.parse(date) - DAY_MS).toISOString().slice(0, 10);

/** The calendar day of `at` in Europe/Madrid, as YYYY-MM-DD. */
export const madridDate = (at: Date): string => dateFormat.format(at);

/** The business date that ends at `now`: the calendar day before today in Europe/Madrid, as YYYY-MM-DD. */
export const previousBusinessDate = (now: Date): string => dayBefore(madridDate(now));

/** The last business date whose nightly close has passed. Before 06:00 the bar may still be serving the day before. */
export function lastClosableDate(now: Date): string {
  const date = previousBusinessDate(now);
  return Number(hourFormat.format(now)) < CLOSE_HOUR ? dayBefore(date) : date;
}
