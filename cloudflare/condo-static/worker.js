// Runs only when a request under this Worker's route matches no static asset:
// a condo the export does not have yet, a legacy /condo/<uuid> URL, a renamed
// slug, a typo. Asset hits never reach this code and are free; this is a
// billed invocation.
//
// The two redirects below answer without Vercel (web/middleware.ts and
// next.config.mjs do the same there), so a legacy URL keeps its real 308 when
// the origin is down or over quota. Everything else is handed to the origin,
// which renders a new condo on demand or answers 404. A subrequest to the
// Worker's own zone goes to the origin rather than back through the Worker.
import { CONDO_SLUG_REDIRECTS } from "../../web/lib/condoSlugRedirects.mjs";

const UUID_RE =
  /^\/(en|ko|th)\/condo\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const SHARD_BASE =
  "https://raw.githubusercontent.com/presidentoko/bangkok-real-estate-engine/main/web/public/u/";
const SLUG_REDIRECTS = new Map(CONDO_SLUG_REDIRECTS.map((r) => [r.from, r.to]));

function to(url, path) {
  const u = new URL(url);
  u.pathname = path;
  return Response.redirect(u.toString(), 308);
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);

    const legacy = pathname.match(UUID_RE);
    if (legacy) {
      const key = legacy[2].toLowerCase();
      try {
        const res = await fetch(`${SHARD_BASE}${key.slice(0, 2)}.json`, {
          signal: AbortSignal.timeout(2500),
          cf: { cacheTtl: 3600, cacheEverything: true },
        });
        const slug = res.ok ? (await res.json())[key] : null;
        if (slug) return to(request.url, `/${legacy[1]}/condo/${slug}`);
      } catch {}
    }

    const renamed = pathname.match(/^\/(en|ko|th)\/condo\/([^/]+)$/);
    if (renamed && SLUG_REDIRECTS.has(renamed[2])) {
      return to(request.url, `/${renamed[1]}/condo/${SLUG_REDIRECTS.get(renamed[2])}`);
    }

    return fetch(request);
  },
};
