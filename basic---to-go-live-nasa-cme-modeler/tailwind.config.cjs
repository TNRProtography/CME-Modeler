/* The app shares the marketing site's track sign look: bush green ground,
   mustard for the one accent, Fira Sans. Rather than touch thousands of class
   names, the two families the app is built from are redefined here:

   - neutral (every panel, border and line of secondary text) becomes a ramp
     of bush greens, from bone at 50 to the darkest board at 950 (the page itself is darker still, #0a1811, set in index.html).
   - sky (the app's single accent: selected buttons, links, highlights)
     becomes mustard.

   Every other colour (red, amber, emerald, violet...) carries meaning in the
   data, flare classes, alert levels, so they are left exactly as they were. */
module.exports = {
  content: ['./index.html', './App.tsx', './index.tsx', './components/**/*.{ts,tsx}', './hooks/**/*.{ts,tsx}', './utils/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        neutral: {
          50: '#f5f1e4',
          100: '#ede6d0',
          200: '#dad8c6',
          300: '#c3c9b8',
          400: '#a6b4a3',
          500: '#82937f',
          600: '#5e7161',
          700: '#3d5345',
          800: '#26402f',
          900: '#1a3427',
          950: '#132b1f',
        },
        sky: {
          50: '#fff8e6',
          100: '#ffefc2',
          200: '#ffe08a',
          300: '#ffcf55',
          400: '#f2b42a',
          500: '#e0a11a',
          600: '#f2b42a',
          700: '#c18c1b',
          800: '#6b4a0e',
          900: '#3a2a0c',
          950: '#241a07',
        },
      },
      fontFamily: {
        sans: ['"Fira Sans"', '"Segoe UI"', 'system-ui', '-apple-system', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
