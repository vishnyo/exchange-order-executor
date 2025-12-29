export function truncateString(value: string, precision: number = 2): string {
  const decimalIndex = value.indexOf(".");

  // If no decimal point, return as is
  if (decimalIndex === -1) {
    return value;
  }

  // Cut the string at the specified precision after decimal point
  const integerPart = value.substring(0, decimalIndex);
  const decimalPart = value.substring(decimalIndex + 1);

  if (decimalPart.length <= precision) {
    // Already has fewer or equal digits, return as is
    return value;
  }

  // Cut to precision digits
  const cutDecimalPart = decimalPart.substring(0, precision);
  return `${integerPart}.${cutDecimalPart}`;
}
