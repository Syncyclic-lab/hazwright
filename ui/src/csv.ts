/** One CSV cell. Text that a spreadsheet would run as a formula gets a leading quote, so it stays text. */
export const csvCell = (v: string | number | null | undefined): string => {
  const raw = v == null ? '' : String(v);
  const s = typeof v === 'number' ? raw : /^[ \t\r\n]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
