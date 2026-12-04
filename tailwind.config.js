/** @type {import('tailwindcss').Config} */
// Mirrors the inline `tailwind.config` the prototypes passed to the Play CDN.
export default {
  darkMode: 'class',
  content: ['./index.html', './v3.7-single/index.html', './v3.3/index.html', './src/**/*.{ts,js}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
    },
  },
  plugins: [],
};
