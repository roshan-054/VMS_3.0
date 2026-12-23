/** Calendar helpers for the date range picker. Days are local 'YYYY-MM-DD' strings, so they compare as text. */
export interface DayRange { from: string; to: string }

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Both ends in calendar order, whichever day was clicked first. */
export function orderedRange(a: string, b: string): DayRange {
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

/** The days of one month, with leading blanks so the first day falls under its weekday (weeks start on Sunday). */
export function monthCells(year: number, month: number): (string | null)[] {
  const blanks = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  return [
    ...Array<null>(blanks).fill(null),
    ...Array.from({ length: days }, (_, i) => dayKey(new Date(year, month, i + 1))),
  ];
}

export function rangePresets(now: Date): (DayRange & { label: string })[] {
  const back = (n: number) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
  const today = back(0);
  return [
    { label: 'Today', from: today, to: today },
    { label: 'Yesterday', from: back(1), to: back(1) },
    { label: 'Last 7 days', from: back(6), to: today },
    { label: 'This month', from: dayKey(new Date(now.getFullYear(), now.getMonth(), 1)), to: today },
  ];
}
