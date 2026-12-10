/* Apple-style visuals. Only the look changes; every class name in the app
   stays as it was.

   - neutral becomes Apple's dark-mode system grays (label, secondary label,
     separator and grouped-background tones), from #f2f2f7 down to #111113.
     The page itself is true black (index.html).
   - sky, the app's one UI accent, becomes system blue. 600 is the darker
     #0071e3 so white text on a blue button stays readable; 400 is the
     brighter #409cff Apple uses for blue text on black.
   - Corners are a touch rounder, closer to Apple's continuous corners.
   - sans is the platform's system font: SF on Apple devices, Segoe UI on
     Windows, Roboto on Android.

   Red, amber, emerald, violet and the rest carry meaning in the data (flare
   classes, alert levels) and are left exactly as they were. */
module.exports = {
  content: ['./index.html', './App.tsx', './index.tsx', './components/**/*.{ts,tsx}', './hooks/**/*.{ts,tsx}', './utils/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        neutral: {
          50: '#f2f2f7',
          100: '#e5e5ea',
          200: '#d1d1d6',
          300: '#c7c7cc',
          400: '#98989f',
          500: '#8e8e93',
          600: '#636366',
          700: '#48484a',
          800: '#2c2c2e',
          900: '#1c1c1e',
          950: '#111113',
        },
        sky: {
          50: '#eaf4ff',
          100: '#cfe6ff',
          200: '#9fcdff',
          300: '#6cb4ff',
          400: '#409cff',
          500: '#0a84ff',
          600: '#0071e3',
          700: '#0062c4',
          800: '#004f9e',
          900: '#003a75',
          950: '#00264d',
        },
      },
      borderRadius: {
        md: '0.625rem',
        lg: '0.875rem',
        xl: '1.125rem',
        '2xl': '1.375rem',
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Text"', 'system-ui', '"Segoe UI"', 'Roboto', '"Helvetica Neue"', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
