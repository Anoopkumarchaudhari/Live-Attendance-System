"use client";

import { useCallback, useEffect, useState } from "react";
import type { AppPlatform, AppPlatformSummary, AppRelease } from "@liveattendance/shared";
import { ApiError, apiFetch } from "../../../lib/api";
import { Button, Card } from "../../../components/ui/primitives";
import { Field, Select, Textarea } from "../../../components/ui/Form";

/**
 * THE VISION APP'S RELEASES — apps/mobile/DEVELOPMENT.md, phase 2.
 *
 * Three jobs: publish a build so phones offer "Update now", pull one that turned out
 * broken, and set the oldest build the API still accepts. The third is the one that can
 * lock people out, so it shows how many phones each build is still on, right where the
 * number is typed. The server also refuses a minimum no published build meets.
 */

const PLATFORM_LABEL: Record<AppPlatform, string> = { android: "Android", ios: "iPhone" };

function size(bytes: number | null): string {
  if (bytes === null) return "—";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function date(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AppReleasesPanel({ base, onSignedOut }: { base: string; onSignedOut: () => void }) {
  const [platforms, setPlatforms] = useState<AppPlatformSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof ApiError && err.status === 401) return onSignedOut();
      setError(err instanceof ApiError ? err.message : fallback);
    },
    [onSignedOut],
  );

  const load = useCallback(async () => {
    try {
      const result = await apiFetch<{ platforms: AppPlatformSummary[] }>(`${base}/app-releases`);
      setPlatforms(result.platforms);
      setError(null);
    } catch (err) {
      fail(err, "Could not read the releases.");
    }
  }, [base, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-lg font-semibold text-brand-ink">App releases</h2>
        <p className="mt-0.5 max-w-2xl text-label text-ink3">
          Builds of the Vision app. Publishing one makes every phone offer &ldquo;Update
          now&rdquo;. The minimum is the oldest build still allowed: phones older than it
          must update before they can be used.
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-card border border-absent/40 bg-surface p-3 text-body text-absent">
          {error}
        </p>
      )}

      <PublishForm base={base} onPublished={load} onError={fail} />

      {!platforms ? (
        <p className="text-body text-ink3">Loading…</p>
      ) : (
        platforms.map((p) => (
          <PlatformCard key={p.platform} base={base} summary={p} onChanged={load} onError={fail} />
        ))
      )}
    </div>
  );
}

