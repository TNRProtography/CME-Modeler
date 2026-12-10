import React from 'react';
import { useCmeEarthArrivals } from '../hooks/useCmeEarthArrivals';
import { ModelerTabIcon } from './icons/TabIcons';

/* Next 3 days: the CMEs the 3D view has reaching Earth, as a plain list.
   The same arrivals the three-day timeline marks, so the two always agree.
   Coronal hole streams are marked on the timeline itself. */

const fmt = (ms: number) =>
  new Date(ms).toLocaleString('en-NZ', { weekday: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const aim = (offsetDeg: number, reachDeg: number) => {
  if (offsetDeg <= reachDeg * 0.35) return 'Close to head-on';
  if (offsetDeg <= reachDeg * 0.75) return 'Partly aimed at Earth';
  return 'A glancing blow';
};

const OnItsWay: React.FC<{ onViewCMEInVisualization?: (cmeId: string) => void }> = ({ onViewCMEInVisualization }) => {
  const all = useCmeEarthArrivals();
  const now = Date.now();
  const due = all
    .filter((a) => a.arrivalMs > now - 12 * 3600_000 && a.arrivalMs < now + 4 * 24 * 3600_000)
    .sort((a, b) => a.arrivalMs - b.arrivalMs);

  return (
    <section id="on-its-way-section" className="col-span-12 card bg-neutral-950/80 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
        <h2 className="text-xl font-bold text-neutral-50">On its way</h2>
        <span className="text-xs text-neutral-400">CMEs the 3D model has reaching Earth</span>
      </div>
      {due.length === 0 ? (
        <p className="text-sm text-neutral-300">
          Nothing from the Sun is due at Earth in the next four days. Coronal hole streams, if any, are marked on the timeline above.
        </p>
      ) : (
        <ul className="divide-y divide-neutral-800">
          {due.map((a) => {
            const arrived = a.arrivalMs < now;
            return (
              <li key={a.id} className="py-3 flex flex-wrap items-center gap-x-6 gap-y-1">
                <div className="min-w-[11rem]">
                  <div className="text-base font-bold text-neutral-50">{arrived ? 'Arrived' : 'Due'} {fmt(a.arrivalMs)}</div>
                  <div className="text-xs text-neutral-400">Left the Sun {fmt(a.launchMs)}</div>
                </div>
                <div className="text-sm text-neutral-200 flex-1 min-w-[12rem]">
                  {aim(a.offsetDeg, a.reachDeg)}, launched at {Math.round(a.speedKms).toLocaleString('en-NZ')} km/s
                </div>
                {onViewCMEInVisualization && (
                  <button
                    onClick={() => onViewCMEInVisualization(a.id)}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-semibold text-sky-300 border border-sky-400/40 hover:bg-sky-400/10 transition-colors"
                  >
                    <ModelerTabIcon className="w-4 h-4" /> See it in 3D
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-neutral-500 mt-3">
        Arrival times are the model's best estimate. CMEs often arrive hours either side, and a strong one needs a southward field when it gets here to do much.
      </p>
    </section>
  );
};

export default OnItsWay;
