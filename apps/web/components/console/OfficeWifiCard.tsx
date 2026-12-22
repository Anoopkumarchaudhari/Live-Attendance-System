'use client';

import { useState } from 'react';
import type { OfficeNetwork, OfficeWifiResponse } from '@liveattendance/shared';
import { RuleCard } from './RuleCard';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useAlert } from '../ui/AlertDialog';
import { CONTROL } from '../ui/Form';
import { authedFetch, useApi } from '../../lib/useApi';

/**
 * Rule 10, office Wi-Fi (migration 0046).
 *
 * ITS OWN DATA AND ITS OWN SAVES. The other nine cards share one draft and one PATCH of
 * /owner/rules; this one loads /owner/office-wifi and saves each change as it is made,
 * because a Wi-Fi name added or removed is a list operation, not a field in a form.
 *
 * WHAT THE OWNER IS TOLD, in the order they need it: what turning it on does (the app
 * checks people in by itself), that only the Vision app can read Wi-Fi, and how routers
 * get trusted (three people inside the area, or typed in by hand).
 */
export function OfficeWifiCard({ number }: { number: number }) {
  const { data, error, loading, reload } = useApi<OfficeWifiResponse>('/owner/office-wifi', {
    silent: true,
  });
  const alert = useAlert();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ssid, setSsid] = useState('');
  const [label, setLabel] = useState('');
  const [removing, setRemoving] = useState<OfficeNetwork | null>(null);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      const done = await alert.run(action);
      await reload();
      return done;
    } finally {
      setBusy(false);
    }
  }

  const setting = (body: { wifiPunch?: boolean; checkoutLocation?: boolean }) =>
    act(() => authedFetch('/owner/office-wifi/settings', { method: 'PUT', body }));

  async function addNetwork() {
    const name = ssid;
    if (!name.trim()) return;
    const done = await act(() =>
      authedFetch('/owner/office-wifi/networks', {
        method: 'POST',
        body: { ssid: name, ...(label.trim() ? { label: label.trim() } : {}) },
      }),
    );
    if (done !== undefined) {
      setSsid('');
      setLabel('');
    }
  }

  /*
   * A Designate Owner opening Rules: the Wi-Fi routes are the owner's alone (see
   * officeWifi.routes.ts), so the card is left out rather than shown broken.
   */
  const code = (error as { code?: string } | null)?.code;
  if (!data && (code === 'NOT_PERMITTED' || code === 'OWNER_ONLY' || code === 'READ_ONLY_ACCOUNT')) {
    return null;
  }

  const summary = !data
    ? error
      ? 'Could not load.'
      : 'Loading…'
    : `${data.wifiPunch ? `On, ${data.networks.length} Wi-Fi name${data.networks.length === 1 ? '' : 's'}` : 'Off'} · ` +
      (data.checkoutLocation ? 'check-out checked against the office area' : 'check-out from anywhere');

  return (
    <RuleCard
      title={`${number}. Office Wi-Fi`}
      meta={`Rule ${String(number).padStart(2, '0')}`}
      tone="brand"
      summary={summary}
      open={open}
      onToggle={() => setOpen((o) => !o)}
    >
      {loading && !data ? <p className="text-body text-ink3">Loading…</p> : null}
      {error && !data ? (
        <p className="text-body text-absent">
          Could not load the Wi-Fi settings.{' '}
          <button type="button" className="underline" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      ) : null}

      {data ? (
        <div className="space-y-5">
          <fieldset className="space-y-2">
            <Toggle
              checked={data.wifiPunch}
              disabled={busy}
              onChange={(on) => void setting({ wifiPunch: on })}
              title="Office Wi-Fi counts as being at the office"
              help={
                'On the office Wi-Fi, the office area is not needed, and the Vision app checks ' +
                'people in by itself when it opens. Only the Vision app can read Wi-Fi: the ' +
                'website keeps using GPS.'
              }
            />
            <Toggle
              checked={data.checkoutLocation}
              disabled={busy}
              onChange={(on) => void setting({ checkoutLocation: on })}
              title="Check the office area at check-out"
              help={
                data.checkoutLocation
                  ? 'People must be inside the office area (or on office Wi-Fi) to check out.'
                  : 'People can check out from anywhere, for example after they have left.'
              }
            />
          </fieldset>

          <div>
            <h3 className="text-body font-semibold text-ink">Office Wi-Fi names</h3>
            <p className="mt-1 text-label text-ink3">
              Add the name exactly as phones show it. A name alone proves nothing, because
              anyone can give a phone hotspot the same name. Each router is trusted once{' '}
              {data.trustAfterPeople} different people have checked in on it from inside the office
              area, or when you add its address yourself.
            </p>
            {!data.hasArea ? (
              <p className="mt-2 text-label text-warn">
                No office area is drawn yet (rule 5), so routers cannot be learned. Draw the area,
                or add router addresses by hand.
              </p>
            ) : null}

            <ul className="mt-3 space-y-3">
              {data.networks.map((network) => (
                <NetworkRow
                  key={network.id}
                  network={network}
                  trustAfter={data.trustAfterPeople}
                  busy={busy}
                  onRemove={() => setRemoving(network)}
                  onAddAccessPoint={(bssid) =>
                    act(() =>
                      authedFetch(`/owner/office-wifi/networks/${network.id}/access-points`, {
                        method: 'POST',
                        body: { bssid },
                      }),
                    )
                  }
                  onForget={(bssid) =>
                    void act(() =>
                      authedFetch(
                        `/owner/office-wifi/networks/${network.id}/access-points/${encodeURIComponent(bssid)}`,
                        { method: 'DELETE' },
                      ),
                    )
                  }
                />
              ))}
              {data.networks.length === 0 ? (
                <li className="text-body text-ink3">No Wi-Fi names yet.</li>
              ) : null}
            </ul>

            <form
              className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                void addNetwork();
              }}
            >
              <label className="block text-label font-medium text-ink2">
                Wi-Fi name
                <input
                  className={CONTROL}
                  value={ssid}
                  maxLength={32}
                  placeholder="Office-2F"
                  onChange={(e) => setSsid(e.target.value)}
                />
              </label>
              <label className="block text-label font-medium text-ink2">
                What you call it (optional)
                <input
                  className={CONTROL}
                  value={label}
                  maxLength={60}
                  placeholder="2nd floor"
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={busy || !ssid.trim()}>
                Add Wi-Fi
              </button>
            </form>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        destructive
        title={`Remove "${removing?.ssid ?? ''}"?`}
        message={
          'Phones on this Wi-Fi will be checked by GPS again. The routers learned under this ' +
          'name are forgotten too; if you add it back, they are learned again.'
        }
        confirmLabel="Remove"
        busy={busy}
        busyLabel="Removing…"
        onConfirm={() => {
          const network = removing;
          if (!network) return;
          void act(() => authedFetch(`/owner/office-wifi/networks/${network.id}`, { method: 'DELETE' })).then(
            () => setRemoving(null),
          );
        }}
        onCancel={() => setRemoving(null)}
      />
    </RuleCard>
  );
}

