import type { Config } from 'tailwindcss';
import preset from '@liveattendance/config/tailwind';

export default {
  presets: [preset],
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
} satisfies Config;
