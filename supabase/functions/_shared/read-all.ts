// Every row of a server read, 1000 at a time (R205). PostgREST never returns more than 1000 rows in one select, and
// says nothing when it cuts: on 9 Dec 2026 the autopilot read only the first 1000 "already sent" marks and sent the
// same late reminder every 10 minutes.

export const PAGE = 1000;

/** every row of a query, page by page; `make` builds the query fresh each time and must be ordered (`.order('id')`),
 * so pages never overlap or skip */
// deno-lint-ignore no-explicit-any
export async function readAll(make: () => any): Promise<{ data: any[]; error: unknown }> {
  const out: unknown[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make().range(from, from + PAGE - 1);
    if (error) return { data: out, error };
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return { data: out, error: null };
  }
}

/** split a long id list for `.in()` filters (a URL holds about 200 uuids comfortably) */
export const chunks = <T>(xs: T[], n = 200): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
