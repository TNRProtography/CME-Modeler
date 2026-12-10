import React from 'react';

/* Line icons for the three page tabs and the forecast tiers. One stroke
   weight, round caps, drawn in currentColor so they take the tab's text
   colour, or, for the tab icons, their page's emission line. */

type P = { className?: string };
const base = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

/** Forecast: a curtain of aurora over a horizon. */
export const ForecastTabIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <path d="M5 15V7M9 15V4.5M13 15V6M17 15V8.5" />
    <path d="M2.5 18.5h19" />
  </svg>
);

/** Solar activity: the Sun with a flare loop. */
export const SolarTabIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <circle cx="11" cy="13" r="6" />
    <path d="M14.5 8.2c1.2-3 4.6-3.4 5.8-1.2 1 1.9-.4 3.8-3 4.3" />
  </svg>
);

/** CME visualisation: Sun and Earth on an orbit with a front between them. */
export const ModelerTabIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <circle cx="6" cy="12" r="3" />
    <circle cx="19" cy="12" r="1.8" />
    <path d="M11 7.5c1.4 1.2 2.2 2.8 2.2 4.5s-.8 3.3-2.2 4.5" />
  </svg>
);

/** Next 3 days: three nights, one marked. */
export const WeekTabIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <rect x="3" y="5" width="18" height="15" rx="2.5" />
    <path d="M3 10h18M8 3v4M16 3v4" />
    <circle cx="15.5" cy="15" r="1.6" />
  </svg>
);

/** Instruments: a trace across a grid. */
export const InstrumentsTabIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <path d="M3 4v16h18" />
    <path d="M6.5 14l3.5-4 3 3 5-6.5" />
  </svg>
);

/** Visibility tiers, replacing the eye, phone, camera and sleep emoji. */
export const EyeIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z" />
    <circle cx="12" cy="12" r="2.8" />
  </svg>
);
export const PhoneIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <rect x="6.5" y="2.5" width="11" height="19" rx="2.2" />
    <path d="M10.5 18.5h3" />
  </svg>
);
export const CameraIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <path d="M3 8.5h4l1.8-2.5h6.4L17 8.5h4v10H3z" />
    <circle cx="12" cy="13.2" r="3.3" />
  </svg>
);
export const SleepIcon: React.FC<P> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...base}>
    <path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z" />
  </svg>
);
