/** First and last day (YYYY-MM-DD) of the month `YYYY-MM` — or of the month of a `YYYY-MM-DD` date. */
export function monthRange(month: string): { month: string; from: string; to: string } {
  const key = month.slice(0, 7);
  const year = Number(key.slice(0, 4));
  const monthIndex = Number(key.slice(5, 7));
  const last = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  return { month: key, from: `${key}-01`, to: `${key}-${String(last).padStart(2, "0")}` };
}
