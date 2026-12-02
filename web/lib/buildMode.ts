/**
 * True inside the Cloudflare condo export build (scripts/condo_static/).
 *
 * That build exists only to render /<lang>/condo/<slug> to static HTML, which
 * Cloudflare Workers then serves for free. Every other route's
 * generateStaticParams returns [] under it so the export does not also
 * prerender ~2,000 hub pages it will throw away -- each of those is Supabase
 * egress for nothing.
 */
export const CONDO_STATIC_BUILD = process.env.CONDO_STATIC_BUILD === "1";

/**
 * True inside the Cloudflare hub export build (scripts/hub_static/).
 *
 * The mirror image of CONDO_STATIC_BUILD: it prerenders everything EXCEPT
 * /<lang>/condo/<slug> -- home, districts, cities, stations, yields, guides,
 * the sitemaps, robots.txt, llms.txt -- and Cloudflare Workers serves the
 * result, so Vercel is left with only the API routes and whatever the export
 * does not hold. Added 2026-12-02 after Vercel's Hobby cap disabled the
 * deployment (402 DEPLOYMENT_DISABLED) for the second time.
 */
export const HUB_STATIC_BUILD = process.env.HUB_STATIC_BUILD === "1";

/** Either export build: JS/CSS under /cfs, fixed build id. */
export const STATIC_EXPORT_BUILD = CONDO_STATIC_BUILD || HUB_STATIC_BUILD;
