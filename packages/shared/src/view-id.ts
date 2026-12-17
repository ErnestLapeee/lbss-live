/** A random UUID per anonymous view, reused only to retry that operation. */
export function isViewId(visit: unknown): visit is string {
  return typeof visit === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(visit);
}
