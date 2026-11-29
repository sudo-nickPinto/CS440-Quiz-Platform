// One date-and-time style for the whole app: "Nov 22, 2026, 10:13 PM".
// Reports, session results and hosting history used to mix
// "11/22/2026, 10:13:17 PM" and "Sun, Nov 22 · 10:12 PM".
const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatDateTime(value, fallback = "—") {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : DATE_TIME.format(date);
}
