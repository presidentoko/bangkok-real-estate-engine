import { LANGS } from "@/lib/i18n";
import {
  INDEXABILITY_OR_FILTER,
  INDEXABILITY_SELECT_NO_DESCRIPTION,
  hasIndexableSubstance,
  hasIndexableSubstanceWithoutDescription,
} from "@/lib/condoIndexability";
import { getServerSupabase } from "@/lib/supabase";
import {
  SITE_URL,
  UUID_RE,
  urlEntry,
  urlsetDoc,
  xmlResponse,
  isoDate,
} from "@/lib/sitemap-helpers";
import { CONDO_STATIC_BUILD, HUB_STATIC_BUILD } from "@/lib/buildMode";

// The page number is a path segment, not `?page=`, and that is the whole
// point of this route existing.
//
// Reading url.searchParams made the old /sitemap-condos.xml?page=N handler
// dynamic, and Next strips a dynamic route handler's Cache-Control down to a
// bare `public` — the s-maxage=86400 that xmlResponse() sets never reached
// the CDN. Measured 2026-08-20: every single fetch answered
// `x-vercel-cache: MISS` in 5.65s, running ten paginated Supabase reads and
// pushing ~120KB (5.1MB uncompressed) from the origin, on a project sitting
// at 9.79GB of a 10GB Fast Origin Transfer cap. As a static segment it is
// ISR-cached like sitemap-areas.xml, which answers HIT.
// Seven days: the gate's inputs move with the weekly scrape, and every deploy
// prerenders page 0 again anyway. This was 86400, i.e. a full read of the
// ~6,400 passing rows every day.
export const revalidate = 604800;
export const dynamicParams = true;
export const maxDuration = 60;

// Prebuild the pages that exist today; dynamicParams covers the next one the
// catalogue grows into before a deploy catches up.
//
// The ".xml" is load-bearing, not decoration. middleware.ts's matcher ends
// in `.*` + a dot-exclusion, so any path containing a dot never invokes the
// middleware at all — and a path without one does. The first version of this
// route used /sitemap-condos/0, which the i18n redirect promptly 307'd to
// /en/sitemap-condos/0 and broke the sitemap. parseInt("0.xml", 10) is 0.
export async function generateStaticParams() {
  if (CONDO_STATIC_BUILD) return [];
  // The hub export has no server to fill a page in on demand, so it
  // prerenders every page the index will list.
  if (HUB_STATIC_BUILD) {
    const { count, error } = await getServerSupabase()
      .from("condos_published")
      .select("id", { count: "exact", head: true })
      .not("slug", "is", null)
      .or(INDEXABILITY_OR_FILTER);
    if (error || count == null) throw new Error(`sitemap-condos export: count failed (${error?.message ?? "null"})`);
    return Array.from({ length: Math.max(1, Math.ceil(count / CONDOS_PER_PAGE)) }, (_, p) => ({ page: `${p}.xml` }));
  }
  // Only the page that exists. 1.xml and 2.xml were listed here from when
  // ~6,400 buildings passed the gate; since 2026-10-25 about 2,100 do, so
  // those two prerendered as empty files. dynamicParams still serves a
  // second page on demand the day the count crosses 2,500.
  return [{ page: "0.xml" }];
}