function Toggle({
  checked,
  disabled,
  onChange,
  title,
  help,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  title: string;
  help: string;
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 rounded-card border px-3 py-2.5 transition-colors ${
        checked ? 'border-brand bg-brand-wash' : 'border-line bg-surface hover:border-brand-sub/60'
      }`}
    >
      <input
        type="checkbox"
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <span className="block text-body font-medium text-ink">{title}</span>
        <span className="block text-label text-ink3">{help}</span>
      </span>
    </label>
  );
}

function NetworkRow({
  network,
  trustAfter,
  busy,
  onRemove,
  onAddAccessPoint,
  onForget,
}: {
  network: OfficeNetwork;
  trustAfter: number;
  busy: boolean;
  onRemove: () => void;
  onAddAccessPoint: (bssid: string) => Promise<unknown>;
  onForget: (bssid: string) => void;
}) {
  const [showPoints, setShowPoints] = useState(false);
  const [bssid, setBssid] = useState('');
  const trusted = network.accessPoints.filter((p) => p.trusted).length;
  const learning = network.accessPoints.length - trusted;

  return (
    <li className="rounded-card border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-body font-semibold text-ink">
            {network.ssid}
            {network.label ? <span className="font-normal text-ink3"> · {network.label}</span> : null}
          </p>
          <p className="text-label text-ink3">
            {trusted === 0 && learning === 0
              ? 'No routers yet: they are learned as people check in.'
              : `${trusted} router${trusted === 1 ? '' : 's'} trusted` +
                (learning ? `, ${learning} still learning` : '')}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn btn-secondary" onClick={() => setShowPoints((s) => !s)}>
            {showPoints ? 'Hide routers' : 'Routers'}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onRemove}>
            Remove
          </button>
        </div>
      </div>

      {showPoints ? (
        <div className="mt-3 space-y-2">
          {network.accessPoints.map((point) => (
            <div key={point.bssid} className="flex flex-wrap items-center justify-between gap-2 text-label">
              <span className="font-mono text-ink">{point.bssid}</span>
              <span className={point.trusted ? 'text-present' : 'text-ink3'}>
                {point.addedBy === 'owner'
                  ? 'Added by you'
                  : point.trusted
                    ? `Trusted · seen with ${point.people} people`
                    : `Learning · ${point.people} of ${trustAfter} people`}
              </span>
              <button
                type="button"
                className="text-absent underline"
                disabled={busy}
                onClick={() => onForget(point.bssid)}
              >
                Forget
              </button>
            </div>
          ))}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void onAddAccessPoint(bssid).then((done) => {
                if (done !== undefined) setBssid('');
              });
            }}
          >
            <label className="block flex-1 text-label font-medium text-ink2">
              Add a router by its address (on its label, or in its settings)
              <input
                className={CONTROL}
                value={bssid}
                placeholder="a4:2b:b0:11:22:33"
                onChange={(e) => setBssid(e.target.value)}
              />
            </label>
            <button type="submit" className="btn btn-secondary" disabled={busy || !bssid.trim()}>
              Add router
            </button>
          </form>
        </div>
      ) : null}
    </li>
  );
}
