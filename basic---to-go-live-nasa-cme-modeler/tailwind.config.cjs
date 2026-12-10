/* Emission lines: the app shares the marketing site's look. Deep-space navy,
   with colour from the aurora and the Sun's own light.

   - neutral (every panel, border and line of secondary text) becomes a cool
     space navy ramp, from near-white at 50 to the darkest panel at 950. The
     page itself, #060912, is darker still (index.html).
   - sky (the app's single UI accent) reads from CSS variables, so each page
     can take its own line: oxygen 557.7 nm green on the forecast, SDO 304 A
     orange on solar activity, SDO 171 A gold on the CME view. index.html
     defines the ramps and switches them on <html data-page>.

   Every other colour (red, amber, emerald, violet...) carries meaning in the
   data, flare classes, alert levels, and is left exactly as it was. */
module.exports = {
  content: ['./index.html', './App.tsx', './index.tsx', './components/**/*.{ts,tsx}', './hooks/**/*.{ts,tsx}', './utils/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        neutral: {
          50: '#f4f6ff',
          100: '#eef2ff',
          200: '#d8deef',
          300: '#c4cbe0',
          400: '#8e97b6',
          500: '#6b7596',
          600: '#4a5579',
          700: '#2c3a5c',
          800: '#1f2a44',
          900: '#141d33',
          950: '#0f1628',
        },
        sky: {
          50: 'rgb(var(--acc-50) / <alpha-value>)',
          100: 'rgb(var(--acc-100) / <alpha-value>)',
          200: 'rgb(var(--acc-200) / <alpha-value>)',
          300: 'rgb(var(--acc-300) / <alpha-value>)',
          400: 'rgb(var(--acc-400) / <alpha-value>)',
          500: 'rgb(var(--acc-500) / <alpha-value>)',
          600: 'rgb(var(--acc-600) / <alpha-value>)',
          700: 'rgb(var(--acc-700) / <alpha-value>)',
          800: 'rgb(var(--acc-800) / <alpha-value>)',
          900: 'rgb(var(--acc-900) / <alpha-value>)',
          950: 'rgb(var(--acc-950) / <alpha-value>)',
        },
      },
      fontFamily: {
        sans: ['"Fira Sans"', '"Segoe UI"', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['Montserrat', '"Fira Sans"', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