function PublishForm({
  base,
  onPublished,
  onError,
}: {
  base: string;
  onPublished: () => Promise<void>;
  onError: (err: unknown, fallback: string) => void;
}) {
  const [platform, setPlatform] = useState<AppPlatform>("android");
  const [versionCode, setVersionCode] = useState("");
  const [versionName, setVersionName] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const code = Number(versionCode);
  const ready = Number.isInteger(code) && code > 0 && /^\d+\.\d+\.\d+$/.test(versionName) && url.length > 8;

  const publish = async () => {
    setBusy(true);
    setDone(null);
    try {
      const { release } = await apiFetch<{ release: AppRelease }>(`${base}/app-releases`, {
        method: "POST",
        body: { platform, versionCode: code, versionName, url, notes },
      });
      setDone(
        `Published ${release.versionName} (build ${release.versionCode})` +
          (release.sizeBytes ? `, ${size(release.sizeBytes)}.` : "."),
      );
      setVersionCode("");
      setVersionName("");
      setUrl("");
      setNotes("");
      await onPublished();
    } catch (err) {
      onError(err, "Could not publish the release.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Publish a build">
      <div className="grid gap-4 md:grid-cols-2">
        <Select
          label="Platform"
          value={platform}
          onChange={(v) => setPlatform(v as AppPlatform)}
          options={[
            { value: "android", label: "Android (.apk)" },
            { value: "ios", label: "iPhone (App Store)" },
          ]}
          placeholder={false}
        />
        <Field
          label="Build number"
          value={versionCode}
          onChange={setVersionCode}
          inputMode="numeric"
          hint="android.versionCode in app.config.ts. Must be higher than every build before it."
        />
        <Field
          label="Version"
          value={versionName}
          onChange={setVersionName}
          placeholder="1.0.1"
          hint="What people read. Three numbers."
        />
        <Field
          label={platform === "android" ? "Link to the .apk" : "App Store link"}
          value={url}
          onChange={setUrl}
          placeholder={
            platform === "android"
              ? "https://vision303.duckdns.org/app/vision-1.0.1.apk"
              : "https://apps.apple.com/app/…"
          }
          hint={
            platform === "android"
              ? "Upload the file first. The server downloads it once to work out its checksums."
              : undefined
          }
        />
      </div>
      <div className="mt-4">
        <Textarea
          label="What's new"
          value={notes}
          onChange={setNotes}
          optional
          maxLength={500}
          hint="Shown on the update prompt, in plain words."
        />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          onClick={() => void publish()}
          disabled={!ready || busy}
          disabledReason={busy ? "Downloading and checking the file…" : "Fill in the build number, version and link."}
        >
          {busy ? "Checking the file…" : "Publish"}
        </Button>
        {done && <p className="text-body text-present">{done}</p>}
      </div>
    </Card>
  );
}

function PlatformCard({
  base,
  summary,
  onChanged,
  onError,
}: {
  base: string;
  summary: AppPlatformSummary;
  onChanged: () => Promise<void>;
  onError: (err: unknown, fallback: string) => void;
}) {
  const [minimum, setMinimum] = useState(String(summary.minimumVersionCode));
  const [saving, setSaving] = useState(false);

  useEffect(() => setMinimum(String(summary.minimumVersionCode)), [summary.minimumVersionCode]);

  const wanted = Number(minimum);
  const valid = Number.isInteger(wanted) && wanted >= 0;
  /** Phones on a build below what is typed: the people the new minimum would stop. */
  const wouldBlock = valid
    ? summary.installs.filter((i) => i.versionCode < wanted).reduce((n, i) => n + i.phones, 0)
    : 0;
  const totalPhones = summary.installs.reduce((n, i) => n + i.phones, 0);

  const saveMinimum = async () => {
    if (
      wouldBlock > 0 &&
      !window.confirm(
        `${wouldBlock} phone${wouldBlock === 1 ? " is" : "s are"} on an older build and will have to update before using the app. Continue?`,
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      await apiFetch(`${base}/app-platforms/${summary.platform}/minimum`, {
        method: "PUT",
        body: { minimumVersionCode: wanted },
      });
      await onChanged();
    } catch (err) {
      onError(err, "Could not change the minimum.");
    } finally {
      setSaving(false);
    }
  };

  const withdraw = async (release: AppRelease) => {
    if (
      !window.confirm(
        `Withdraw ${release.versionName} (build ${release.versionCode})? Phones stop being offered it. Phones that already installed it keep it.`,
      )
    ) {
      return;
    }
    try {
      await apiFetch(`${base}/app-releases/${release.id}/withdraw`, { method: "POST" });
      await onChanged();
    } catch (err) {
      onError(err, "Could not withdraw the release.");
    }
  };

  return (
    <Card title={PLATFORM_LABEL[summary.platform]} meta={`${totalPhones} phones · 30 days`}>
      <div className="grid gap-6 lg:grid-cols-[1fr_2fr]">
        <div className="space-y-4">
          <div className="space-y-2">
            <Field
              label="Oldest build allowed"
              value={minimum}
              onChange={setMinimum}
              inputMode="numeric"
              hint="0 allows every build."
            />
            {wouldBlock > 0 && (
              <p className="text-label text-warn">
                {wouldBlock} phone{wouldBlock === 1 ? "" : "s"} would have to update first.
              </p>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void saveMinimum()}
              disabled={!valid || saving || wanted === summary.minimumVersionCode}
              disabledReason={saving ? "Saving…" : "Change the number to save it."}
            >
              Save minimum
            </Button>
          </div>

          <div>
            <h3 className="text-label font-semibold uppercase tracking-wide text-ink3">Phones by build</h3>
            {summary.installs.length === 0 ? (
              <p className="mt-1 text-body text-ink3">No phones seen yet.</p>
            ) : (
              <ul className="mt-1 space-y-1 text-body">
                {summary.installs.map((i) => (
                  <li key={i.versionCode} className="flex justify-between gap-3">
                    <span>Build {i.versionCode}</span>
                    <span className="tnum">{i.phones}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          {summary.releases.length === 0 ? (
            <p className="text-body text-ink3">Nothing published yet.</p>
          ) : (
            <table className="w-full min-w-[34rem] text-body">
              <thead>
                <tr className="border-b border-line text-left text-label uppercase tracking-wide text-ink3">
                  <th className="py-2 pr-3 font-medium">Version</th>
                  <th className="py-2 pr-3 text-right font-medium">Build</th>
                  <th className="py-2 pr-3 font-medium">Published</th>
                  <th className="py-2 pr-3 text-right font-medium">Size</th>
                  <th className="py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {summary.releases.map((release) => (
                  <tr key={release.id} className="border-b border-line/60 last:border-0">
                    <td className="py-2 pr-3">
                      <a href={release.url} className="font-medium text-brand-ink underline-offset-2 hover:underline">
                        {release.versionName}
                      </a>
                      {release.withdrawnAt && <span className="ml-2 text-label text-absent">withdrawn</span>}
                      {release.notes && <p className="text-label text-ink3">{release.notes}</p>}
                    </td>
                    <td className="tnum py-2 pr-3 text-right">{release.versionCode}</td>
                    <td className="py-2 pr-3 text-ink2">{date(release.publishedAt)}</td>
                    <td className="tnum py-2 pr-3 text-right text-ink2">{size(release.sizeBytes)}</td>
                    <td className="py-2 text-right">
                      {!release.withdrawnAt && (
                        <button
                          type="button"
                          onClick={() => void withdraw(release)}
                          className="btn btn-ghost btn-sm text-absent"
                        >
                          Withdraw
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </Card>
  );
}
