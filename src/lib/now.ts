/** Current timestamp. Safe to call during server-side render; the value is passed
 *  down to client components as a prop so server and client use the same reference
 *  time and avoid hydration mismatches on relative-time formatting. */
export function getNow(): number {
  return Date.now();
}
