import { CONDO_SLUG_REDIRECTS } from "./lib/condoSlugRedirects.mjs";

// The Cloudflare condo export (scripts/condo_static/, lib/buildMode.ts).
// Its HTML is served from Cloudflare while every other page stays on Vercel,
// so its JS/CSS must not collide with the Vercel deployment's /_next/static:
// assetPrefix moves them under /cfs, which a separate Worker serves. A fixed
// build id keeps chunk URLs stable across the batched builds of one export.
const CONDO_STATIC_BUILD = process.env.CONDO_STATIC_BUILD === "1";
// The hub export (scripts/hub_static/, lib/buildMode.ts) is the same idea for
// every page that is not a condo, and shares the /cfs asset prefix.
const HUB_STATIC_BUILD = process.env.HUB_STATIC_BUILD === "1";
const STATIC_EXPORT_BUILD = CONDO_STATIC_BUILD || HUB_STATIC_BUILD;

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // /sitemap-areas.xml aggregates yields, fees and 13 area comparisons, and
  // /en/data counts the whole catalogue. Both have failed a production build
  // at the 60s default while succeeding locally; the work is real, not a
  // hang. Vercel allows 45 minutes for the build as a whole.
  staticPageGenerationTimeout: 180,
  ...(STATIC_EXPORT_BUILD
    ? {
        assetPrefix: HUB_STATIC_BUILD ? "/cfh" : "/cfs",
        generateBuildId: async () =>
          (HUB_STATIC_BUILD ? process.env.HUB_STATIC_BUILD_ID : process.env.CONDO_STATIC_BUILD_ID) ||
          (HUB_STATIC_BUILD ? "hub-static" : "condo-static"),
      }
    : {}),
  // Plain <img> against hipcdn — disabling the built-in optimizer keeps
  // Vercel bandwidth/transform cost at $0.
  images: { unoptimized: true },
  typescript: { ignoreBuildErrors: false },
  eslint: { ignoreDuringBuilds: false },
  poweredByHeader: false,
  async redirects() {
    // /sitemap-condos.xml?page=N -> /sitemap-condos/N.
    //
    // The old handler read the page out of `?page=`, which made it a dynamic
    // route: Next strips a dynamic handler's Cache-Control to a bare
    // `public`, so the s-maxage=86400 it set never reached the CDN and every
    // crawler fetch answered `x-vercel-cache: MISS` — ten paginated Supabase
    // reads, 5.65s, ~120KB from the origin, each time. Measured 2026-08-20
    // with the project at 9.79GB of a 10GB Fast Origin Transfer cap.
    //
    // Google, Bing, Yandex and Naver all still hold the old URL. Doing this
    // in config rather than in a route handler means the 308 is served by the
    // platform, with no function invocation at all.
    return [
      // Condos whose slug named the wrong city (scripts/repair_condo_slug_city.py).
      // Platform 308s: no function runs, and the Cloudflare Worker passes an
      // unknown /condo/ URL through to this origin, where these live.
      ...CONDO_SLUG_REDIRECTS.map(({ from, to }) => ({
        source: `/:lang(en|ko|th)/condo/${from}`,
        destination: `/:lang/condo/${to}`,
        permanent: true,
      })),
      // Wang Thonglang was two regions rows (wang-thong-lang, wang-thonglang)
      // and two district pages; merged into the polygon layer's spelling on
      // 2026-11-17 (data audit M10).
      {
        source: "/:lang(en|ko|th)/district/wang-thong-lang",
        destination: "/:lang/district/wang-thonglang",
        permanent: true,
      },
      {
        source: "/:lang(en|ko|th)/flood/wang-thong-lang",
        destination: "/:lang/flood/wang-thonglang",
        permanent: true,
      },
      {
        source: "/sitemap-condos.xml",
        has: [{ type: "query", key: "page", value: "(?<page>\\d+)" }],
        destination: "/sitemap-condos/:page.xml",
        permanent: true,
      },
      {
        source: "/sitemap-condos.xml",
        destination: "/sitemap-condos/0.xml",
        permanent: true,
      },
    ];
  },
  experimental: {
    // Tree-shake barrel-style imports so unused exports don't ship.
    optimizePackageImports: ["@supabase/supabase-js", "@anthropic-ai/sdk"],
    // Client-side router cache: keep dynamic pages warm for 30 s so
    // back-navigation doesn't re-fetch. Static pages already default to 5 min.
    staleTimes: {
      dynamic: 30,
    },
    // Export build only: a transient Supabase error should retry the page,
    // not fail a shard of thousands.
    ...(STATIC_EXPORT_BUILD ? { staticGenerationRetryCount: 3 } : {}),
  },
};

export default nextConfig;
