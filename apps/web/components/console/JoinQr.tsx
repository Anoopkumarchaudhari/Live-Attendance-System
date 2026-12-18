"use client";

import QRCode from "qrcode";
import { useState } from "react";
import { authedFetch, invalidate, useApi } from "../../lib/useApi";
import { formatDate } from "../../lib/dates";
import { useAlert } from "../ui/AlertDialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Drawer } from "../ui/Drawer";

/**
 * "QR to join" — the owner's half of joining by QR code (0042).
 *
 * A new employee scans this with their phone's camera, Google Lens or any QR app; it
 * opens /join/<token>, where they type a name, an email and a password and land in the
 * approval queue. The company code and its four-step form keep working beside it.
 *
 * THE LINK IS BUILT FROM THIS PAGE'S OWN ADDRESS, so the code always points at the host
 * the owner is actually using, with no server setting to keep in step with the domain.
 */

const PATH = "/owner/join-link";

interface JoinLink {
  token: string;
  createdAt: string;
  companyName: string;
}

function joinUrl(token: string): string {
  return `${window.location.origin}/join/${token}`;
}

/** The button for the roster's toolbar, and the panel it opens. */
export function JoinQrButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn btn-secondary h-11">
        QR to join
      </button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Add staff with a QR code">
        {open && <JoinQrPanel />}
      </Drawer>
    </>
  );
}

function JoinQrPanel() {
  const alert = useAlert();
  const link = useApi<JoinLink>(PATH);
  const [copied, setCopied] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotating, setRotating] = useState(false);

  if (link.error) {
    return <p className="text-body text-leave">{link.error}</p>;
  }
  if (!link.data) {
    return <div className="mx-auto aspect-square w-full max-w-xs animate-pulse bg-raised" aria-hidden="true" />;
  }

  const { token, createdAt, companyName } = link.data;
  const url = joinUrl(token);

  const copy = () => {
    // `.catch`: the clipboard refuses on an http office LAN and in some in-app browsers.
    // The link is `select-all` beside the button, so a long-press still works.
    void navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  const rotate = () => {
    setRotating(true);
    void alert
      .run(async () => {
        await authedFetch(`${PATH}/rotate`, { method: "POST" });
        invalidate(PATH);
        link.reload();
        alert.show({
          tone: "success",
          title: "New QR code ready",
          message: "The old code no longer works. Print or share this one instead.",
        });
      })
      .finally(() => {
        setRotating(false);
        setConfirmRotate(false);
      });
  };

  return (
    <div className="space-y-5">
      <p className="text-body text-ink2">
        New staff scan this with their phone camera or Google Lens, then fill in their
        name, email and a password. Their request appears under Requests for you to approve.
      </p>

      <div className="mx-auto w-full max-w-xs border border-line bg-surface p-3">
        <QrSvg text={url} label={`QR code to join ${companyName}`} />
      </div>

      <div>
        <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
          Link
        </span>
        <p className="mt-1 select-all break-all bg-raised px-3 py-2 font-mono text-body text-ink">
          {url}
        </p>
        <span role="status" className="sr-only">
          {copied ? "Join link copied to clipboard" : ""}
        </span>
      </div>

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={copy} className="btn btn-secondary flex-1">
          {copied ? "Copied" : "Copy link"}
        </button>
        <button
          type="button"
          onClick={() => void printPoster(url, companyName)}
          className="btn btn-primary flex-1"
        >
          Print
        </button>
      </div>

      <div className="border-t border-line pt-4">
        <p className="text-body text-ink3">
          In use since {formatDate(createdAt)}. If it has been shared somewhere it should
          not be, make a new one — the old code stops working at once.
        </p>
        <button
          type="button"
          onClick={() => setConfirmRotate(true)}
          className="btn btn-secondary btn-sm mt-3"
        >
          Make a new code
        </button>
      </div>

      <ConfirmDialog
        open={confirmRotate}
        destructive
        title="Make a new QR code?"
        message={
          "Every printed or shared copy of the current code will stop working " +
          "immediately. Anyone who has already asked to join is not affected."
        }
        confirmLabel="Make a new code"
        busy={rotating}
        busyLabel="Making…"
        onConfirm={rotate}
        onCancel={() => setConfirmRotate(false)}
      />
    </div>
  );
}

/**
 * The QR drawn from the module matrix: one rect per run of dark modules in a row, so a
 * typical symbol is a few dozen nodes rather than hundreds. Dark on the surface colour,
 * which every scanner reads in both themes.
 */
function QrSvg({ text, label }: { text: string; label: string }) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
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
 * A one-page poster in a window of its own. The console page itself is hidden from print
 * (`print:hidden` on the roster), and a poster wants nothing on it but the code, the
 * company's name and one line of instructions.
 */
async function printPoster(url: string, companyName: string): Promise<void> {
  const svg = await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 2 });
  const win = window.open("", "_blank", "width=720,height=900");
  if (!win) return;
  const escape = (value: string) =>
    value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  win.document.write(`<!doctype html>
<html><head><meta charset="utf-8"><title>Join ${escape(companyName)}</title>
<style>
  body { font-family: system-ui, sans-serif; text-align: center; margin: 48px; color: #111; }
  h1 { font-size: 32px; margin: 0 0 8px; }
  p { font-size: 18px; margin: 8px 0; }
  .qr { width: 420px; height: 420px; margin: 24px auto; }
  .qr svg { width: 100%; height: 100%; }
  .link { font-family: ui-monospace, monospace; font-size: 13px; color: #555; word-break: break-all; }
</style></head>
<body>
  <h1>Join ${escape(companyName)}</h1>
  <p>Scan with your phone camera or Google Lens.</p>
  <div class="qr">${svg}</div>
  <p>Fill in your name, email and a password, then wait for approval.</p>
  <p class="link">${escape(url)}</p>
  <script>window.onload = function () { window.print(); };</script>
</body></html>`);
  win.document.close();
}
