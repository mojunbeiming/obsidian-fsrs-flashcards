/**
 * The shell the phone receives.
 *
 * It is deliberately almost empty. The page used to be one inline HTML string
 * with its own CSS and JavaScript, because that shipped in a single file with no
 * build step -- and the cost was a 400-line string no tool could check. The
 * client is now a real bundle (src/web/client) served from disk, so this file's
 * only job is to point at it with a version, keep the document honest (no
 * remote origin, no inline script, no inline style) and give a browser that
 * lost the bundle something readable instead of a white screen.
 */

export interface AppHtmlInput {
  serverName: string;
  version: string;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderLanApp(input: AppHtmlInput): string {
  const title = escapeHtml(input.serverName || "闪卡复习");
  const version = escapeHtml((input.version || "0").replace(/[^0-9A-Za-z._-]/g, ""));
  return "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
    + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover,maximum-scale=1\">"
    + "<meta name=\"theme-color\" content=\"#f7f5f0\">"
    + "<meta name=\"color-scheme\" content=\"light dark\">"
    + "<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">"
    + "<meta name=\"mobile-web-app-capable\" content=\"yes\">"
    + "<title>" + title + "</title>"
    + "<link rel=\"manifest\" href=\"/manifest.webmanifest\">"
    + "<link rel=\"stylesheet\" href=\"/client/app.css?v=" + version + "\">"
    + "<link rel=\"icon\" href=\"/client/icon.svg\" type=\"image/svg+xml\">"
    + "</head><body><div id=\"app\"><div class=\"boot\">正在载入复习界面…</div></div>"
    + "<noscript><p class=\"boot\">这个页面需要 JavaScript。请在浏览器设置里允许后重新打开。</p></noscript>"
    + "<script src=\"/client/app.js?v=" + version + "\" defer></script>"
    + "</body></html>";
}
