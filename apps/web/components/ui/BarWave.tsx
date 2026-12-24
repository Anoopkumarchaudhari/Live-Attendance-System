/** The darker wave across the light gold header, drawn with the app's own path (components.tsx). */
export function BarWave() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 -z-10 h-full w-full fill-bar-wave"
    >
      <path d="M56 100C68 88 71 62 82 54S95 50 100 38V100Z" />
    </svg>
  );
}