// 2,500 condos × 3 langs = 7,500 entries ≈ ~5MB per page
const CONDOS_PER_PAGE = 2500;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ page: string }> },
): Promise<Response> {
  const { page: rawPage } = await params;
  const parsedPage = parseInt(rawPage, 10);
  // A malformed page segment (e.g. "abc") parses to NaN, which survived
  // Math.max(0, NaN) === NaN and produced a NaN .range() -> a swallowed
  // PostgREST error -> an empty-but-200 urlset instead of a clear failure.
  const page = Math.max(0, Number.isFinite(parsedPage) ? parsedPage : 0);
  const offset = page * CONDOS_PER_PAGE;

  const supabase = getServerSupabase();
  const today = isoDate(new Date());
  const entries: string[] = [];

  // PostgREST caps every single request at 1000 rows regardless of the
  // .range() size requested, so a single 2,500-row range silently drops
  // rows 1000-2499. Walk this page's 2,500-row block in ≤1000-row
  // sub-requests instead — the sitemap page boundaries (and therefore URLs)
  // stay unchanged.
  //
  // The .or() is the substance gate (lib/condoIndexability.ts): only
  // buildings we can actually say something about get submitted. This used
  // to be every published condo with a slug — 14,071 buildings, 42,213 URLs
  // — of which ~9,750 were empty stubs that Google dutifully discovered and
  // then declined to index, 27,730 of them as of 2026-08-17. Offsets are
  // applied *after* the filter, so page boundaries shift; that is fine,
  // sitemap-condos.xml?page=N is not a stable identity anyone links to.
  type Row = {
    id: string;
    slug: string;
    last_seen_at: string | null;
    active_listings_count: number | null;
    market_sale_median: number | null;
    market_rent_median: number | null;
    gross_yield_pct: number | null;
    description?: string | null;
    google_review_count?: number | null;
  };
  const rows: Row[] = [];
  const SUB_PAGE = 1000;
  for (let sub = 0; sub < CONDOS_PER_PAGE; sub += SUB_PAGE) {
    const from = offset + sub;
    const to = offset + Math.min(sub + SUB_PAGE, CONDOS_PER_PAGE) - 1;
    const { data, error } = await supabase
      .from("condos_published")
      // No `description`: it is the bulk of this payload, and a row that
      // passes on listings / prices / yield is indexable whatever it says.
      // Only the rows that pass on description alone get it fetched, below.
      .select(`id, slug, last_seen_at, ${INDEXABILITY_SELECT_NO_DESCRIPTION}`)
      .not("slug", "is", null)
      .or(INDEXABILITY_OR_FILTER)
      .order("id")
      .range(from, to);
    // An error must never become an empty (and then ISR-cached) urlset.
    if (error) {
      throw new Error(
        `sitemap-condos/${page}: query failed (${error.code ?? error.message ?? "unknown"})`,
      );
    }
    const chunk = (data ?? []) as unknown as Row[];
    rows.push(...chunk);
    if (chunk.length < to - from + 1) break; // exhausted the table
  }

  // Past the last page: 404, not an empty urlset. The index only lists pages
  // the count fills (one page since the gate tightened to ~2,100 buildings),
  // but 1.xml and 2.xml were still prerendered and answered 200 with zero
  // URLs, which Search Console reports as an empty sitemap for anyone who
  // submitted them directly. A query failure never reaches here (it throws
  // above), so zero rows really does mean "no such page".
  if (rows.length === 0) {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, s-maxage=3600",
        "X-Robots-Tag": "noindex",
      },
    });
  }

  // Descriptions, only for the rows the cheap signals did not already pass
  // (passes on description length alone). Same predicate as before, same rows.
  const needDescription = rows.filter(
    (r) => !UUID_RE.test(r.slug) && !hasIndexableSubstanceWithoutDescription(r),
  );
  for (let i = 0; i < needDescription.length; i += 100) {
    const ids = needDescription.slice(i, i + 100).map((r) => r.id);
    const { data, error } = await supabase
      .from("condos_published")
      .select("id, description")
      .in("id", ids);
    if (error) {
      throw new Error(`sitemap-condos/${page}: description read failed (${error.code ?? error.message ?? "unknown"})`);
    }
    const byId = new Map(
      ((data ?? []) as unknown as Array<{ id: string; description: string | null }>).map((d) => [d.id, d.description]),
    );
    for (const r of needDescription.slice(i, i + 100)) r.description = byId.get(r.id) ?? null;
  }

  for (const r of rows) {
    if (UUID_RE.test(r.slug)) continue;
    // The .or() above is a coarse pre-filter (it can't measure description
    // length); re-apply the real predicate so the sitemap and the pages'
    // own robots meta never disagree about what is indexable.
    if (!hasIndexableSubstance(r)) continue;
    const path = `/condo/${r.slug}`;
    const lastmod = r.last_seen_at ? isoDate(r.last_seen_at) : today;
    for (const lang of LANGS) {
      entries.push(
        urlEntry({
          loc: `${SITE_URL}/${lang}${path}`,
          lastmod,
          changefreq: "weekly",
          priority: 0.6,
          path,
        })
      );
    }
  }

  return xmlResponse(urlsetDoc(entries));
}
