"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  APIProvider,
  Map,
  useMap,
  type MapMouseEvent,
} from "@vis.gl/react-google-maps";
import { env } from "../../lib/env";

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

/** Somewhere to look when nothing is set yet. Not saved — only the view starts here. */
const FALLBACK_VIEW = { lat: 28.6139, lng: 77.209 };

const field =
  "mt-1.5 h-11 w-full border border-line bg-surface px-3 text-body text-ink";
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

  const hasKey = env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY.length > 0;
  const centre =
    value.lat !== null && value.lng !== null
      ? { lat: value.lat, lng: value.lng }
      : FALLBACK_VIEW;

  /**
   * "Use my current location" — the common case, because the owner is usually
   * standing in the office when they set this up.
   */
  const useCurrentLocation = () => {
    if (!("geolocation" in navigator)) {
      setLocateError("This device cannot report its location.");
      return;
    }
    setLocating(true);
    setLocateError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        onChange({
          // Six decimals is ~0.11 m — far finer than the fence and than GPS itself.
          // Storing the full float would put meaningless precision in the audit log.
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
        });
        setLocating(false);
      },
      (error) => {
        setLocateError(
          error.code === error.PERMISSION_DENIED
            ? "Location permission was refused. Drop a pin on the map instead, or type the coordinates."
            : "Could not get a location fix. Drop a pin on the map instead.",
        );
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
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
          onClick={useCurrentLocation}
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
        <p role="alert" className="text-label text-leave">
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
        strokeColor: "#3D6FA5",
        strokeOpacity: 0.9,
        strokeWeight: 1.5,
        fillColor: "#3D6FA5",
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
