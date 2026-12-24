"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { preconnect } from "react-dom";
import {
  APIProvider,
  Map,
  useMap,
  type MapMouseEvent,
} from "@vis.gl/react-google-maps";
import { env } from "../../lib/env";
import { useOptionalPermission } from "../ui/PermissionDialog";
import { currentPosition } from "../../lib/geolocate";
import { CONTROL } from "../ui/Form";

/**
 * §8.7 rule 3 — the office centre, set on a map.
 *
 * The point of a map here is that a geofence is a place, not a pair of numbers. An
 * owner asked to type 28.6139 / 77.2090 cannot tell a correct value from a
 * transposed one, and a mistake is invisible until staff cannot punch in.
 *
 * THE MAP IS NOT THE ONLY WAY IN. Google Maps needs a billed API key, may be blocked
 * on a corporate network, and is a third-party script that can simply fail to load.
 * The latitude and longitude inputs are always present and always authoritative — the
 * map writes into them, so an owner without Maps is inconvenienced rather than
 * stopped, and the feature does not silently become unusable.
 */

export interface GeofenceValue {
  label: string | null;
  lat: number | null;
  lng: number | null;
  radiusM: number;
}

/**
 * STARTS THE MAP DOWNLOADING BEFORE ANYBODY OPENS IT. Renders nothing.
 *
 * The map lives inside a collapsed card, and the Google Maps script — a few hundred KB,
 * from a third-party origin — used to be requested only when that card was opened, so the
 * owner clicked and then watched an empty grey box. Mounted on the Rules page once its own
 * data has loaded, this fetches the script while the owner is still reading the page.
 *
 * It costs no map load on the bill: Google charges per map CREATED, and this creates none.
 * The provider's loader is a page-wide singleton, so when the picker's own provider mounts
 * with the same key it finds the script already loaded and draws at once.
 */
export function MapsPreload() {
  const key = env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  // No key, no map — and nothing worth connecting to.
  if (key.length === 0) return null;
  // The script host, then the tiles and fonts host. Opening both connections now takes the
  // DNS and TLS round trips off the moment the map is shown.
  preconnect("https://maps.googleapis.com");
  preconnect("https://maps.gstatic.com", { crossOrigin: "anonymous" });
  return <APIProvider apiKey={key}>{null}</APIProvider>;
}

/** Somewhere to look when nothing is set yet. Not saved — only the view starts here. */
const FALLBACK_VIEW = { lat: 28.6139, lng: 77.209 };

const field =
  CONTROL;
const labelText = "block text-label font-medium text-ink2";

