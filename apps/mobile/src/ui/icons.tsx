import Svg, { Circle, Path, Rect } from 'react-native-svg';

/**
 * The website's navigation icons (apps/web/components/console/NavIcons.tsx), drawn the
 * same way: a 20-unit box, a 1.6 stroke, round ends. Same shapes, so a person who knows
 * the website finds each screen under the picture they already know.
 */
export type IconName =
  | 'dashboard'
  | 'attendance'
  | 'live'
  | 'salary'
  | 'rules'
  | 'holidays'
  | 'bell'
  | 'profile'
  | 'key'
  | 'more'
  | 'close'
  | 'leave'
  | 'wifi'
  | 'update'
  | 'signout'
  | 'chevronLeft'
  | 'chevronRight'
  | 'download'
  | 'check'
  | 'info'
  | 'alert';

export function Icon({
  name,
  size = 20,
  color,
  strokeWidth = 1.6,
}: {
  name: IconName;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  const stroke = {
    stroke: color,
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20">
      {shape(name, stroke, color)}
    </Svg>
  );
}

type Stroke = {
  stroke: string;
  strokeWidth: number;
  strokeLinecap: 'round';
  strokeLinejoin: 'round';
  fill: string;
};

function shape(name: IconName, s: Stroke, color: string) {
  switch (name) {
    case 'dashboard':
      return (
        <>
          <Rect x="2.5" y="2.5" width="6" height="6" {...s} />
          <Rect x="11.5" y="2.5" width="6" height="6" {...s} />
          <Rect x="2.5" y="11.5" width="6" height="6" {...s} />
          <Rect x="11.5" y="11.5" width="6" height="6" {...s} />
        </>
      );
    case 'attendance':
      return (
        <>
          <Rect x="2.5" y="4" width="15" height="13.5" {...s} />
          <Path d="M2.5 8h15" {...s} />
          <Path d="M6.5 2.5V5M13.5 2.5V5" {...s} />
          <Path d="M7 12.5l2 2 4-4" {...s} />
        </>
      );
    case 'live':
      return (
        <>
          <Circle cx="10" cy="10" r="2" {...s} />
          <Path d="M5.8 5.8a6 6 0 0 0 0 8.4M14.2 14.2a6 6 0 0 0 0-8.4" {...s} />
          <Path d="M3.2 3.2a9.6 9.6 0 0 0 0 13.6M16.8 16.8a9.6 9.6 0 0 0 0-13.6" {...s} />
        </>
      );
    case 'salary':
      return (
        <>
          <Rect x="2" y="5" width="16" height="10" rx="1" {...s} />
          <Circle cx="10" cy="10" r="2.4" {...s} />
          <Path d="M5 8.2v3.6M15 8.2v3.6" {...s} />
        </>
      );
    case 'rules':
      return (
        <>
          <Path d="M3 6h10M16 6h1M3 14h1M7 14h10" {...s} />
          <Circle cx="14.5" cy="6" r="1.9" {...s} />
          <Circle cx="5.5" cy="14" r="1.9" {...s} />
        </>
      );
    case 'holidays':
      return (
        <>
          <Rect x="2.5" y="4" width="15" height="13.5" rx="1.5" {...s} />
          <Path d="M2.5 8h15M6.5 2.5v3M13.5 2.5v3" {...s} />
          <Rect x="12" y="11.5" width="3" height="3" fill={color} />
        </>
      );
    case 'bell':
      return (
        <>
          <Path
            d="M10 2.5a4.75 4.75 0 0 0-4.75 4.75c0 3.1-.65 4.5-1.3 5.3a.55.55 0 0 0 .42.95h11.26a.55.55 0 0 0 .42-.95c-.65-.8-1.3-2.2-1.3-5.3A4.75 4.75 0 0 0 10 2.5z"
            {...s}
          />
          <Path d="M8.4 16.1a1.75 1.75 0 0 0 3.2 0" {...s} />
        </>
      );
    case 'profile':
      return (
        <>
          <Circle cx="10" cy="10" r="7.5" {...s} />
          <Circle cx="10" cy="8" r="2.6" {...s} />
          <Path d="M5.2 16.2c.8-2.1 2.6-3.2 4.8-3.2s4 1.1 4.8 3.2" {...s} />
        </>
      );
    case 'key':
      return (
        <>
          <Circle cx="6" cy="10" r="3.25" {...s} />
          <Path d="M9.25 10H17.5M14.5 10v2.5M17 10v2" {...s} />
        </>
      );
    case 'more':
      return (
        <>
          <Circle cx="5" cy="10" r="1.4" fill={color} />
          <Circle cx="10" cy="10" r="1.4" fill={color} />
          <Circle cx="15" cy="10" r="1.4" fill={color} />
        </>
      );
    case 'close':
      return <Path d="M5 5l10 10M15 5L5 15" {...s} />;
    case 'leave':
      return (
        <>
          <Rect x="2.5" y="4" width="15" height="13.5" rx="1.5" {...s} />
          <Path d="M2.5 8h15M6.5 2.5v3M13.5 2.5v3" {...s} />
          <Path d="M7.5 11l5 4M12.5 11l-5 4" {...s} />
        </>
      );
    case 'wifi':
      return (
        <>
          <Path d="M2.5 7.5a10.6 10.6 0 0 1 15 0" {...s} />
          <Path d="M5 10.3a7 7 0 0 1 10 0" {...s} />
          <Path d="M7.6 13a3.4 3.4 0 0 1 4.8 0" {...s} />
          <Circle cx="10" cy="15.6" r="0.9" fill={color} />
        </>
      );
    case 'update':
      return (
        <>
          <Path d="M15.6 8A6 6 0 0 0 5.4 6.1" {...s} />
          <Path d="M5.2 3v3.3h3.3" {...s} />
          <Path d="M4.4 12A6 6 0 0 0 14.6 13.9" {...s} />
          <Path d="M14.8 17v-3.3h-3.3" {...s} />
        </>
      );
    case 'signout':
      return (
        <>
          <Path d="M8 3.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1H8" {...s} />
          <Path d="M8.5 10h9M14.5 7l3 3-3 3" {...s} />
        </>
      );
    case 'chevronLeft':
      return <Path d="M12.5 4.5L7 10l5.5 5.5" {...s} />;
    case 'chevronRight':
      return <Path d="M7.5 4.5L13 10l-5.5 5.5" {...s} />;
    case 'download':
      return <Path d="M10 3v9.5M6 8.5l4 4 4-4M3.5 16.5h13" {...s} />;
    case 'check':
      return (
        <>
          <Circle cx="10" cy="10" r="7.5" {...s} />
          <Path d="M6.8 10.2l2.2 2.2 4.2-4.6" {...s} />
        </>
      );
    case 'info':
      return (
        <>
          <Circle cx="10" cy="10" r="7.5" {...s} />
          <Path d="M10 13.5V9.5M10 6.5h.01" {...s} />
        </>
      );
    case 'alert':
      return (
        <>
          <Path d="M8.6 3.4 2 15a1.6 1.6 0 0 0 1.4 2.4h13.2A1.6 1.6 0 0 0 18 15L11.4 3.4a1.6 1.6 0 0 0-2.8 0z" {...s} />
          <Path d="M10 8v3.5M10 14.3h.01" {...s} />
        </>
      );
  }
}
