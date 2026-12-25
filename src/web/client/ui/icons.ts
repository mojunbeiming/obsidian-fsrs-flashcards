/**
 * Inline SVG icons.
 *
 * Bundled rather than fetched: the phone may be on a LAN with no internet, and
 * an icon that needs a CDN is an icon that silently disappears there. All paths
 * are stroke drawings on a 24×24 grid so weight stays consistent.
 */

const PATHS: Record<string, string> = {
  home: "M4 11.2 12 4l8 7.2V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z",
  cards: "M6 4h11a2 2 0 0 1 2 2v10M4 8h11a2 2 0 0 1 2 2v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z",
  tasks: "M4 6h3v3H4zM4 15h3v3H4zM10 7.5h10M10 16.5h10M4 11h3M10 11h10",
  stats: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  mine: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  flame: "M12 3s5 4.2 5 9a5 5 0 0 1-10 0c0-2 1-3 1-3s.6 1.8 2 2.5C10 8.5 12 3 12 3z",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2",
  check: "M4 12.5 9 17.5 20 6.5",
  x: "M5 5l14 14M19 5L5 19",
  back: "M15 5l-7 7 7 7",
  refresh: "M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4",
  download: "M12 4v11m0 0 4.5-4.5M12 15 7.5 10.5M5 19h14",
  upload: "M12 20V9m0 0 4.5 4.5M12 9 7.5 13.5M5 5h14",
  wifiOff: "M3 3l18 18M8.6 8.9A8.6 8.6 0 0 1 20 10M4 10a9 9 0 0 1 2.2-1.4M9.4 13.2a4.4 4.4 0 0 1 5.2.7M12 18h.01",
  alert: "M12 3 2.8 20h18.4zM12 9v4.5M12 17h.01",
  chevron: "M9 5l7 7-7 7",
  spark: "M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1",
  book: "M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 5.5v15",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14",
  // Six dots: the "this row can be dragged" affordance.
  grip: "M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01",
  plus: "M12 5v14M5 12h14",
  // Three dots: "everything that did not fit in the bar".
  more: "M6 12h.01M12 12h.01M18 12h.01",
  // Focus mode: frame corners around the one thing being looked at.
  focus: "M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  expand: "M4 9V4h5M20 15v5h-5M20 9V4h-5M4 15v5h5",
  shrink: "M9 4v5H4M15 20v-5h5M15 4v5h5M9 20v-5H4",
  // Display modes: detailed rows, a wall of cards, dense rows.
  viewList: "M4 5h3v3H4zM10 6.5h10M4 10.5h3v3H4zM10 12h10M4 16h3v3H4zM10 17.5h10",
  viewGrid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  viewCompact: "M4 6h16M4 10h16M4 14h16M4 18h16",
};

export function icon(name: keyof typeof PATHS | string, size = 22): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name] ?? PATHS.cards);
  svg.appendChild(path);
  return svg;
}
