'use client';

import { useEffect, useState } from 'react';
import { env } from '../../lib/env';
import {
  ANDROID_VERSION_PATH,
  androidAppSteps,
  latestDownload,
  type AndroidDownload,
} from '../../lib/androidApp';
import { detectBrowser, type Platform } from '../../lib/pwa';
import { QrSvg, printQrPoster } from '../ui/QrSvg';
import { StepList } from './StepList';

/**
 * The Vision app for Android on /install: the download and its steps on an Android phone,
 * and on a computer a QR code of this page (with a printable poster) so an owner can put
 * it in front of staff. Nothing at all before the first build is published.
 *
 * THE PHONE SEES A RESERVED BOX while the version is fetched, not nothing: the website's
 * install button sits directly below, and pushing it down under a thumb already on its
 * way is exactly what InstallGuide takes care to avoid. Before the first release the box
 * closes once; after it, it is replaced by a card of about the same height.
 */
export function AndroidApp() {
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [userAgent, setUserAgent] = useState('');
  const [download, setDownload] = useState<AndroidDownload | null | undefined>(undefined);

  useEffect(() => {
    setPlatform(detectBrowser(navigator.userAgent, navigator.maxTouchPoints).platform);
    setUserAgent(navigator.userAgent);
    let alive = true;
    void fetch(ANDROID_VERSION_PATH)
      .then((response) => (response.ok ? response.json() : null))
      .then((json: unknown) => {
        if (alive) setDownload(latestDownload(json));
      })
      .catch(() => {
        // No signal or no API: the website's own install steps below still work.
        if (alive) setDownload(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  const appName = env.NEXT_PUBLIC_APP_NAME;

  if (platform === 'android') {
    if (download === undefined) return <div className="mt-10 min-h-[20rem]" aria-hidden="true" />;
    if (download === null) return null;
    return <AndroidCard download={download} appName={appName} userAgent={userAgent} />;
  }

  // A computer: the way to get the page onto staff phones. An iPhone or iPad gets nothing
  // here, because the .apk cannot be installed there.
  if ((platform === 'windows' || platform === 'macos' || platform === 'unknown') && download) {
    return <ShareCard download={download} appName={appName} />;
  }
  return null;
}

function AndroidCard({
  download,
  appName,
  userAgent,
}: {
  download: AndroidDownload;
  appName: string;
  userAgent: string;
}) {
  const steps = androidAppSteps(appName, userAgent);
  return (
    <section className="mt-10 rounded-card border border-line bg-surface p-5 sm:p-6">
      <p className="font-mono text-label uppercase tracking-[0.12em] text-ink3">Android phones</p>
      <h2 className="mt-1 font-display text-h2 font-bold uppercase tracking-wide text-brand-ink">
        The {appName} app
      </h2>
      <p className="mt-2 text-body text-ink2">
        Checks you in by itself when you arrive at work, if your company has turned that on,
        and keeps a check-in made with no signal until it can be sent.
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <a href={download.url} download className="btn btn-primary btn-lg">
          Download {appName} {download.versionName}
        </a>
        {download.size && <span className="text-body text-ink3">{download.size}</span>}
      </div>

      <div className="mt-6">
        <StepList steps={steps} />
      </div>

      <p className="mt-5 border-t border-line pt-4 text-label text-ink3">
        It asks for your location when you check in or out, and for location &ldquo;all the
        time&rdquo; only if you turn on automatic check-in. New versions are announced inside
        the app: tap Update now. You can also install the website instead, below.
      </p>
    </section>
  );
}

function ShareCard({ download, appName }: { download: AndroidDownload; appName: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => setUrl(`${window.location.origin}/install`), []);
  if (!url) return null;
  return (
    <section className="mt-10 flex flex-col gap-5 rounded-card border border-line bg-surface p-5 sm:flex-row sm:items-center sm:p-6">
      <div className="mx-auto w-40 shrink-0 border border-line bg-surface p-2 sm:mx-0">
        <QrSvg text={url} label={`QR code to get the ${appName} app`} />
      </div>
      <div className="min-w-0">
        <h2 className="font-display text-h2 font-bold uppercase tracking-wide text-brand-ink">
          The {appName} app for Android
        </h2>
        <p className="mt-2 text-body text-ink2">
          Version {download.versionName}
          {download.size ? ` · ${download.size}` : ''}. Staff scan this code with their
          phone camera to open this page and download it. iPhones use the website, installed
          with the steps below.
        </p>
        <button
          type="button"
          onClick={() =>
            void printQrPoster({
              url,
              title: `Get the ${appName} app`,
              above: 'Scan with your phone camera or Google Lens.',
              below: 'Android: tap Download and follow the steps. iPhone: follow the steps for iPhone.',
            })
          }
          className="btn btn-secondary mt-4"
        >
          Print a poster
        </button>
      </div>
    </section>
  );
}
