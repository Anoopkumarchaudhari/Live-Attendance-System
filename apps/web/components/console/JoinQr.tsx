"use client";

import { useState } from "react";
import { authedFetch, invalidate, useApi } from "../../lib/useApi";
import { formatDate } from "../../lib/dates";
import { useAlert } from "../ui/AlertDialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Drawer } from "../ui/Drawer";
import { QrSvg, printQrPoster } from "../ui/QrSvg";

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
    return <p className="text-body text-absent">{link.error}</p>;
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

/** A one-page poster: the code, the company's name and one line of instructions. */
function printPoster(url: string, companyName: string): Promise<void> {
  return printQrPoster({
    url,
    title: `Join ${companyName}`,
    above: "Scan with your phone camera or Google Lens.",
    below: "Fill in your name, email and a password, then wait for approval.",
  });
}
