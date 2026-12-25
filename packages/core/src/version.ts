/** Semver of @rot-report/core; goes into every record as `collector_version` and is compared with `min_core`. */
export const COLLECTOR_VERSION = '0.1.14';

/** a ≤ b for plain `x.y.z` semver strings. */
export function semverLte(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y;
  }
  return true;
}

/**
 * Compare site definition versions `YYYY.MM.DD-n` (spec/site-definition.md): the date part as a string, then n
 * as an integer, so `-10` is newer than `-9`. Returns <0, 0 or >0.
 */
export function compareDefinitionVersions(a: string, b: string): number {
  const [da = '', na = '0'] = a.split('-');
  const [db = '', nb = '0'] = b.split('-');
  if (da !== db) return da < db ? -1 : 1;
  return (Number.parseInt(na, 10) || 0) - (Number.parseInt(nb, 10) || 0);
}
