const panama = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Panama',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function panamaDate(instant: Date | number = new Date()): string {
  const { year, month, day } = Object.fromEntries(
    panama.formatToParts(instant).map(({ type, value }) => [type, value]),
  );
  return `${year.padStart(4, '0')}-${month}-${day}`;
}
