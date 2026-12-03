// Runs only when a request under the hub Worker's routes matches no static
// asset. Everything the export holds is served by the assets layer for free,
// so this is the middleware's job (web/middleware.ts) for the URLs that are
// NOT pages: redirects for URLs that used to be pages, the language redirect
// on "/", and a pass-through to the origin (Vercel) for everything else.
//
// Keep in step with web/middleware.ts. The pieces ported here are the ones
// that answer without a database: /reality 410, / -> /<lang>, yield areas
// that fell below the minimum, /district/<slug> normalisation, the legacy
// sitemap URL.
import { CONDO_SLUG_REDIRECTS } from "../../web/lib/condoSlugRedirects.mjs";

const LANGS = ["en", "ko", "th"];
const RAW =
  "https://raw.githubusercontent.com/presidentoko/bangkok-real-estate-engine/main/web/public/";

function pickLang(request) {
  const cookie = /(?:^|;\s*)lang=(en|ko|th)(?:;|$)/.exec(request.headers.get("cookie") || "");
  if (cookie) return cookie[1];
  for (const part of (request.headers.get("accept-language") || "").split(",")) {
    const base = part.split(";")[0].trim().toLowerCase().split("-")[0];
    if (LANGS.includes(base)) return base;
  }
  return "en";
}

async function getJson(url, ttl) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500), cf: { cacheTtl: ttl, cacheEverything: true } });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function redirect(url, path, status, search = true) {
  const u = new URL(url);
  u.pathname = path;
  if (!search) u.search = "";
  return Response.redirect(u.toString(), status);
}

const SLUG_REDIRECTS = new Map(CONDO_SLUG_REDIRECTS.map((r) => [r.from, r.to]));

// Vercel Hobby has disabled the origin deployment (402 DEPLOYMENT_DISABLED).
// Passing that 402 on made every unknown URL a "4xx" for Google instead of a
// plain 404, and Search Console flagged them. When the origin answers 402 (or
// cannot be reached), answer a real 404 with noindex. If the origin comes
// back, its own responses (a freshly rendered page, its 404) pass through.
async function fromOrigin(request) {
  try {
    const res = await fetch(request);
    if (res.status !== 402) return res;
  } catch {}
  return new Response("Not found.", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=600",
      "X-Robots-Tag": "noindex",
    },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (url.hostname === "www.passionaryestate.com") {
      url.hostname = "passionaryestate.com";
      return Response.redirect(url.toString(), 301);
    }

    if (path === "/") {
      const lang = pickLang(request);
      const res = Response.redirect(`${url.origin}/${lang}${url.search}`, 307);
      const out = new Response(null, res);
      out.headers.append("Set-Cookie", `lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`);
      out.headers.set("Cache-Control", "private, no-store");
      return out;
    }

    if (/^\/(?:(?:en|ko|th)\/)?reality(?:\/.*)?$/.test(path)) {
      return new Response("This page has been permanently removed.", {
        status: 410,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          "X-Robots-Tag": "noindex",
        },
      });
    }

    if (path === "/sitemap-condos.xml") {
      const page = url.searchParams.get("page");
      return redirect(request.url, `/sitemap-condos/${/^\d+$/.test(page || "") ? page : 0}.xml`, 308, false);
    }

    let m = path.match(/^\/(en|ko|th)\/yield\/([^/]+)(?:\/([^/]+))?\/?$/);
    if (m) {
      // A yield page exists only while the area has enough measured
      // buildings; the export no longer holds the ones that dropped out.
      const [, lang, city, district] = m;
      const body = await getJson(`${RAW}u/yield-areas.json`, 3600);
      const areas = body && body.cities;
      if (areas) {
        const valid = areas[city];
        if (!valid) return redirect(request.url, `/${lang}/yields`, 301, false);
        if (district && !valid.includes(district)) return redirect(request.url, `/${lang}/yield/${city}`, 301, false);
      }
    }

    m = path.match(/^\/(en|ko|th)\/district\/(.+)$/);
    if (m) {
      const [, lang, raw] = m;
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch {}
      if (decoded === "wang-thong-lang") return redirect(request.url, `/${lang}/district/wang-thonglang`, 308);
      const canonical = decoded.trim().toLowerCase().replace(/[\s_-]+/g, "-");
      if (canonical && canonical !== raw) return redirect(request.url, `/${lang}/district/${canonical}`, 308);
    }
    m = path.match(/^\/(en|ko|th)\/flood\/wang-thong-lang$/);
    if (m) return redirect(request.url, `/${m[1]}/flood/wang-thonglang`, 308);

    m = path.match(/^\/(en|ko|th)\/condo\/([^/]+)$/);
    if (m && SLUG_REDIRECTS.has(m[2])) return redirect(request.url, `/${m[1]}/condo/${SLUG_REDIRECTS.get(m[2])}`, 308);

    // Anything else: an on-demand page the export does not hold, a typo.
    return fromOrigin(request);
  },
};
