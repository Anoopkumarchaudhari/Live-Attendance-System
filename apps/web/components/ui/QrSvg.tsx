'use client';

import QRCode from 'qrcode';

/**
 * A QR code drawn from the module matrix: one rect per run of dark modules in a row, so a
 * typical symbol is a few dozen nodes rather than hundreds. Black on white, which every
 * scanner reads in both themes. Shared by "QR to join" and "Get the app".
 */
export function QrSvg({ text, label }: { text: string; label: string }) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const runs: { x: number; y: number; w: number }[] = [];
  for (let y = 0; y < n; y += 1) {
    let start = -1;
    for (let x = 0; x <= n; x += 1) {
      const dark = x < n && qr.modules.get(y, x) === 1;
      if (dark && start < 0) start = x;
      if (!dark && start >= 0) {
        runs.push({ x: start, y, w: x - start });
        start = -1;
      }
    }
  }
  // A two-module quiet zone, which scanners need to find the code's edges.
  const pad = 2;
  return (
    <svg
      aria-label={label}
      role="img"
      viewBox={`${-pad} ${-pad} ${n + pad * 2} ${n + pad * 2}`}
      shapeRendering="crispEdges"
      className="block h-auto w-full"
    >
      <rect x={-pad} y={-pad} width={n + pad * 2} height={n + pad * 2} fill="#ffffff" />
      {runs.map((run, index) => (
        <rect key={index} x={run.x} y={run.y} width={run.w} height="1" fill="#000000" />
      ))}
    </svg>
  );
}

/**
 * A one-page poster in a window of its own: a heading, one line above the code, the code,
 * one line below it and the link in small print. The console pages are hidden from print,
 * and a poster wants nothing on it but this.
 */
export async function printQrPoster(poster: {
  url: string;
  title: string;
  above: string;
  below: string;
}): Promise<void> {
  const svg = await QRCode.toString(poster.url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
  const win = window.open('', '_blank', 'width=720,height=900');
  if (!win) return;
  const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  win.document.write(`<!doctype html>
<html><head><meta charset="utf-8"><title>${escape(poster.title)}</title>
<style>
  body { font-family: system-ui, sans-serif; text-align: center; margin: 48px; color: #111; }
  h1 { font-size: 32px; margin: 0 0 8px; }
  p { font-size: 18px; margin: 8px 0; }
  .qr { width: 420px; height: 420px; margin: 24px auto; }
  .qr svg { width: 100%; height: 100%; }
  .link { font-family: ui-monospace, monospace; font-size: 13px; color: #555; word-break: break-all; }
</style></head>
<body>
  <h1>${escape(poster.title)}</h1>
  <p>${escape(poster.above)}</p>
  <div class="qr">${svg}</div>
  <p>${escape(poster.below)}</p>
  <p class="link">${escape(poster.url)}</p>
  <script>window.onload = function () { window.print(); };</script>
</body></html>`);
  win.document.close();
}
