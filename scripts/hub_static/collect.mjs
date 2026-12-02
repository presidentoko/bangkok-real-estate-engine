// Copy the hub export build's output into the layout the Workers serve.
//
//   node scripts/hub_static/collect.mjs <web/.next> <web/public> <out>
//
// <out>/site/<path>.html       every page: en.html is /en, en/district/x.html
//                              is /en/district/x (html_handling
//                              auto-trailing-slash)
// <out>/site/<file>            sitemaps, robots.txt, llms.txt, rss.xml,
//                              ads.txt, icon.svg (route handlers, from .body)
//                              and the files in web/public
// <out>/cfh/cfh/_next/static   the build's JS/CSS (assetPrefix /cfh)
//
// Each of site and cfh is one Worker's assets root, and a file's path under it
// is its URL path, hence the doubled cfh segment.
//
// A page whose .meta records a non-200 status is skipped (notFound() firing
// mid-build because a Supabase error resolved a row to nothing), and the run
// fails if more than 2% were skipped; the workflow also refuses to deploy a
// short export, so a bad build leaves the previous pages serving.
import fs from "node:fs";
import path from "node:path";

const [nextDir, publicDir, outDir] = process.argv.slice(2);
if (!nextDir || !publicDir || !outDir) {
  console.error("usage: collect.mjs <web/.next> <web/public> <out>");
  process.exit(2);
}

const app = path.join(nextDir, "server", "app");
const site = path.join(outDir, "site");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(site, { recursive: true });

const LANGS = ["en", "ko", "th"];
let copied = 0;
const skipped = [];

function status(base) {
  const m = base + ".meta";
  return fs.existsSync(m) ? JSON.parse(fs.readFileSync(m, "utf8")).status : undefined;
}

function walkHtml(dir, rel) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const r = path.posix.join(rel, ent.name);
    if (ent.isDirectory()) {
      if (r === `${rel === "" ? "" : rel + "/"}condo` || r.endsWith("/condo")) continue; // own Workers
      walkHtml(abs, r);
    } else if (ent.name.endsWith(".html")) {
      const s = status(abs.slice(0, -5));
      if (s && s !== 200) {
        skipped.push(`${r} (${s})`);
        continue;
      }
      const dst = path.join(site, r);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(abs, dst);
      copied++;
    }
  }
}

for (const lang of LANGS) {
  const top = path.join(app, `${lang}.html`);
  if (fs.existsSync(top)) {
    fs.copyFileSync(top, path.join(site, `${lang}.html`));
    copied++;
  } else {
    skipped.push(`${lang}.html (missing)`);
  }
  const dir = path.join(app, lang);
  if (fs.existsSync(dir)) walkHtml(dir, lang);
}

// Route handlers: robots.txt.body -> robots.txt, sitemap-condos/0.xml.body ->
// sitemap-condos/0.xml. Only the top level and sitemap-condos/, so the route
// groups' own folders are not swept in.
let handlers = 0;
function copyBodies(dir, rel) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith(".body")) continue;
    const base = path.join(dir, ent.name.slice(0, -5));
    if (status(base) && status(base) !== 200) {
      skipped.push(`${rel}${ent.name} (${status(base)})`);
      continue;
    }
    const dst = path.join(site, rel, ent.name.slice(0, -5));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(dir, ent.name), dst);
    handlers++;
  }
}
copyBodies(app, "");
if (fs.existsSync(path.join(app, "sitemap-condos"))) copyBodies(path.join(app, "sitemap-condos"), "sitemap-condos");

// web/public, except u/ (the uuid map, read from GitHub raw by the Workers).
for (const ent of fs.readdirSync(publicDir, { withFileTypes: true })) {
  if (ent.name === "u") continue;
  const src = path.join(publicDir, ent.name);
  fs.cpSync(src, path.join(site, ent.name), { recursive: true });
}

fs.cpSync(path.join(nextDir, "static"), path.join(outDir, "cfh", "cfh", "_next", "static"), {
  recursive: true,
});
fs.writeFileSync(
  path.join(outDir, "cfh", "_headers"),
  "/cfh/_next/static/*\n  Cache-Control: public, max-age=31536000, immutable\n",
);

// Workers answer an .html file with a bare "text/html"; Vercel sent
// "text/html; charset=utf-8". The pages carry <meta charSet>, but a Thai or
// Korean page whose encoding is guessed is not a risk worth carrying for one
// header. Only pages live under /<lang>/ (the export holds no other file
// there), so one rule per locale covers them.
fs.writeFileSync(
  path.join(site, "_headers"),
  LANGS.map((l) => `/${l}\n  Content-Type: text/html; charset=utf-8\n/${l}/*\n  Content-Type: text/html; charset=utf-8\n`).join(""),
);

console.log(`[collect] ${copied} pages, ${handlers} route-handler files, skipped ${skipped.length}`);
for (const s of skipped.slice(0, 20)) console.log(`   skipped ${s}`);
if (copied + skipped.length > 0 && skipped.length / (copied + skipped.length) > 0.02) {
  console.error("[collect] more than 2% of pages were not 200 -- failing the run");
  process.exit(1);
}
