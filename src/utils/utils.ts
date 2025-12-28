export function truncateString(value: string, precision: number = 2): string {
  const valueNumber = parseFloat(value);
  return (Math.trunc(valueNumber * 10 ** precision) / 10 ** precision).toFixed(
    precision
  );
}
