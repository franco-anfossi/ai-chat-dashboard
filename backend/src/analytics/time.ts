export function startOfUtcDay(ref: Date = new Date()): Date {
  return new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate()));
}

export function startOfUtcIsoWeek(ref: Date = new Date()): Date {
  const day = startOfUtcDay(ref);
  // JS getUTCDay: 0=Sun..6=Sat. ISO: Monday=1, so offset Sun back 6 and others back (dow-1).
  const dow = day.getUTCDay();
  const offset = dow === 0 ? 6 : dow - 1;
  day.setUTCDate(day.getUTCDate() - offset);
  return day;
}

export function startOfUtcMonth(ref: Date = new Date()): Date {
  return new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), 1));
}
