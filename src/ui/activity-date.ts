/**
 * Converts an ISO timestamp into the local datetime-local input format.
 * datetime-local values have no timezone; using UTC getters here shifts the
 * displayed deadline for users outside UTC.
 */
export function toDateTimeLocalValue(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return [
    date.getFullYear(),
    '-',
    pad(date.getMonth() + 1),
    '-',
    pad(date.getDate()),
    'T',
    pad(date.getHours()),
    ':',
    pad(date.getMinutes()),
  ].join('');
}

/**
 * Keeps the exact stored instant when the user leaves the displayed deadline
 * untouched. A changed datetime-local value is interpreted in local time.
 */
export function deadlineForSave(original: string | null | undefined, input: string): string | null {
  if (original && input === toDateTimeLocalValue(original)) return original;
  return input ? new Date(input).toISOString() : null;
}
