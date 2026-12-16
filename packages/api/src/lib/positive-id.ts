/** IDs are canonical positive PostgreSQL integers. Zero is never a valid ID. */
export function positiveId(value: unknown): number {
  return typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647
    ? Number(value) : 0;
}
