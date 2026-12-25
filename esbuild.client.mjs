// Bundles the LAN page's browser client into plugins/flashcards/client/.
//
// This is a second, separate bundle from main.js on purpose: main.js runs inside
// Obsidian (CommonJS, needs `obsidian`), while app.js runs in a phone browser
// (IIFE, must not reference a single Node builtin). Mixing them would either drag
// the plugin's Obsidian dependency into the browser or leave the page without the
// FSRS code it needs.
//
// The output directory is checked in as documentation of what a phone receives;
// it is rebuilt by `npm run build`.
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "client");
const PUBLIC = path.join(HERE, "src", "web", "client", "public");

const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");

fs.mkdirSync(OUT, { recursive: true });

const options = {
  bundle: true,
  format: "iife",
  target: "es2020",
  platform: "browser",
  sourcemap: production ? false : "inline",
  minify: production,
  treeShaking: true,
  logLevel: "info",
  // Nothing here may reach for Node. If a shared module ever grows an
  // `node:fs` import, the browser build has to fail loudly instead of
  // shipping a page that throws on load.
  external: [],
  define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") },
};

async function copyPublic() {
  for (const name of fs.readdirSync(PUBLIC)) {
    fs.copyFileSync(path.join(PUBLIC, name), path.join(OUT, name));
  }
}

if (watch) {
  const context = await esbuild.context({
    ...options,
    entryPoints: [path.join(HERE, "src", "web", "client", "main.ts")],
    outfile: path.join(OUT, "app.js"),
  });
  await context.watch();
  await esbuild.build({
    ...options,
    entryPoints: [path.join(HERE, "src", "web", "client", "styles.css")],
    outfile: path.join(OUT, "app.css"),
  });
  await copyPublic();
  console.log("watching src/web/client/ ...");
  // The stylesheet is not watched by the JS context; a cheap poll keeps the
  // design loop usable without a second watcher process.
  fs.watch(path.join(HERE, "src", "web", "client", "styles.css"), () => {
    void esbuild.build({
      ...options,
      entryPoints: [path.join(HERE, "src", "web", "client", "styles.css")],
      outfile: path.join(OUT, "app.css"),
    });
  });
} else {
  await esbuild.build({
    ...options,
    entryPoints: [path.join(HERE, "src", "web", "client", "main.ts")],
    outfile: path.join(OUT, "app.js"),
  });
  await esbuild.build({
    ...options,
    entryPoints: [path.join(HERE, "src", "web", "client", "styles.css")],
    outfile: path.join(OUT, "app.css"),
  });
  await copyPublic();
  const js = fs.statSync(path.join(OUT, "app.js")).size;
  const css = fs.statSync(path.join(OUT, "app.css")).size;
  console.log(`client built: app.js ${(js / 1024).toFixed(1)}kb, app.css ${(css / 1024).toFixed(1)}kb`);
}