export function GeofencePicker({
  value,
  onChange,
}: {
  value: GeofenceValue;
  onChange: (next: Partial<GeofenceValue>) => void;
}) {
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  /** Optional so this renders outside a console layout — /preview, and any future harness. */
  const permission = useOptionalPermission();

  const hasKey = env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY.length > 0;
  const centre =
    value.lat !== null && value.lng !== null
      ? { lat: value.lat, lng: value.lng }
      : FALLBACK_VIEW;

  /**
   * "Use my current location" — the common case, because the owner is usually
   * standing in the office when they set this up.
   *
   * THROUGH `currentPosition` AND THE PERMISSION GUARD rather than a bare
   * `getCurrentPosition`. This used to be the one geolocation call in the app that dead-ended
   * on a refusal: it told the owner to drop a pin instead, which works, but it also meant
   * that an owner who had blocked location for this site — and could therefore not punch
   * either — was never told there was a switch to fix. Now the same dialog their staff get
   * appears here, and the fence is set from their real position when they allow it.
   *
   * The map fallback stays exactly as it was for everything that is NOT a refusal: a bad
   * signal indoors is not something a permission dialog can help with.
   */
  const useCurrentLocation = async () => {
    setLocating(true);
    setLocateError(null);
    try {
      const position = permission
        ? await permission.guard("location", () => currentPosition())
        : await currentPosition();
      onChange({
        // Six decimals is ~0.11 m — far finer than the fence and than GPS itself.
        // Storing the full float would put meaningless precision in the audit log.
        lat: Number(position.coords.latitude.toFixed(6)),
        lng: Number(position.coords.longitude.toFixed(6)),
      });
    } catch (err) {
      /*
       * `currentPosition` has already turned every one of these into a sentence written for
       * a person — permission, no fix, timeout, no geolocation at all — so it is shown as
       * it stands rather than replaced. The one thing added is what to do on THIS screen,
       * which the shared helper cannot know about.
       */
      setLocateError(
        `${err instanceof Error ? err.message : "Could not get a location fix."} You can ` +
          `also drop a pin on the map, or type the coordinates below.`,
      );
    } finally {
      setLocating(false);
    }
  };

  const setPoint = useCallback(
    (lat: number, lng: number) => {
      onChange({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    },
    [onChange],
  );

  return (
    <div className="space-y-4">
      <label className="block">
        <span className={labelText}>Location name</span>
        <input
          value={value.label ?? ""}
          onChange={(event) => onChange({ label: event.target.value })}
          maxLength={200}
          placeholder="Head office"
          className={field}
        />
      </label>

      {hasKey ? (
        <div className="overflow-hidden rounded-ctl border border-line">
          <APIProvider apiKey={env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY}>
            <Map
              // Uncontrolled camera: `defaultCenter` rather than `center`, so panning
              // the map does not fight a re-render every time a coordinate changes.
              defaultCenter={centre}
              defaultZoom={value.lat === null ? 11 : 17}
              gestureHandling="greedy"
              disableDefaultUI={false}
              mapTypeControl={false}
              streetViewControl={false}
              onClick={(event: MapMouseEvent) => {
                const point = event.detail.latLng;
                if (point) setPoint(point.lat, point.lng);
              }}
              style={{ width: "100%", height: "320px" }}
            >
              <CentreMarker
                lat={value.lat}
                lng={value.lng}
                radiusM={value.radiusM}
                onDrag={setPoint}
              />
            </Map>
          </APIProvider>
          <p className="border-t border-line px-3 py-2 text-label text-ink3">
            Tap the map to place the centre, or drag the pin. The shaded circle is the
            area staff can punch from.
          </p>
        </div>
      ) : (
        <p className="border-l-4 border-warn bg-warn-soft/18 px-4 py-3 text-body text-warn">
          The map needs <span className="font-mono">NEXT_PUBLIC_GOOGLE_MAPS_API_KEY</span>{" "}
          to be set. You can still set the centre by entering its coordinates below.
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <button
          type="button"
          onClick={() => void useCurrentLocation()}
          disabled={locating}
          className="btn btn-secondary"
        >
          {locating ? "Locating…" : "Use my current location"}
        </button>
        {(value.lat !== null || value.lng !== null) && (
          <button
            type="button"
            onClick={() => onChange({ lat: null, lng: null })}
            className="btn btn-secondary"
          >
            Clear location
          </button>
        )}
      </div>

      {locateError && (
        <p role="alert" className="text-label text-absent">
          {locateError}
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={labelText}>Latitude</span>
          <input
            type="number"
            step="0.000001"
            min={-90}
            max={90}
            value={value.lat ?? ""}
            onChange={(event) =>
              onChange({
                // Empty means "no location", which is a real state — coercing it to 0
                // would place the office in the Gulf of Guinea.
                lat: event.target.value === "" ? null : Number(event.target.value),
              })
            }
            className={`${field} tnum`}
          />
        </label>
        <label className="block">
          <span className={labelText}>Longitude</span>
          <input
            type="number"
            step="0.000001"
            min={-180}
            max={180}
            value={value.lng ?? ""}
            onChange={(event) =>
              onChange({
                lng: event.target.value === "" ? null : Number(event.target.value),
              })
            }
            className={`${field} tnum`}
          />
        </label>
      </div>

      {value.lat === null && value.lng === null && (
        <p className="text-label text-ink3">
          No location set. Punches are accepted from anywhere until you set one.
        </p>
      )}
    </div>
  );
}

/**
 * The pin and the radius ring.
 *
 * Drawn with the raw Maps SDK through `useMap()` rather than the library's components:
 * a Circle whose radius is in METRES has no React wrapper in this package, and the
 * ring is the part that makes the radius legible — a number in a slider does not tell
 * an owner whether the fence covers the car park.
 */
function CentreMarker({
  lat,
  lng,
  radiusM,
  onDrag,
}: {
  lat: number | null;
  lng: number | null;
  radiusM: number;
  onDrag: (lat: number, lng: number) => void;
}) {
  const map = useMap();
  const markerRef = useRef<google.maps.Marker | null>(null);
  const circleRef = useRef<google.maps.Circle | null>(null);
  // Kept in a ref so the drag listener is attached once and still calls the latest
  // handler — re-attaching on every render leaks listeners.
  const onDragRef = useRef(onDrag);
  onDragRef.current = onDrag;

  useEffect(() => {
    if (!map || lat === null || lng === null) {
      // Tear down when the location is cleared, or the pin outlives the value.
      markerRef.current?.setMap(null);
      circleRef.current?.setMap(null);
      markerRef.current = null;
      circleRef.current = null;
      return;
    }

    const position = { lat, lng };

    if (!markerRef.current) {
      markerRef.current = new google.maps.Marker({ map, position, draggable: true });
      markerRef.current.addListener("dragend", (event: google.maps.MapMouseEvent) => {
        const point = event.latLng;
        if (point) onDragRef.current(point.lat(), point.lng());
      });
    } else {
      markerRef.current.setPosition(position);
      markerRef.current.setMap(map);
    }

    if (!circleRef.current) {
      circleRef.current = new google.maps.Circle({
        map,
        center: position,
        radius: radiusM,
        // The brand blue at low alpha, matching the geofence card the employee sees.
        strokeColor: "#9C7A1A",
        strokeOpacity: 0.9,
        strokeWeight: 1.5,
        fillColor: "#D4A72C",
        fillOpacity: 0.12,
        clickable: false,
      });
    } else {
      circleRef.current.setCenter(position);
      circleRef.current.setRadius(radiusM);
      circleRef.current.setMap(map);
    }
  }, [map, lat, lng, radiusM]);

  // Detach on unmount, or the overlays stay on a map the component no longer owns.
  useEffect(
    () => () => {
      markerRef.current?.setMap(null);
      circleRef.current?.setMap(null);
    },
    [],
  );

  return null;
}
