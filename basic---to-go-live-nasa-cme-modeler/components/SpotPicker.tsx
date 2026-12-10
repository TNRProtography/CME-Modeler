import React, { useEffect, useRef, useState } from 'react';

/* Saved spots. Chasers don't drive to "my location", they drive to a place.
   Pick one and the forecast on Tonight and Next 3 days is worked out for it
   instead of for where the phone is. Kept on this device only. */

export interface Spot { id: string; name: string; lat: number; lon: number; }

const KEY = 'sta_spots_v1';
const ACTIVE_KEY = 'sta_active_spot_v1';

// Well-known New Zealand aurora spots, north to south.
export const PRESET_SPOTS: Spot[] = [
  { id: 'wellington', name: 'Wellington south coast', lat: -41.35, lon: 174.78 },
  { id: 'kaikoura', name: 'Kaikōura', lat: -42.40, lon: 173.68 },
  { id: 'greymouth', name: 'Greymouth', lat: -42.45, lon: 171.21 },
  { id: 'christchurch', name: 'Christchurch', lat: -43.53, lon: 172.64 },
  { id: 'tekapo', name: 'Lake Tekapo', lat: -44.00, lon: 170.48 },
  { id: 'twizel', name: 'Twizel', lat: -44.26, lon: 170.10 },
  { id: 'queenstown', name: 'Queenstown', lat: -45.03, lon: 168.66 },
  { id: 'dunedin', name: 'Dunedin', lat: -45.87, lon: 170.50 },
  { id: 'invercargill', name: 'Invercargill', lat: -46.41, lon: 168.35 },
  { id: 'oban', name: 'Oban, Rakiura', lat: -46.90, lon: 168.13 },
];

const read = <T,>(k: string, fallback: T): T => {
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : fallback; } catch { return fallback; }
};
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

/** The chosen spot (null = use this device's location), shared across tabs. */
export function useActiveSpot(): [Spot | null, (s: Spot | null) => void] {
  const [spot, setSpot] = useState<Spot | null>(() => read<Spot | null>(ACTIVE_KEY, null));
  useEffect(() => {
    const on = () => setSpot(read<Spot | null>(ACTIVE_KEY, null));
    window.addEventListener('sta-spot-change', on);
    return () => window.removeEventListener('sta-spot-change', on);
  }, []);
  const set = (s: Spot | null) => {
    write(ACTIVE_KEY, s);
    setSpot(s);
    window.dispatchEvent(new Event('sta-spot-change'));
  };
  return [spot, set];
}

interface Props {
  spot: Spot | null;
  onChange: (s: Spot | null) => void;
  deviceLat: number | null;
  deviceLon: number | null;
}

const SpotPicker: React.FC<Props> = ({ spot, onChange, deviceLat, deviceLon }) => {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Spot[]>(() => read<Spot[]>(KEY, []));
  const [naming, setNaming] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);

  const choose = (s: Spot | null) => { onChange(s); setOpen(false); };
  const saveHere = () => {
    if (deviceLat == null || deviceLon == null || !naming.trim()) return;
    const s: Spot = { id: `my-${Date.now()}`, name: naming.trim().slice(0, 40), lat: deviceLat, lon: deviceLon };
    const next = [...saved, s];
    setSaved(next); write(KEY, next); setNaming(''); choose(s);
  };
  const remove = (id: string) => {
    const next = saved.filter((s) => s.id !== id);
    setSaved(next); write(KEY, next);
    if (spot?.id === id) onChange(null);
  };

  const label = spot ? spot.name : deviceLat != null ? 'where you are' : 'Greymouth (no location)';

  return (
    <div className="relative inline-block" ref={box}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-neutral-700 bg-neutral-900/80 text-sm font-semibold text-neutral-100 hover:border-sky-400 transition-colors"
      >
        <svg viewBox="0 0 24 24" className="w-4 h-4 text-sky-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" /></svg>
        From {label}
        <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-neutral-400" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <div className="absolute left-0 mt-2 z-50 w-72 max-h-[70vh] overflow-y-auto rounded-xl border border-neutral-700 bg-neutral-950 shadow-2xl p-2 text-left" role="listbox">
          <button onClick={() => choose(null)} className={`w-full text-left px-3 py-2 rounded-lg text-sm ${!spot ? 'bg-sky-400/15 text-sky-200' : 'text-neutral-200 hover:bg-neutral-800'}`}>
            Where I am now{deviceLat == null && <span className="block text-xs text-neutral-500">Location is off, so Greymouth is used</span>}
          </button>
          {saved.length > 0 && <div className="px-3 pt-3 pb-1 text-xs font-semibold text-neutral-500">My spots</div>}
          {saved.map((s) => (
            <div key={s.id} className="flex items-center">
              <button onClick={() => choose(s)} className={`flex-1 text-left px-3 py-2 rounded-lg text-sm ${spot?.id === s.id ? 'bg-sky-400/15 text-sky-200' : 'text-neutral-200 hover:bg-neutral-800'}`}>{s.name}</button>
              <button onClick={() => remove(s.id)} aria-label={`Remove ${s.name}`} className="px-2 py-2 text-neutral-500 hover:text-neutral-200">
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
          ))}
          {deviceLat != null && (
            <div className="flex gap-2 px-3 py-2">
              <input
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') saveHere(); }}
                placeholder="Save where I am as..."
                className="flex-1 min-w-0 bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1.5 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-sky-400 outline-none"
              />
              <button onClick={saveHere} disabled={!naming.trim()} className="px-2.5 py-1.5 rounded-md text-sm font-semibold bg-sky-500 text-white disabled:opacity-40">Save</button>
            </div>
          )}
          <div className="px-3 pt-3 pb-1 text-xs font-semibold text-neutral-500">Known spots</div>
          {PRESET_SPOTS.map((s) => (
            <button key={s.id} onClick={() => choose(s)} className={`w-full text-left px-3 py-2 rounded-lg text-sm ${spot?.id === s.id ? 'bg-sky-400/15 text-sky-200' : 'text-neutral-200 hover:bg-neutral-800'}`}>{s.name}</button>
          ))}
        </div>
      )}
    </div>
  );
};

export default SpotPicker;
