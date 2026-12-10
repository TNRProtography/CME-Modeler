// --- START OF FILE src/components/SolarActivityDashboard.tsx ---

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import StarField from './StarField';
import { regionTiming, earthDirectedRisk, growthSummary, rotationTrack, diskZoneFor } from '../utils/regionDynamics';
import { longitudeAt } from '../utils/solarDisk';
import SunspotLabelOverlay from './SunspotLabelOverlay';
import CoronalHoleTracker from './CoronalHoleTracker';
import CoronalHoleOverlay from './CoronalHoleOverlay';
import { useCoronalHoleDetections } from '../hooks/useCoronalHoleDetections';
import { drawableHoles, framesForTracking, numberTracks } from '../utils/chDetectionStore';
import { buildChTracks } from '../utils/chTracking';
import { buildRegionLabels, type RegionInput } from '../utils/regionLabels';
import { nextFramePosition, frameSpanHours, PLAYBACK_SPEEDS, playbackStep, stepFrame, type PlaybackSpeed } from '../utils/framePlayback';
import { detectSolarDiskGeometry, heliographicToPixel, diskAsFraction, diskFromFraction, type SolarDiskGeometry } from '../utils/solarDisk';
import { solarDiskOrientation } from '../utils/solarEphemeris';
import { createPortal } from 'react-dom';
import { Line } from 'react-chartjs-2';
import { ChartOptions } from 'chart.js';
import { enNZ } from 'date-fns/locale';
import CloseIcon from './icons/CloseIcon';
import '../utils/chartSetup'; // registers Chart.js scales/plugins - must run before any <Line> renders
// Import only flare functions/types (IPS removed)
import { 
  fetchFlareData, 
  SolarFlare
} from '../services/nasaService';
import { stableHash } from '../utils/dataFreshness';
import { registerDatasetTicker } from '../utils/pollingScheduler';
import { WORKER_STATE_SHARE_MS } from '../utils/appPreloader';
import FaqModal from './FaqModal';
import { encodeGif, type GifFrame } from '../utils/gifEncoder';
import { parseSrsValidTime, latestSrsEpoch } from '../utils/srsTime';
import {
  fetchSharpByRegion, withSharpPosition, fetchSharpHistory, type SharpHistory,
} from '../utils/sharpPositions';
import { fetchHmiFrames, SDO_IMAGERY_WORKER_BASE, type HmiFrame } from '../utils/hmiArchive';
import FrameScrubber from './FrameScrubber';
import RegionMagneticHistory, { LevelChart } from './RegionMagneticHistory';
import NasaOfflineBadge from './NasaOfflineBadge';
import { fetchSunspotHistory, growthPoints, type RegionRecord } from '../utils/sunspotHistory';
import { regionsAtFrame } from '../utils/regionsAtTime';
import { regionTrend, growthRateSeries, SCALES as HISTORY_SCALES } from '../utils/regionHistorySeries';
import { spotCountChanges, type SpotCountChange } from '../hooks/useSunspotRegions';
import { fetchGoesProtons, fetchGoesXrays } from '../utils/goesSeries';
import { hasDecodedImage, loadDecodedImage, prefetchImage } from '../utils/decodedImages';
import { isHdUrl, loadCrop, cropFor, cropFailed } from '../utils/regionCrop';
import { hvCropUrl, HV_FRAME_PRODUCTS } from '../utils/hvCrop';
import SunspotCloseupCanvas from './SunspotCloseupCanvas';
// Cache lifetime asked of the proxy for SDO archive frames, which never change;
// shared with the background preload so both ask for the same address.
import { archiveFrameSrc, preloadedImageUrls } from '../utils/imageryPreload';
import { useAppReady, whenAppIdle } from '../utils/appReady';
import { sharedFetchJson, sharedFetchText } from '../utils/sharedFetch';
import { SOLAR_BOOT_URLS } from '../utils/solarBoot';

interface SolarActivityDashboardProps {
  setViewerMedia: (media: { url: string, type: 'image' | 'video' | 'animation' } | { type: 'image_with_labels'; url: string; regions: RegionInput[]; geometry: SolarDiskGeometry; imageNatural: { width: number; height: number }; atMs: number } | null) => void;
  setLatestXrayFlux: (flux: number | null) => void;
  onViewCMEInVisualization: (cmeId: string) => void;
  /** Opens the 3D visualisation with the coronal hole and HSS layer on. */
  onViewCoronalHolesInVisualization?: () => void;
  navigationTarget: { page: string; elementId: string; expandId?: string; } | null;
  refreshSignal: number;
  onSuvi195ImageUrlChange?: (url: string | null) => void;
  onInitialLoad?: () => void;
  onInitialLoadProgress?: (task: 'solarXray' | 'solarProton' | 'solarFlares' | 'solarRegions') => void;
  modalSlug?: string | null;
  onModalSlugChange?: (slug: string | null) => void;
  /**
   * Show only the Active Sunspot Tracker and the Coronal Hole Tracker, and
   * load only what those two need. For putting exactly these panels, as the
   * app has them, somewhere else - the marketing site embeds them this way.
   */
  embed?: boolean;
}

interface SolarActivitySummary {
  highestXray: { flux: number; class: string; timestamp: number; };
  highestProton: { flux: number; class: string; timestamp: number; };
  flareCounts: { x: number; m: number; potentialCMEs: number; };
}


interface ActiveSunspotRegion {
  region: string;
  location: string;
  area: number | null;
  magneticClass: string | null;
  spotCount: number | null;
  latitude: number | null;
  longitude: number | null;
  observedTime: number | null;
  trend: 'Growing' | 'Shrinking' | 'Stable';
  cFlareProbability: number | null;
  mFlareProbability: number | null;
  xFlareProbability: number | null;
  protonProbability: number | null;
  cFlareEvents24h: number | null;
  mFlareEvents24h: number | null;
  xFlareEvents24h: number | null;
  previousActivity: string | null;
  classification: string | null;
  source: string | null;
}

type CoronagraphSourceKey = 'soho_c2' | 'soho_c3' | 'stereo_cor2' | 'ccor1' | 'ccor2';
type SuviWorkerSourceKey = 'suvi_195_primary' | 'suvi_304_secondary' | 'suvi_131_secondary' | 'suvi_284_primary';
interface CoronagraphFrame {
  key: string;
  ts: string;
  fetched_at?: string | null;
  url: string;
}
interface CoronagraphSourceState {
  label: string;
  frames: CoronagraphFrame[];
  latest_meta?: { ts?: string | null } | null;
}
interface CoronagraphStateResponse {
  ok: boolean;
  updated_utc?: string;
  sources?: Partial<Record<CoronagraphSourceKey, CoronagraphSourceState>>;
}
interface SuviWorkerFrame {
  key: string;
  ts: string;
  fetched_at?: string | null;
  url: string;
}
interface SuviWorkerSourceState {
  label: string;
  frames: SuviWorkerFrame[];
}
interface SuviWorkerStateResponse {
  ok: boolean;
  updated_utc?: string;
  sources?: Partial<Record<SuviWorkerSourceKey, SuviWorkerSourceState>>;
}

const isValidSunspotRegion = (value: any): value is Omit<ActiveSunspotRegion, 'trend'> & { _sourceIndex?: number } => {
  return Boolean(value && typeof value === 'object' && typeof value.region === 'string' && value.region.length > 0);
};

const isEarthVisibleCoordinate = (latitude: number | null, longitude: number | null): boolean => {
  if (latitude === null || longitude === null) return false;
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 90;
};

const isEarthFacingCoordinate = (latitude: number | null, longitude: number | null): boolean => {
  if (latitude === null || longitude === null) return false;
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 80;
};


const parseNoaaUtcTimestamp = (value: unknown): number | null => {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;

  // NOAA feeds are UTC; if the timestamp lacks an explicit zone, force UTC.
  const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const normalized = hasExplicitZone ? raw : `${raw}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

const getNzOffsetMs = (timestamp: number): number => {
  const parts = new Intl.DateTimeFormat('en-NZ', {
    timeZone: 'Pacific/Auckland',
    timeZoneName: 'shortOffset',
    hour: '2-digit',
  }).formatToParts(new Date(timestamp));
  const label = parts.find((part) => part.type === 'timeZoneName')?.value || 'UTC+0';
  const match = label.match(/(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?/i);
  if (!match) return 0;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]) || 0;
  const minutes = Number(match[3] || '0');
  return sign * ((hours * 60 + minutes) * 60 * 1000);
};

const toNzEpochMs = (timestamp: number): number => timestamp + getNzOffsetMs(timestamp);

const normalizeSolarLongitude = (value: number | null): number | null => {
  if (value === null || !Number.isFinite(value)) return null;
  let normalized = value;
  if (Math.abs(normalized) > 360) return null;
  if (normalized > 180) normalized -= 360;
  if (normalized < -180) normalized += 360;
  return Math.max(-180, Math.min(180, normalized));
};


type SolarImageryMode = 'SUVI_131' | 'SUVI_195' | 'SUVI_284' | 'SUVI_304' | 'SDO_HMIBC_1024' | 'SDO_HMIIF_1024';
type SunspotImageryMode = 'colorized' | 'magnetogram' | 'intensity';
type PlaybackSpeedOption = PlaybackSpeed;

// --- CONSTANTS ---
const NOAA_XRAY_FLUX_URLS = [
  'https://services.swpc.noaa.gov/json/goes/primary/xrays-7-day.json',
  'https://services.swpc.noaa.gov/json/goes/xrays-7-day.json',
  'https://services.swpc.noaa.gov/json/goes/primary/xrays-1-day.json',
];
// Secondary GOES satellite - fetched purely as a backup/redundant line on the
// chart. If the primary satellite drops out, this keeps a Long-flux trace
// on screen instead of the panel going blank.
const NOAA_XRAY_FLUX_URLS_SECONDARY = [
  'https://services.swpc.noaa.gov/json/goes/secondary/xrays-7-day.json',
  'https://services.swpc.noaa.gov/json/goes/secondary/xrays-1-day.json',
];
const NOAA_PROTON_FLUX_URLS = [
  'https://services.swpc.noaa.gov/json/goes/primary/integral-protons-plot-7-day.json',
  'https://services.swpc.noaa.gov/json/goes/integral-protons-plot-7-day.json',
  'https://services.swpc.noaa.gov/json/goes/primary/integral-protons-plot-1-day.json',
];
/**
 * How far back the sunspot scrubber can look. A week, which is also the depth
 * of the HMI position history that places the regions on old frames.
 */
const SPOT_WINDOW_OPTIONS = [6, 12, 24, 72, 168] as const;

const NOAA_ACTIVE_REGIONS_TEXT_URL = SOLAR_BOOT_URLS.regionsText;
const NOAA_SOLAR_PROBABILITIES_URL = SOLAR_BOOT_URLS.probabilities;
const NOAA_SUNSPOT_REPORT_URL = SOLAR_BOOT_URLS.sunspotReport;
const NOAA_SOLAR_REGIONS_JSON_URL = SOLAR_BOOT_URLS.regionsJson;
const NOAA_ACTIVE_REGIONS_URLS = [
  'https://services.swpc.noaa.gov/json/sunspot_report.json',
  'https://services.swpc.noaa.gov/json/solar_regions.json',
  'https://services.swpc.noaa.gov/products/solar-region-summary.json',
];
const SUVI_131_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/131/latest.png';
const SUVI_304_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/304/latest.png';
const SUVI_195_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/195/latest.png';
const SUVI_284_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/284/latest.png';
const SUVI_131_INDEX_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/131/';
const SUVI_304_INDEX_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/304/';
const SUVI_195_INDEX_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/195/';
const SUVI_284_INDEX_URL = 'https://services.swpc.noaa.gov/images/animations/suvi/primary/284/';
const SUVI_FRAME_INTERVAL_MINUTES = 4;
const CORONAGRAPHY_WORKER_BASE = 'https://coronagraphy-processing.thenamesrock.workers.dev';
const SUVI_DIFF_WORKER_BASE = 'https://suvi-difference-imagery.thenamesrock.workers.dev';
// The push worker also keeps the daily sunspot region snapshots, because it
// already runs on a cron and already has the KV namespace to put them in.
const PUSH_WORKER_BASE = 'https://push-notification-worker.thenamesrock.workers.dev';
const SOLO_BASE = 'https://solo-worker.thenamesrock.workers.dev';
const CORONAGRAPH_SOURCES: { key: CoronagraphSourceKey; label: string }[] = [
  { key: 'ccor1', label: 'GOES-19 CCOR-1' },
  { key: 'ccor2', label: 'SWFO-L1 CCOR-2' },
  { key: 'soho_c2', label: 'SOHO LASCO C2' },
  { key: 'soho_c3', label: 'SOHO LASCO C3' },
  { key: 'stereo_cor2', label: 'STEREO-A COR2' },
];
// HMI images - JSOC primary, NASA SDO fallback
const JSOC_HMI_BASE = 'https://jsoc1.stanford.edu/data/hmi/images/latest';
const NASA_SDO_BASE = 'https://sdo.gsfc.nasa.gov/assets/img/latest';

// Primary URLs (used for display)
const SDO_HMI_BC_1024_URL = `${JSOC_HMI_BASE}/HMI_latest_color_Mag_1024x1024.jpg`;
const SDO_HMI_B_1024_URL  = `${JSOC_HMI_BASE}/HMI_latest_Mag_1024x1024.gif`;
const SDO_HMI_IF_1024_URL = `${JSOC_HMI_BASE}/HMI_latest_colInt_1024x1024.jpg`;
// The 4096px images come from the sdo-imagery worker, which keeps the newest
// of each in R2 and serves them with CORS. JSOC is the fallback.
const SDO_HMI_BC_4096_URL = `${SDO_IMAGERY_WORKER_BASE}/latest/colorized_4096`;
const SDO_HMI_B_4096_URL  = `${SDO_IMAGERY_WORKER_BASE}/latest/magnetogram_4096`;
const SDO_HMI_IF_4096_URL = `${SDO_IMAGERY_WORKER_BASE}/latest/intensity_4096`;

// Fallback URLs (NASA SDO direct - old version source that worked)
const SDO_HMI_BC_1024_FALLBACK = `${NASA_SDO_BASE}/latest_1024_HMIBC.jpg`;
const SDO_HMI_B_1024_FALLBACK  = `${NASA_SDO_BASE}/latest_1024_HMIB.jpg`;
const SDO_HMI_IF_1024_FALLBACK = `${NASA_SDO_BASE}/latest_1024_HMII.jpg`;
const SDO_HMI_BC_4096_FALLBACK = `${JSOC_HMI_BASE}/HMI_latest_color_Mag_4096x4096.jpg`;
const SDO_HMI_B_4096_FALLBACK  = `${JSOC_HMI_BASE}/HMI_latest_Mag_4096x4096.gif`;
const SDO_HMI_IF_4096_FALLBACK = `${JSOC_HMI_BASE}/HMI_latest_colInt_4096x4096.jpg`;

// Load directly - no Worker dependency, no domain-matching issues.
const resolveSdoImageUrl = (rawUrl: string, _forceDirect?: boolean) => rawUrl;
const REFRESH_INTERVAL_MS = 30 * 1000; // JSON refreshes every tick; images are rate-limited separately by SOLAR_IMAGE_CACHE_TTL_MS
const HMI_IMAGE_SIZE = 4096;
// Where the disk sits in an HMI frame, as a fraction of the frame, used only
// when it cannot be measured from the image itself. The Sun does not fill the
// frame edge to edge and the margin is not identical between products, so this
// is a fallback rather than the answer - detectSolarDiskGeometry measures the
// real thing whenever the image is readable.
const SDO_HMI_FALLBACK_CENTRE_FRACTION = 0.5;
const SDO_HMI_FALLBACK_RADIUS_FRACTION = 0.455;

/** The disk's assumed place in a frame, when it cannot be measured. */
const fallbackDiskGeometry = (width: number, height: number): SolarDiskGeometry => ({
  width,
  height,
  cx: width * SDO_HMI_FALLBACK_CENTRE_FRACTION,
  cy: height * SDO_HMI_FALLBACK_CENTRE_FRACTION,
  radius: Math.min(width, height) * SDO_HMI_FALLBACK_RADIUS_FRACTION,
});

/**
 * Measure the solar disk in a loaded image, or null if the pixels are not
 * readable. Drawing to a canvas taints it unless the host sent CORS headers,
 * and reading a tainted canvas throws rather than returning anything useful.
 */
const measureDiskFromImage = (
  source: HTMLImageElement,
  width: number,
  height: number,
): SolarDiskGeometry | null => {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    return detectSolarDiskGeometry(ctx.getImageData(0, 0, width, height).data, width, height);
  } catch {
    return null;
  }
};
const ACTIVE_REGION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ACTIVE_REGION_MIN_AREA_MSH = 0;
// Roughly how often the upstream SUVI/SDO "latest" products actually publish.
// The refresh ticker runs far more often than this, so the TTL is what really
// decides image freshness: too long and the page shows hour-old imagery to
// someone who left it open, too short and it re-downloads bytes that haven't
// changed. Matching the publish cadence keeps it current without waste.
const SOLAR_IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;
const solarImageCache = new Map<string, { url: string; fetchedAt: number }>();

const FETCH_TIMEOUT_MS = 12000;
const MAX_FETCH_RETRIES = 2;
const SUVI_WORKER_FETCH_TIMEOUT_MS = 30000;
const DIFF_WATERMARK_URL = '/icons/icon-default.png';
const IMAGE_CONCURRENCY_LIMIT = 4;
let inFlightImageLoads = 0;
const queuedImageLoads: Array<() => void> = [];
const PLAYBACK_SPEED_OPTIONS: readonly PlaybackSpeedOption[] = PLAYBACK_SPEEDS;
const DIFF_LEGEND_GRADIENT = 'linear-gradient(90deg, #000000 0%, #22d3ee 22%, #fde047 48%, #f97316 68%, #ef4444 84%, #ffffff 100%)';

const devLog = (...args: unknown[]) => {
  if (!import.meta.env.DEV) return;
  console.info('[solar-preload]', ...args);
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Thrown when a proxy request gets a definitive 404 - no point retrying.
class ProxyUnavailableError extends Error {
  constructor(url: string) {
    super(`Proxy unavailable (404) for ${url}`);
    this.name = 'ProxyUnavailableError';
  }
}

type FetchRetryOptions = {
  timeoutMs?: number;
  retries?: number;
  cache?: RequestCache;
};

const fetchWithTimeoutAndRetry = async (
  url: string,
  parseAs: 'json' | 'text' | 'blob' = 'json',
  options: FetchRetryOptions = {}
) => {
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxRetries = options.retries ?? MAX_FETCH_RETRIES;
  const cacheMode = options.cache ?? 'default';
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { signal: controller.signal, cache: cacheMode });
      if (!response.ok) {
        // 404 on a proxy URL means the Worker isn't deployed on this domain - skip retries.
        if (response.status === 404 && url.includes('/api/proxy/')) {
          throw new ProxyUnavailableError(url);
        }
        throw new Error(`HTTP ${response.status} for ${url}`);
      }
      if (parseAs === 'json') return await response.json();
      if (parseAs === 'blob') return await response.blob();
      return await response.text();
    } catch (error) {
      if (controller.signal.aborted) {
        lastError = new Error(`Request timed out after ${timeoutMs}ms for ${url}`);
      } else {
        lastError = error instanceof Error ? error : new Error('Unknown fetch error');
      }
      // Don't retry proxy 404s - fall through immediately to the direct-URL fallback.
      if (lastError instanceof ProxyUnavailableError) break;
      if (attempt < maxRetries) await wait(350 * (attempt + 1));
    } finally {
      window.clearTimeout(timeout);
    }
  }
  throw lastError ?? new Error(`Failed to fetch ${url}`);
};

const enqueueImageLoad = (task: () => void) => {
  if (inFlightImageLoads < IMAGE_CONCURRENCY_LIMIT) {
    inFlightImageLoads++;
    task();
    return;
  }
  queuedImageLoads.push(task);
};


const extractTargetUrlFromProxy = (url: string): string | null => {
  try {
    const parsed = new URL(url, window.location.origin);
    const encoded = parsed.searchParams.get('url');
    return encoded ? decodeURIComponent(encoded) : null;
  } catch {
    return null;
  }
};

const isLikelySameOriginOrProxy = (url: string): boolean => {
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin
      || parsed.pathname.startsWith('/api/proxy/')
      // Sends CORS, and fetching it checks the image exists, so a store not
      // filled yet falls back rather than showing a broken image.
      || parsed.origin === SDO_IMAGERY_WORKER_BASE;
  } catch {
    return false;
  }
};

const releaseImageLoadSlot = () => {
  inFlightImageLoads = Math.max(0, inFlightImageLoads - 1);
  const next = queuedImageLoads.shift();
  if (next) {
    inFlightImageLoads++;
    next();
  }
};


// --- HELPERS ---
const getCssVar = (name: string): string => {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); } catch { return ''; }
};

const getColorForFlux = (value: number, opacity: number = 1): string => {
  let rgb = getCssVar('--solar-flare-ab-rgb') || '34, 197, 94';
  if (value >= 5e-4) rgb = getCssVar('--solar-flare-x5plus-rgb') || '255, 105, 180';
  else if (value >= 1e-4) rgb = getCssVar('--solar-flare-x-rgb') || '147, 112, 219';
  else if (value >= 1e-5) rgb = getCssVar('--solar-flare-m-rgb') || '255, 69, 0';
  else if (value >= 1e-6) rgb = getCssVar('--solar-flare-c-rgb') || '245, 158, 11';
  return `rgba(${rgb}, ${opacity})`;
};

const getColorForProtonFlux = (value: number, opacity: number = 1): string => {
  let rgb = getCssVar('--solar-flare-ab-rgb') || '34, 197, 94';
  if (value >= 10) rgb = getCssVar('--solar-flare-c-rgb') || '245, 158, 11';
  if (value >= 100) rgb = getCssVar('--solar-flare-m-rgb') || '255, 69, 0';
  if (value >= 1000) rgb = getCssVar('--solar-flare-x-rgb') || '147, 112, 219';
  if (value >= 10000) rgb = getCssVar('--solar-flare-x5plus-rgb') || '255, 105, 180';
  if (value >= 100000) rgb = getCssVar('--solar-flare-x5plus-rgb') || '255, 20, 147';
  return `rgba(${rgb}, ${opacity})`;
};

const getColorForFlareClass = (classType: string): { background: string, text: string } => {
  const type = classType ? classType[0].toUpperCase() : 'U';
  const magnitude = parseFloat(classType.substring(1));
  if (type === 'X') {
    if (magnitude >= 5) return { background: `rgba(${getCssVar('--solar-flare-x5plus-rgb') || '255, 105, 180'}, 1)`, text: 'text-white' };
    return { background: `rgba(${getCssVar('--solar-flare-x-rgb') || '147, 112, 219'}, 1)`, text: 'text-white' };
  }
  if (type === 'M') return { background: `rgba(${getCssVar('--solar-flare-m-rgb') || '255, 69, 0'}, 1)`, text: 'text-white' };
  if (type === 'C') return { background: `rgba(${getCssVar('--solar-flare-c-rgb') || '245, 158, 11'}, 1)`, text: 'text-black' };
  return { background: `rgba(${getCssVar('--solar-flare-ab-rgb') || '34, 197, 94'}, 1)`, text: 'text-white' };
};

const formatNZTimestamp = (isoString: string | null | number) => {
  if (!isoString) return 'N/A';
  try { 
    const d = new Date(isoString); 
    return isNaN(d.getTime()) ? "Invalid Date" : d.toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland', dateStyle: 'short', timeStyle: 'short' }); 
  } catch { 
    return "Invalid Date"; 
  }
};

const getXrayClass = (value: number | null): string => {
  if (value === null) return 'N/A';
  if (value >= 1e-4) return `X${(value / 1e-4).toFixed(1)}`;
  if (value >= 1e-5) return `M${(value / 1e-5).toFixed(1)}`;
  if (value >= 1e-6) return `C${(value / 1e-6).toFixed(1)}`;
  if (value >= 1e-7) return `B${(value / 1e-7).toFixed(1)}`;
  return `A${(value / 1e-8).toFixed(1)}`;
};

const getProtonClass = (value: number | null): string => {
  if (value === null) return 'N/A';
  if (value >= 100000) return 'S5';
  if (value >= 10000) return 'S4';
  if (value >= 1000) return 'S3';
  if (value >= 100) return 'S2';
  if (value >= 10) return 'S1';
  return 'S0';
};

const getOverallActivityStatus = (xrayClass: string, protonClass: string): 'Quiet' | 'Moderate' | 'High' | 'Very High' | 'N/A' => {
  if (xrayClass === 'N/A' && protonClass === 'N/A') return 'N/A';
  let activityLevel: 'Quiet' | 'Moderate' | 'High' | 'Very High' = 'Quiet';
  if (xrayClass.startsWith('X')) activityLevel = 'Very High';
  else if (xrayClass.startsWith('M')) activityLevel = 'High';
  else if (xrayClass.startsWith('C')) activityLevel = 'Moderate';

  if (protonClass === 'S5' || protonClass === 'S4') activityLevel = 'Very High';
  else if (protonClass === 'S3' || protonClass === 'S2') {
    if (activityLevel !== 'Very High') activityLevel = 'High';
  } else if (protonClass === 'S1') {
    if (activityLevel === 'Quiet') activityLevel = 'Moderate';
  }
  return activityLevel;
};

// Parse source location like "N12W15", "S18E05" to a signed longitude in degrees (E negative, W positive)
const parseLongitude = (loc?: string | null): number | null => {
  if (!loc) return null;
  const m = String(loc).match(/^[NS]\d{1,2}(E|W)(\d{1,3})$/i);
  if (!m) return null;
  const hemi = m[1].toUpperCase();
  const deg = parseInt(m[2], 10);
  if (isNaN(deg)) return null;
  // Define East as negative, West as positive relative to Earth view (central meridian at 0)
  return hemi === 'W' ? +deg : -deg;
};


const parseLatitudeLongitude = (location?: string | null): { latitude: number | null; longitude: number | null } => {
  if (!location) return { latitude: null, longitude: null };
  const normalized = String(location).toUpperCase().replace(/\s+/g, '');
  const m = normalized.match(/([NS])(\d{1,2})([EW])(\d{1,3})/i);
  if (!m) return { latitude: null, longitude: null };
  const latMag = parseInt(m[2], 10);
  const lonMag = parseInt(m[4], 10);
  if (!Number.isFinite(latMag) || !Number.isFinite(lonMag)) return { latitude: null, longitude: null };
  const latitude = m[1].toUpperCase() === 'N' ? latMag : -latMag;
  const longitude = m[3].toUpperCase() === 'W' ? lonMag : -lonMag;
  return { latitude, longitude };
};

const clampToRange = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const constrainToSolarDiskBounds = (
  x: number,
  y: number,
  geometry: { cx: number; cy: number; radius: number }
): { x: number; y: number } => {
  const minX = geometry.cx - geometry.radius;
  const maxX = geometry.cx + geometry.radius;
  const minY = geometry.cy - geometry.radius;
  const maxY = geometry.cy + geometry.radius;
  return {
    x: clampToRange(x, minX, maxX),
    y: clampToRange(y, minY, maxY),
  };
};

const getSunspotRiskBand = (region: ActiveSunspotRegion): { label: string; color: string } => {
  const c = String(region.magneticClass || '').toUpperCase();
  const m = region.mFlareProbability ?? 0;
  const x = region.xFlareProbability ?? 0;
  if (c.includes('DELTA') || x >= 10 || m >= 50) return { label: 'HIGH', color: '#ef4444' };
  if (c.includes('GAMMA') || m >= 20 || x >= 3) return { label: 'MODERATE', color: '#f97316' };
  if (c.includes('BETA') || m >= 10) return { label: 'LOW', color: '#facc15' };
  return { label: 'MINIMAL', color: '#22c55e' };
};

const normalizeMagneticClass = (value?: string | null): string | null => {
  const raw = String(value || '').trim().toUpperCase();
  if (!raw) return null;
  const compact = raw.replace(/[^A-Z]/g, '');
  const map: Record<string, string> = {
    A: 'ALPHA',
    ALPHA: 'ALPHA',
    B: 'BETA',
    BETA: 'BETA',
    BG: 'BETA-GAMMA',
    BETAGAMMA: 'BETA-GAMMA',
    BD: 'BETA-DELTA',
    BETADELTA: 'BETA-DELTA',
    BGD: 'BETA-GAMMA-DELTA',
    BETAGAMMADELTA: 'BETA-GAMMA-DELTA',
    G: 'GAMMA',
    GAMMA: 'GAMMA',
    D: 'DELTA',
    DELTA: 'DELTA',
  };
  return map[compact] || raw;
};

const toNumberOrNull = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const normalized = trimmed.replace(/%/g, '').replace(/,/g, '');
    const n = Number(normalized);
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const getNumberFromAliases = (item: Record<string, unknown>, aliases: string[]): number | null => {
  const keysByNormalized = new Map<string, string>();
  Object.keys(item).forEach((key) => keysByNormalized.set(key.toLowerCase().replace(/[^a-z0-9]/g, ''), key));

  for (const alias of aliases) {
    const directValue = item[alias];
    const directParsed = toNumberOrNull(directValue);
    if (directParsed !== null) return directParsed;

    const normalizedAlias = alias.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matchedKey = keysByNormalized.get(normalizedAlias);
    if (matchedKey) {
      const parsed = toNumberOrNull(item[matchedKey]);
      if (parsed !== null) return parsed;
    }
  }

  return null;
};

const deriveProbabilityFromMagneticClass = (
  magneticClass: string | null,
  flareType: 'c' | 'm' | 'x',
): number | null => {
  if (!magneticClass) return null;
  const normalized = magneticClass.toUpperCase().replace(/[^A-Z]/g, '');
  const hasDelta = normalized.includes('DELTA') || normalized.endsWith('D');
  const hasGamma = normalized.includes('GAMMA') || normalized.includes('G');
  const hasBeta = normalized.includes('BETA') || normalized.includes('B');

  if (flareType === 'x') {
    if (hasDelta && hasGamma) return 15;
    if (hasDelta) return 8;
    if (hasGamma) return 4;
    return hasBeta ? 1 : 0;
  }

  if (flareType === 'm') {
    if (hasDelta && hasGamma) return 55;
    if (hasDelta) return 35;
    if (hasGamma) return 18;
    return hasBeta ? 8 : 3;
  }

  if (hasDelta && hasGamma) return 85;
  if (hasDelta) return 70;
  if (hasGamma) return 55;
  return hasBeta ? 35 : 15;
};

const extractRegionFromAny = (item: any): string => {
  const rawRegion = item?.region ?? item?.region_number ?? item?.regionNum ?? item?.noaa ?? item?.ar ?? item?.activeRegionNum;
  return rawRegion !== undefined && rawRegion !== null ? String(rawRegion).replace(/[^0-9A-Za-z]/g, '') : '';
};

const extractActiveRegionEntries = (raw: any, source: string) => {
  const regionArray = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.regions)
      ? raw.regions
      : Array.isArray(raw?.activeRegions)
        ? raw.activeRegions
        : [];

  return regionArray
    .map((item: any, idx: number) => {
      const region = extractRegionFromAny(item);
      if (!region) return null;

      const location = (item?.location ?? item?.lat_long ?? item?.latLong ?? '').toString().trim().toUpperCase();
      const coords = parseLatitudeLongitude(location);

      const lat = toNumberOrNull(item?.latitude ?? item?.lat ?? item?.helio_lat ?? item?.hpc_lat ?? item?.latitude_heliographic);
      const lon = normalizeSolarLongitude(toNumberOrNull(item?.longitude ?? item?.lon ?? item?.helio_lon ?? item?.hpc_lon ?? item?.longitude_heliographic));
      const observedTime = parseNoaaUtcTimestamp(item?.observed ?? item?.observed_time ?? item?.obs_time ?? item?.issue_datetime ?? item?.issue_time ?? item?.time_tag ?? item?.date);

      const magneticClass = normalizeMagneticClass(item?.magnetic_classification ?? item?.mag_class ?? item?.magneticClass ?? item?.zurich_classification);

      const cFlareProbability = getNumberFromAliases(item, [
        'c_flare_probability', 'cFlareProbability', 'cflare_probability', 'flare_probability_c', 'prob_c', 'c_prob', 'cclass_probability'
      ]) ?? deriveProbabilityFromMagneticClass(magneticClass, 'c');

      const mFlareProbability = getNumberFromAliases(item, [
        'm_flare_probability', 'mFlareProbability', 'mflare_probability', 'flare_probability_m', 'prob_m', 'm_prob', 'mclass_probability'
      ]) ?? deriveProbabilityFromMagneticClass(magneticClass, 'm');

      const xFlareProbability = getNumberFromAliases(item, [
        'x_flare_probability', 'xFlareProbability', 'xflare_probability', 'flare_probability_x', 'prob_x', 'x_prob', 'xclass_probability'
      ]) ?? deriveProbabilityFromMagneticClass(magneticClass, 'x');

      return {
        region,
        location: location || 'N/A',
        area: toNumberOrNull(item?.area ?? item?.spot_area ?? item?.spotArea ?? item?.area_millionths),
        spotCount: toNumberOrNull(item?.spot_count ?? item?.spotCount ?? item?.number_spots),
        magneticClass,
        classification: (item?.classification ?? item?.region_classification ?? item?.zurich_classification ?? '').toString().trim() || null,
        latitude: coords.latitude ?? lat,
        longitude: normalizeSolarLongitude(coords.longitude ?? lon),
        observedTime,
        cFlareProbability,
        mFlareProbability,
        xFlareProbability,
        protonProbability: getNumberFromAliases(item, ['proton_probability', 'protonProbability', 's1_probability', 'sep_probability', 'prob_s1', 's1_prob']),
        cFlareEvents24h: toNumberOrNull(item?.c_flare_events_24h ?? item?.c_flare_events ?? item?.cflare_events_24h ?? item?.c_events_24h ?? item?.c_event_count),
        mFlareEvents24h: toNumberOrNull(item?.m_flare_events_24h ?? item?.m_flare_events ?? item?.mflare_events_24h ?? item?.m_events_24h ?? item?.m_event_count),
        xFlareEvents24h: toNumberOrNull(item?.x_flare_events_24h ?? item?.x_flare_events ?? item?.xflare_events_24h ?? item?.x_events_24h ?? item?.x_event_count),
        previousActivity: (item?.previous_activity ?? item?.recent_activity ?? item?.activity_summary ?? item?.flare_history ?? item?.recent_events ?? '').toString().trim() || null,
        _sourceIndex: idx,
        source,
      };
    })
    .filter(isValidSunspotRegion);
};

const parseNoaaSolarRegionsText = (raw: string): (Omit<ActiveSunspotRegion, 'trend'> & { _sourceIndex?: number })[] => {
  // The positions below are valid at the time the header states, not at the
  // moment the page loaded - see utils/srsTime.
  const validAtMs = parseSrsValidTime(raw) ?? latestSrsEpoch();
  const lines = raw.split(/\r?\n/);
  return lines
    .map((line, idx) => {
      const l = line.trim();
      if (!/^\d{4,5}\s+/.test(l)) return null;
      const parts = l.split(/\s+/);
      if (parts.length < 8) return null;

      const region = String(parts[0]).replace(/[^0-9A-Za-z]/g, '');
      const location = String(parts[1] || '').toUpperCase();
      const coords = parseLatitudeLongitude(location);

      const area = Number.isFinite(Number(parts[3])) ? Number(parts[3]) : null;
      const spotCount = Number.isFinite(Number(parts[6])) ? Number(parts[6]) : null;
      const magneticClass = normalizeMagneticClass(parts[7] || null);

      if (!region || coords.latitude === null || coords.longitude === null) return null;

      return {
        region,
        location,
        area,
        magneticClass,
        spotCount,
        latitude: coords.latitude,
        longitude: normalizeSolarLongitude(coords.longitude),
        observedTime: validAtMs,
        cFlareProbability: null,
        mFlareProbability: null,
        xFlareProbability: null,
        protonProbability: null,
        cFlareEvents24h: null,
        mFlareEvents24h: null,
        xFlareEvents24h: null,
        previousActivity: null,
        classification: null,
        source: 'solar-regions.txt',
        _sourceIndex: idx,
      };
    })
    .filter((item): item is Omit<ActiveSunspotRegion, 'trend'> => Boolean(item));
};

// Heuristic: Potential earth-directed if a CME is linked and source longitude within ±30°
const isPotentialEarthDirected = (flare: SolarFlare): boolean => {
  // @ts-ignore - we compute hasCME when processing flares
  if (!flare.hasCME) return false;
  const lon = parseLongitude(flare.sourceLocation);
  if (lon === null) return false;
  return Math.abs(lon) <= 30; // tweak if you want stricter/looser
};


const getFirstNumber = (entries: Array<any>, selector: (entry: any) => number | null): number | null => {
  for (const entry of entries) {
    const value = selector(entry);
    if (value !== null && Number.isFinite(value)) return value;
  }
  return null;
};

const getFirstText = (entries: Array<any>, selector: (entry: any) => string | null): string | null => {
  for (const entry of entries) {
    const value = selector(entry);
    if (value && value.trim()) return value;
  }
  return null;
};


const getSunspotDetailCompleteness = (entry: Omit<ActiveSunspotRegion, 'trend'>): number => {
  let score = 0;
  if (entry.magneticClass) score++;
  if (entry.classification) score++;
  if (entry.area !== null) score++;
  if (entry.spotCount !== null) score++;
  if (entry.mFlareProbability !== null) score++;
  if (entry.xFlareProbability !== null) score++;
  if (entry.protonProbability !== null) score++;
  if (entry.previousActivity) score++;
  if (entry.cFlareEvents24h !== null || entry.mFlareEvents24h !== null || entry.xFlareEvents24h !== null) score++;
  return score;
};

// --- REUSABLE COMPONENTS ---

// Time-window selector for imagery sections (SUVI + Coronagraph)
// 12h and 24h are flagged BETA - they load many more frames and
// diff computation is slower on lower-end devices.
const ImageryTimeRangeButtons: React.FC<{
  selected: number;
  onSelect: (hours: number) => void;
}> = ({ selected, onSelect }) => {
  const options = [
    { label: '3h',  hours: 3 },
    { label: '6h',  hours: 6 },
    { label: '12h', hours: 12, beta: true },
    { label: '24h', hours: 24, beta: true },
  ] as const;
  return (
    <div className="flex gap-2 flex-wrap items-center">
      {options.map(({ label, hours, beta }) => (
        <button
          key={hours}
          onClick={() => onSelect(hours)}
          className={`flex items-center gap-1.5 px-3 py-1 text-xs rounded transition-colors ${
            selected === hours
              ? 'bg-sky-600 text-white'
              : 'bg-neutral-700 hover:bg-neutral-600 text-neutral-200'
          }`}
        >
          {label}
          {beta && (
            <span className="inline-flex items-center px-1 py-px rounded text-[9px] font-bold bg-amber-400 text-neutral-900 leading-none tracking-wide">
              BETA
            </span>
          )}
        </button>
      ))}
    </div>
  );
};

const TimeRangeButtons: React.FC<{ onSelect: (duration: number) => void; selected: number }> = ({ onSelect, selected }) => {
  const timeRanges = [
    { label: '1 Hr', hours: 1 },
    { label: '3 Hr', hours: 3 },
    { label: '6 Hr', hours: 6 },
    { label: '12 Hr', hours: 12 },
    { label: '1 Day', hours: 24 },
    { label: '3 Day', hours: 72 },
    { label: '5 Day', hours: 120 },
    { label: '7 Day', hours: 168 },
  ];
  return (
    <div className="flex justify-center gap-2 my-2 flex-wrap">
      {timeRanges.map(({ label, hours }) => (
        <button
          key={hours}
          onClick={() => onSelect(hours * 3600000)}
          className={`px-3 py-1 text-xs rounded transition-colors ${selected === hours * 3600000 ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}
          title={`Show data for the last ${hours} hours`}
        >
          {label}
        </button>
      ))}
    </div>
  );
};

interface InfoModalProps { isOpen: boolean; onClose: () => void; title: string; content: string | React.ReactNode; }
const InfoModal: React.FC<InfoModalProps> = ({ isOpen, onClose, title, content }) => {
  if (!isOpen) return null;
  if (typeof document === 'undefined') return null;
  return createPortal(
    // app-portal: portalled to <body>, so a page embedding these panels (the
    // marketing site) can find it to give it the app's styling.
    <div className="app-portal fixed inset-0 bg-black/80 backdrop-blur-md z-[9999] flex justify-center items-center p-4" onClick={onClose}>
      <div className="relative bg-neutral-950/95 border border-neutral-800/90 rounded-lg shadow-2xl w-full max-w-lg max-h-[85vh] text-neutral-300 flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center p-4 border-b border-neutral-700/80">
          <h3 className="text-xl font-bold text-neutral-200">{title}</h3>
          <button onClick={onClose} className="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"><CloseIcon className="w-6 h-6" /></button>
        </div>
        <div className="overflow-y-auto p-5 styled-scrollbar pr-4 text-sm leading-relaxed">
          {typeof content === 'string' ? (<div dangerouslySetInnerHTML={{ __html: content }} />) : (content)}
        </div>
      </div>
    </div>,
    document.body
  );
};

const LoadingSpinner: React.FC<{ message?: string }> = ({ message }) => (
  <div className="flex flex-col items-center justify-center h-full min-h-[150px] text-neutral-400 italic">
    <svg className="animate-spin h-8 w-8 text-neutral-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
    </svg>
    {message && <p className="mt-2 text-sm">{message}</p>}
  </div>
);

const SolarActivitySummaryDisplay: React.FC<{ summary: SolarActivitySummary | null; onOpenModal: (id: string) => void }> = ({ summary, onOpenModal }) => {
  if (!summary) {
    return (
      <div className="col-span-12 card bg-neutral-950/80 p-6 text-center text-neutral-400 italic">
        Calculating 24-hour summary...
      </div>
    );
  }
  const formatTime = (ts: number) => new Date(ts).toLocaleTimeString('en-NZ', { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="col-span-12 card bg-neutral-950/80 p-6 space-y-4">
      <div className="flex items-center justify-center gap-2">
        <h2 className="text-2xl font-bold text-white text-center">24-Hour Solar Summary</h2>
        <button onClick={() => onOpenModal('solar-summary')} className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700" title="About 24-hour summary metrics">?</button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-neutral-900/70 p-4 rounded-lg border border-neutral-700/60 text-center" title="Peak X-ray class over the last 24h. Higher classes indicate stronger flare energy and elevated CME risk context.">
          <h3 className="text-lg font-semibold text-neutral-200 mb-2">Peak X-ray Flux</h3>
          <p className="text-5xl font-bold" style={{ color: getColorForFlux(summary.highestXray.flux) }}>
            {summary.highestXray.class}
          </p>
          <p className="text-sm text-neutral-400 mt-1">at {formatTime(summary.highestXray.timestamp)}</p>
        </div>

        <div className="bg-neutral-900/70 p-4 rounded-lg border border-neutral-700/60 text-center" title="Counts of stronger flares and potential Earth-directed CME-linked events in the last 24h.">
          <h3 className="text-lg font-semibold text-neutral-200 mb-2">Solar Flares</h3>
          <div className="flex justify-center items-center gap-6 text-2xl font-bold">
            <div>
              <p style={{ color: `rgba(${getCssVar('--solar-flare-x-rgb')})` }}>{summary.flareCounts.x}</p>
              <p className="text-sm font-normal">X-Class</p>
            </div>
            <div>
              <p style={{ color: `rgba(${getCssVar('--solar-flare-m-rgb')})` }}>{summary.flareCounts.m}</p>
              <p className="text-sm font-normal">M-Class</p>
            </div>
            <div>
              <p className="text-sky-300">{summary.flareCounts.potentialCMEs}</p>
              <p className="text-sm font-normal">Potential Earth-Directed CMEs</p>
            </div>
          </div>
        </div>

        <div className="bg-neutral-900/70 p-4 rounded-lg border border-neutral-700/60 text-center" title="Peak >10 MeV proton flux over the last 24h. Elevated proton environments indicate disturbed heliospheric conditions.">
          <h3 className="text-lg font-semibold text-neutral-200 mb-2">Peak Proton Flux</h3>
          <p className="text-5xl font-bold" style={{ color: getColorForProtonFlux(summary.highestProton.flux) }}>
            {summary.highestProton.class}
          </p>
          <p className="text-sm text-neutral-400 mt-1">at {formatTime(summary.highestProton.timestamp)}</p>
        </div>
      </div>
    </div>
  );
};

// --- COMPONENT ---
/**
 * How fast a region's sunspot area is changing, report to report, in the
 * same level colours as the region history charts below it.
 */
const GrowthChart: React.FC<{ history: { atMs: number; area: number | null }[] }> = ({ history }) => {
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  // Fixed per history, so the window does not creep while it is being read.
  const nowMs = useMemo(() => Date.now(), [history]);
  const points = useMemo(() => growthRateSeries(history, nowMs), [history, nowMs]);
  if (points.length < 2) return null;
  return (
    <>
      <LevelChart
        points={points}
        scale={HISTORY_SCALES.growth}
        label="Area change per day"
        format={(v) => `${v > 0 ? '+' : ''}${Math.round(v)} MSH/day`}
        t0={points[0].atMs}
        t1={nowMs}
        step
        hoverMs={hoverMs}
        onHover={setHoverMs}
      />
      {hoverMs != null && (
        <button type="button" onClick={() => setHoverMs(null)} className="text-[10px] text-neutral-300 hover:text-white mt-0.5">
          {new Date(hoverMs).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland', weekday: 'short', day: 'numeric', hour: 'numeric', hour12: true })} <span className="text-neutral-500">✕</span>
        </button>
      )}
    </>
  );
};

const SolarActivityDashboard: React.FC<SolarActivityDashboardProps> = ({ setViewerMedia, setLatestXrayFlux, onViewCMEInVisualization, onViewCoronalHolesInVisualization, refreshSignal, onSuvi195ImageUrlChange, onInitialLoad, onInitialLoadProgress, modalSlug, onModalSlugChange, embed = false }) => {
  const isInitialLoad = useRef(true);
  const reportedInitialTasks = useRef<Set<'solarXray' | 'solarProton' | 'solarFlares' | 'solarRegions'>>(new Set());

  // Which first fetches have finished, whether or not their source answered.
  const [settledTasks, setSettledTasks] = useState<ReadonlySet<string>>(() => new Set());
  const reportInitialTask = useCallback((task: 'solarXray' | 'solarProton' | 'solarFlares' | 'solarRegions') => {
    setSettledTasks((prev) => (prev.has(task) ? prev : new Set([...prev, task])));
    if (!isInitialLoad.current || reportedInitialTasks.current.has(task)) return;
    reportedInitialTasks.current.add(task);
    onInitialLoadProgress?.(task);
  }, [onInitialLoadProgress]);
  // Imagery state - url starts null (no placeholder); spinner shows until fetch completes.
  const [suvi131, setSuvi131] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [suvi304, setSuvi304] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [sdoHmiBc1024, setSdoHmiBc1024] = useState({ url: null as string | null, loading: 'Loading image...' });
  // Each region's spot count against NOAA's report a day earlier, keyed by
  // the last four digits of the region number (the TXT and JSON disagree on
  // whether to carry the leading 1).
  const [spotChanges, setSpotChanges] = useState<Record<string, SpotCountChange>>({});
  const [sdoHmiB1024, setSdoHmiB1024] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [sdoHmiIf1024, setSdoHmiIf1024] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [sdoHmiBc4096, setSdoHmiBc4096] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [sdoHmiB4096, setSdoHmiB4096] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [sdoHmiIf4096, setSdoHmiIf4096] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [suvi195, setSuvi195] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [suvi284, setSuvi284] = useState({ url: null as string | null, loading: 'Loading image...' });
  const [suviWorkerState, setSuviWorkerState] = useState<SuviWorkerStateResponse | null>(null);
  const [suviWorkerLoading, setSuviWorkerLoading] = useState<string | null>('Loading SUVI timeline...');
  const [suviFrameIndex, setSuviFrameIndex] = useState<number>(0);
  const suviFrameIndexRef = useRef<number>(0);
  const [suviDifference, setSuviDifference] = useState<boolean>(false);
  const [suviPlaying, setSuviPlaying] = useState<boolean>(false);
  const [suviPlaybackSpeed, setSuviPlaybackSpeed] = useState<PlaybackSpeedOption>(1);
  const [suviFrameWindowHours, setSuviFrameWindowHours] = useState<number>(3);
  const [suviFrameLoading, setSuviFrameLoading] = useState<boolean>(false);
  const [isFaqOpen, setIsFaqOpen] = useState(false);
  const suviCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const diffWatermarkRef = useRef<HTMLImageElement | null>(null);
  const [coronagraphState, setCoronagraphState] = useState<CoronagraphStateResponse | null>(null);
  const [coronagraphLoading, setCoronagraphLoading] = useState<string | null>('Loading coronagraph data...');
  const [coronagraphSource, setCoronagraphSource] = useState<CoronagraphSourceKey>('ccor1');
  const [coronagraphIndex, setCoronagraphIndex] = useState<number>(0);
  const [coronagraphDifference, setCoronagraphDifference] = useState<boolean>(true);
  const [coronagraphPlaying, setCoronagraphPlaying] = useState<boolean>(false);
  const [coronagraphPlaybackSpeed, setCoronagraphPlaybackSpeed] = useState<PlaybackSpeedOption>(1);
  const [coronagraphFrameWindowHours, setCoronagraphFrameWindowHours] = useState<number>(3);
  const [coronagraphFrameLoading, setCoronagraphFrameLoading] = useState<boolean>(false);
  const [stereoEarthSeparationDeg, setStereoEarthSeparationDeg] = useState<number | null>(null);
  const coronagraphCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Shared with the background imagery preload, so a frame it has already
  // loaded shows without a spinner.
  const loadedFrameUrlsRef = useRef<Set<string>>(preloadedImageUrls);
  const appReady = useAppReady();
  // Refs so playback interval closures always see the latest loading state
  const suviFrameLoadingRef = useRef<boolean>(false);
  const coronagraphFrameLoadingRef = useRef<boolean>(false);
  const [suviGifProgress, setSuviGifProgress] = useState<{done:number;total:number}|null>(null);
  const [coronagraphGifProgress, setCoronagraphGifProgress] = useState<{done:number;total:number}|null>(null);
  const [suviGifPrompt, setSuviGifPrompt] = useState(false);
  const [coronagraphGifPrompt, setCoronagraphGifPrompt] = useState(false);
  const [activeSunImage, setActiveSunImage] = useState<SolarImageryMode>('SUVI_131');

  // Difference-imagery defaults tuned to match provided reference settings.
  // GOES-19 CCOR-1
  const CORONAGRAPH_DIFF_GAIN = 11.5;
  const CORONAGRAPH_DIFF_NOISE_FLOOR = 0;
  const CORONAGRAPH_DIFF_GAMMA = 0.8;
  // SUVI defaults are channel-specific (195 / 304 / 131).
  const SUVI_DIFF_CONFIG_BY_SOURCE: Record<SuviWorkerSourceKey, { gain: number; noiseFloor: number; gamma: number; diffStep: number }> = {
    suvi_195_primary:   { gain: 13.0, noiseFloor: 1, gamma: 0.30, diffStep: 1 },
    suvi_284_primary:   { gain: 32.0, noiseFloor: 3, gamma: 1.00, diffStep: 5 },
    suvi_304_secondary: { gain: 9.0,  noiseFloor: 1, gamma: 0.30, diffStep: 1 },
    suvi_131_secondary: { gain: 15.5, noiseFloor: 7, gamma: 0.90, diffStep: 1 },
  };

  const colorizeCoronagraphDelta = useCallback((normalized: number): [number, number, number] => {
    const t = Math.min(1, Math.max(0, normalized));
    // Multi-stop heat map: black → navy → cyan → yellow → orange → red → white.
    if (t < 0.16) {
      const k = t / 0.16;
      return [0, Math.round(20 * k), Math.round(90 * k)];
    }
    if (t < 0.36) {
      const k = (t - 0.16) / 0.20;
      return [0, Math.round(20 + 170 * k), Math.round(90 + 140 * k)];
    }
    if (t < 0.58) {
      const k = (t - 0.36) / 0.22;
      return [Math.round(255 * k), Math.round(190 + 65 * k), Math.round(230 - 200 * k)];
    }
    if (t < 0.80) {
      const k = (t - 0.58) / 0.22;
      return [255, Math.round(255 - 120 * k), Math.round(30 - 30 * k)];
    }
    const k = (t - 0.80) / 0.20;
    return [255, Math.round(135 + 120 * k), Math.round(255 * k)];
  }, []);

  useEffect(() => {
    onSuvi195ImageUrlChange?.(suvi195.url);
  }, [onSuvi195ImageUrlChange, suvi195.url]);

  // Chart state
  const [allXrayData, setAllXrayData] = useState<any[]>([]);
  const [loadingXray, setLoadingXray] = useState<string | null>('Loading X-ray flux data...');
  const [xrayTimeRange, setXrayTimeRange] = useState<number>(7 * 24 * 60 * 60 * 1000);
  // Which GOES satellite numbers are currently serving as primary/secondary.
  // NOAA can swap these designations, so we read the actual satellite id out
  // of each feed's data rather than hardcoding "18" / "19".
  const [xrayPrimarySatellite, setXrayPrimarySatellite] = useState<number | null>(null);
  const [xraySecondarySatellite, setXraySecondarySatellite] = useState<number | null>(null);
  const [allProtonData, setAllProtonData] = useState<any[]>([]);
  const [loadingProton, setLoadingProton] = useState<string | null>('Loading proton flux data...');
  const [protonTimeRange, setProtonTimeRange] = useState<number>(7 * 24 * 60 * 60 * 1000);

  // Flares
  const [solarFlares, setSolarFlares] = useState<SolarFlare[]>([]);
  const [loadingFlares, setLoadingFlares] = useState<string | null>('Loading solar flares...');
  const [flaresFailed, setFlaresFailed] = useState(false);
  const [selectedFlare, setSelectedFlare] = useState<SolarFlare | null>(null);

  const [activeSunspotRegions, setActiveSunspotRegions] = useState<ActiveSunspotRegion[]>([]);
  const [loadingSunspotRegions, setLoadingSunspotRegions] = useState<string | null>('Loading active sunspot regions...');
  const [lastSunspotRegionsUpdate, setLastSunspotRegionsUpdate] = useState<string | null>(null);
  const [sunspotImageryMode, setSunspotImageryMode] = useState<SunspotImageryMode>('colorized');
  const [selectedSunspotRegion, setSelectedSunspotRegion] = useState<ActiveSunspotRegion | null>(null);
  const [noaaOverallFlareProbabilities, setNoaaOverallFlareProbabilities] = useState<{ c: number; m: number; x: number; sourceDate: string | null } | null>(null);
  const [selectedSunspotCloseupUrl, setSelectedSunspotCloseupUrl] = useState<string | null>(null);
  const [isCloseupImageLoading, setIsCloseupImageLoading] = useState(false);
  const [overviewGeometry, setOverviewGeometry] = useState<{ width: number; height: number; cx: number; cy: number; radius: number } | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  // General state
  const [modalState, setModalState] = useState<{isOpen: boolean; title: string; content: string | React.ReactNode} | null>(null);
  const [currentXraySummary, setCurrentXraySummary] = useState<{ flux: number | null, class: string | null }>({ flux: null, class: null });
  const [currentProtonSummary, setCurrentProtonSummary] = useState<{ flux: number | null, class: string | null }>({ flux: null, class: null });
  const [latestRelevantEvent, setLatestRelevantEvent] = useState<string | null>(null);
  const [lastXrayUpdate, setLastXrayUpdate] = useState<string | null>(null);
  const [lastProtonUpdate, setLastProtonUpdate] = useState<string | null>(null);
  const [lastFlaresUpdate, setLastFlaresUpdate] = useState<string | null>(null);
  const [lastImagesUpdate, setLastImagesUpdate] = useState<string | null>(null);
  const [activitySummary, setActivitySummary] = useState<SolarActivitySummary | null>(null);
  const initialLoadNotifiedRef = useRef(false);
  const forceDirectSdoRef = useRef(false);
  const lastHashRef = useRef<Record<string, string>>({});

  const stampIfChanged = useCallback((key: string, payload: unknown, setter: (value: string) => void) => {
    const hash = stableHash(payload);
    if (lastHashRef.current[key] === hash) return false;
    lastHashRef.current[key] = hash;
    setter(new Date().toLocaleTimeString('en-NZ'));
    if (import.meta.env.DEV) console.info('[data-change]', key, 'changed');
    return true;
  }, []);

  const buildSixHourAnimationUrls = useCallback((baseUrl: string, stepMinutes: number = 10) => {
    const now = Date.now();
    const sixHoursAgo = now - (6 * 60 * 60 * 1000);
    const urls: string[] = [];

    for (let ts = sixHoursAgo; ts <= now; ts += stepMinutes * 60 * 1000) {
      const u = new URL(baseUrl);
      u.searchParams.set('_', String(ts));
      urls.push(u.toString());
    }

    return urls;
  }, []);

  const extractSuviFramesFromIndex = useCallback((html: string, indexUrl: string) => {
    const regex = /href="([^"]+\.png)"/gi;
    const now = Date.now();
    const sixHoursAgo = now - (6 * 60 * 60 * 1000);
    const frames: { url: string; t: number }[] = [];
    let match: RegExpExecArray | null;

    while ((match = regex.exec(html)) !== null) {
      const name = match[1];
      if (name === 'latest.png') continue;
      const startToken = name.match(/_s(\d{8}T\d{6})_/i)?.[1];
      if (!startToken) continue;
      const iso = `${startToken.slice(0,4)}-${startToken.slice(4,6)}-${startToken.slice(6,8)}T${startToken.slice(9,11)}:${startToken.slice(11,13)}:${startToken.slice(13,15)}Z`;
      const t = Date.parse(iso);
      if (!Number.isFinite(t) || t < sixHoursAgo || t > now + 10 * 60 * 1000) continue;
      frames.push({ url: `${indexUrl}${name}`, t });
    }

    return frames.sort((a, b) => a.t - b.t).map((f) => f.url);
  }, []);

  const buildSuviFrameCandidateGroups = useCallback((mode: 'SUVI_131' | 'SUVI_195' | 'SUVI_284' | 'SUVI_304') => {
    const channel = mode === 'SUVI_131' ? '131' : mode === 'SUVI_195' ? '195' : mode === 'SUVI_284' ? '284' : '304';
    const root = mode === 'SUVI_131' ? SUVI_131_INDEX_URL : mode === 'SUVI_195' ? SUVI_195_INDEX_URL : mode === 'SUVI_284' ? SUVI_284_INDEX_URL : SUVI_304_INDEX_URL;
    const now = Date.now();
    const sixHoursAgo = now - (6 * 60 * 60 * 1000);
    const intervalMs = SUVI_FRAME_INTERVAL_MINUTES * 60 * 1000;
    const roundedStart = Math.floor(sixHoursAgo / intervalMs) * intervalMs;
    const frameTimes: number[] = [];

    for (let t = roundedStart; t <= now; t += intervalMs) {
      frameTimes.push(t);
    }

    const toToken = (timestamp: number) => {
      const d = new Date(timestamp);
      const y = d.getUTCFullYear();
      const mo = `${d.getUTCMonth() + 1}`.padStart(2, '0');
      const day = `${d.getUTCDate()}`.padStart(2, '0');
      const h = `${d.getUTCHours()}`.padStart(2, '0');
      const m = `${d.getUTCMinutes()}`.padStart(2, '0');
      const s = `${d.getUTCSeconds()}`.padStart(2, '0');
      return `${y}${mo}${day}T${h}${m}${s}Z`;
    };

    return frameTimes.map((startMs) => {
      const endMs = startMs + intervalMs;
      // Try ±1 and ±2 minute offsets to catch frames that don't land on exact
      // 4-minute boundaries. Only used during background probing, not as the
      // immediate fallback (which uses exact timestamps only to keep it fast).
      const OFFSETS_MS = [0, 60000, -60000, 120000, -120000];
      const candidates: string[] = [];
      for (const offset of OFFSETS_MS) {
        const s = toToken(startMs + offset);
        const e = toToken(endMs + offset);
        candidates.push(
          `${root}or_suvi-l2-ci${channel}_g19_s${s}_e${e}_v1-0-2.png`,
          `${root}or_suvi-l2-ci${channel}_g18_s${s}_e${e}_v1-0-2.png`,
          `${root}or_suvi-l2-ci${channel}_g19_s${s}_e${e}_v1-0-1.png`,
          `${root}or_suvi-l2-ci${channel}_g18_s${s}_e${e}_v1-0-1.png`,
        );
      }
      return candidates;
    });
  }, []);

  const probeImageUrl = useCallback((url: string, timeoutMs: number = 3000) => (
    new Promise<string | null>((resolve) => {
      const img = new Image();
      const timer = window.setTimeout(() => resolve(null), timeoutMs);
      img.onload = () => {
        window.clearTimeout(timer);
        resolve(url);
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = url;
    })
  ), []);

  const buildSuviFallbackUrls = useCallback((mode: 'SUVI_131' | 'SUVI_195' | 'SUVI_284' | 'SUVI_304') => {
    const groups = buildSuviFrameCandidateGroups(mode);
    // Use only the first candidate per group (exact timestamp, g19, v1-0-2)
    // as an immediate placeholder. The directory listing will replace this
    // with confirmed URLs once it loads. Keeps initial count at ~90, not 1800.
    return groups.map((group) => group[0]).filter(Boolean);
  }, [buildSuviFrameCandidateGroups]);

  const buildSuviFrameUrls = useCallback(async (mode: 'SUVI_131' | 'SUVI_195' | 'SUVI_284' | 'SUVI_304') => {
    const groups = buildSuviFrameCandidateGroups(mode);
    const resolved = await Promise.all(groups.map(async (group) => {
      const attempts = await Promise.all(group.map((url) => probeImageUrl(url)));
      return attempts.find(Boolean) ?? null;
    }));
    return resolved.filter((url): url is string => Boolean(url));
  }, [buildSuviFrameCandidateGroups, probeImageUrl]);

  const fetchSuviAnimationFrames = useCallback(async (mode: 'SUVI_131' | 'SUVI_195' | 'SUVI_284' | 'SUVI_304') => {
    const indexUrl = mode === 'SUVI_131' ? SUVI_131_INDEX_URL : mode === 'SUVI_195' ? SUVI_195_INDEX_URL : mode === 'SUVI_284' ? SUVI_284_INDEX_URL : SUVI_304_INDEX_URL;

    try {
      const controller = new AbortController();
      // Increased from 1800ms - directory listing can be slow on first load
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      const response = await fetch(`${indexUrl}?_=${Date.now()}`, { signal: controller.signal });
      window.clearTimeout(timeout);
      if (response.ok) {
        const html = await response.text();
        const parsed = extractSuviFramesFromIndex(html, indexUrl);
        if (parsed.length > 1) return parsed;
      }
    } catch (error) {
      console.warn('SUVI directory listing unavailable, falling back to generated SUVI filenames.', error);
    }

    const generated = await buildSuviFrameUrls(mode);
    if (generated.length > 1) return generated;

    return [];
  }, [buildSuviFrameUrls, extractSuviFramesFromIndex]);

  const solarAnimationSources = useMemo<Record<SolarImageryMode, string>>(() => ({
    SUVI_131: SUVI_131_URL,
    SUVI_304: SUVI_304_URL,
    SUVI_195: SUVI_195_URL,
    SUVI_284: SUVI_284_URL,
    SDO_HMIBC_1024: `${SDO_HMI_BC_1024_URL}?hours=6&format=gif`,
    SDO_HMIIF_1024: `${SDO_HMI_IF_1024_URL}?hours=6&format=gif`,
  }), []);

  const imageryModeLabels: Record<SolarImageryMode, string> = {
    SUVI_131: 'SUVI 131Å',
    SUVI_304: 'SUVI 304Å',
    SUVI_195: 'SUVI 195Å',
    SUVI_284: 'SUVI 284Å',
    SDO_HMIBC_1024: 'SDO HMI Continuum',
    SDO_HMIIF_1024: 'SDO HMI Intensitygram',
  };

  const openSolarImageryAnimation = useCallback(async (mode: SolarImageryMode) => {
    const sourceUrl = solarAnimationSources[mode];
    if (!sourceUrl) return;

    if (mode === 'SUVI_131' || mode === 'SUVI_195' || mode === 'SUVI_284' || mode === 'SUVI_304') {
      setViewerMedia({
        type: 'animation',
        urls: buildSuviFallbackUrls(mode),
      });

      const resolved = await fetchSuviAnimationFrames(mode);
      if (resolved.length > 0) {
        setViewerMedia({
          type: 'animation',
          urls: resolved,
        });
      }
      return;
    }

    const quickFallbackUrls = buildSixHourAnimationUrls(sourceUrl, SUVI_FRAME_INTERVAL_MINUTES);
    setViewerMedia({
      type: 'animation',
      urls: quickFallbackUrls,
    });
  }, [buildSixHourAnimationUrls, buildSuviFallbackUrls, fetchSuviAnimationFrames, setViewerMedia, solarAnimationSources]);

  // Tooltips
  const buildStatTooltip = (title: string, whatItIs: string, auroraEffect: string, advanced: string) => `
    <div class='space-y-3 text-left'>
      <p><strong>${title}</strong></p>
      <p><strong>What this is:</strong> ${whatItIs}</p>
      <p><strong>Why it matters for aurora:</strong> ${auroraEffect}</p>
      <p class='text-xs text-neutral-400'><strong>Advanced:</strong> ${advanced}</p>
    </div>
  `;

  const tooltipContent = useMemo(() => ({
    'current-status': buildStatTooltip(
      'Current Solar Status',
      'A blended now-cast combining live X-ray class, flare probabilities, and active-region load.',
      'Higher status tiers generally mean a more eruption-prone Sun and greater chance of aurora-relevant CME/solar-wind disturbances in coming days.',
      'This is a context score (not a direct aurora forecast): Earth impact still depends on CME trajectory, speed, and IMF orientation on arrival.'
    ),
    'solar-summary': buildStatTooltip(
      '24-Hour Solar Summary',
      'A compact digest of the strongest X-ray activity, strongest proton conditions, and flare/CME counts from the last day.',
      'Helps quickly gauge whether the Sun has recently been quiet, moderately active, or highly eruptive.',
      'Use with coronagraph and in-situ solar-wind data: strong recent activity can raise risk windows, but timing and geoeffectiveness vary.'
    ),
    'xray-flux': buildStatTooltip(
      'GOES X-ray Flux',
      'A live measure of solar X-ray output from flares.',
      'Large spikes mean stronger flares and a higher chance of downstream CME-driven aurora risk in coming days.',
      'Flare classes scale logarithmically (B/C/M/X) from 1-8 Å flux; geoeffectiveness depends on associated CME speed, direction, and IMF coupling at Earth.'
    ),
    'proton-flux': buildStatTooltip(
      'GOES Proton Flux (>=10 MeV)',
      'Counts high-energy protons arriving near Earth.',
      'Raised proton levels indicate energetic solar activity and disturbed space-weather context, sometimes around CME/shock periods.',
      'SEP flux is not a direct aurora brightness metric; use with solar-wind/IMF and geomagnetic indices for operational interpretation.'
    ),
    'suvi-131': buildStatTooltip(
      'SUVI 131Å',
      'Ultraviolet view highlighting very hot flare regions in the corona.',
      'Helps identify active regions likely to produce flare/CME events that can later enhance aurora.',
      'Dominated by high-temperature Fe lines; useful for impulsive heating diagnostics and flare morphology.'
    ),
    'suvi-304': buildStatTooltip(
      'SUVI 304Å',
      'Ultraviolet view of cooler chromospheric/transition-region plasma, including prominences.',
      'Erupting prominences seen here can be linked to CME launches that may influence aurora after transit.',
      'Primarily He II 304 Å emission; useful for filament channel and prominence eruption tracking.'
    ),
    'sdo-hmibc-1024': buildStatTooltip(
      'SDO HMI Continuum',
      'White-light style image showing sunspots and photospheric structure.',
      'Large/complex sunspot groups are often tied to stronger flare potential, which can precede aurora-driving events.',
      'Continuum intensity maps photospheric brightness; active region complexity is often combined with magnetograms for forecast confidence.'
    ),
    'sdo-hmiif-1024': buildStatTooltip(
      'SDO HMI Intensitygram',
      'Image emphasizing photospheric intensity and active-region structure.',
      'Tracks evolving active regions that can produce eruptions relevant to aurora risk windows.',
      'Used alongside line-of-sight magnetic products to infer magnetic stress and flare productivity potential.'
    ),
    'suvi-195': buildStatTooltip(
      'SUVI 195Å',
      'EUV view that highlights coronal structures and large-scale solar atmospheric changes.',
      'Helpful for monitoring evolving coronal regions and disturbances that can precede space-weather changes.',
      '195 Å imagery is useful for tracking coronal morphology over time and identifying evolving active regions.'
    ),
    'suvi-284': buildStatTooltip(
      'SUVI 284Å',
      'EUV view sensitive to quiet-corona and coronal-hole temperatures (~2 MK Fe XV emission).',
      'Excellent for identifying coronal holes - dark regions in 284 Å that drive high-speed solar-wind streams and recurrent geomagnetic activity.',
      '284 Å highlights the boundary between active-region and quiet-Sun plasma; coronal holes appear as persistent dark patches useful for CH area tracking.'
    ),
    'coronagraphy': buildStatTooltip(
      'Multi-source Coronagraphy',
      'A 6-hour rolling stack of coronagraph frames from CCOR-1, CCOR-2, SOHO LASCO, and STEREO-A COR2.',
      'Lets you inspect CME fronts and compare viewpoints to assess possible Earth-directed structure.',
      'Difference imagery highlights motion, but off-axis viewpoints (especially STEREO when far from Earth longitude) can mislead halo interpretation.'
    ),
    'solar-flares': buildStatTooltip(
      'Solar Flares List',
      'Recent flare detections and classes from monitoring feeds.',
      'More frequent and stronger flares usually mean a more active Sun and greater chance of aurora-supporting disturbances.',
      'Flare class alone is insufficient; CME association, source longitude, and magnetic orientation govern Earth impact potential.'
    ),
    'solar-imagery': buildStatTooltip(
      'Solar Imagery Types',
      'Different wavelengths show different layers and temperatures of the Sun.',
      'Using several layers together improves confidence in spotting features that can lead to aurora-driving events.',
      'Multi-wavelength context supports feature cross-identification (flares, filaments, coronal holes, active-region evolution).'
    ),
    'active-sunspots': buildStatTooltip(
      'Active Sunspot Regions',
      'NOAA active region telemetry including location and magnetic complexity indicators.',
      'Complex, large regions increase the chance of major flares and CME launches that can impact auroral conditions.',
      'Processed imagery overlays map heliographic region coordinates onto the visible disk and add labelled close-up tiles.'
    ),
    'coronal-holes': buildStatTooltip(
      'Coronal Hole Tracker',
      "Dark patches in SUVI 195 where the Sun's magnetic field is open instead of looping back down, so the solar wind escapes freely.",
      'The stream from a hole reaches Earth two to four days after the hole crosses the middle of the disk, and a fast one can produce aurora for several nights running with no flare or CME involved at all.',
      "Speed is estimated from the hole's angular width and darkness, taken from the measurement closest to central meridian passage because a hole is foreshortened near the limb. Polarity is read from the signed flux inside the footprint on the HMI line-of-sight magnetogram: positive gives an away sector (By greater than zero), negative a toward sector, and the Russell-McPherron effect makes one of those far more geoeffective depending on the time of year."
    )
  }), []);

  const openModal = useCallback((id: string) => {
    const contentData = tooltipContent[id as keyof typeof tooltipContent];
    if (contentData) {
      let title = '';
      if (id === 'current-status') title = 'About Current Solar Status';
      else if (id === 'solar-summary') title = 'About 24-Hour Solar Summary';
      else if (id === 'xray-flux') title = 'About GOES X-ray Flux';
      else if (id === 'proton-flux') title = 'About GOES Proton Flux (>=10 MeV)';
      else if (id === 'suvi-131') title = 'About SUVI 131Å Imagery';
      else if (id === 'suvi-304') title = 'About SUVI 304Å Imagery';
      else if (id === 'sdo-hmibc-1024') title = 'About SDO HMI Continuum Imagery';
      else if (id === 'sdo-hmiif-1024') title = 'About SDO HMI Intensitygram Imagery';
      else if (id === 'suvi-195') title = 'About SUVI 195Å Imagery';
      else if (id === 'suvi-284') title = 'About SUVI 284Å Imagery';
      else if (id === 'coronagraphy') title = 'About Multi-source Coronagraphy';
      else if (id === 'solar-flares') title = 'About Solar Flares';
      else if (id === 'solar-imagery') title = 'About Solar Imagery Types';
      else if (id === 'coronal-holes') title = 'About the Coronal Hole Tracker';
      else if (id === 'active-sunspots') title = 'About Active Sunspot Regions';
      else title = (id.charAt(0).toUpperCase() + id.slice(1)).replace(/([A-Z])/g, ' $1').trim();
      setModalState({ isOpen: true, title: title, content: contentData });
      onModalSlugChange?.(`${id}-tooltip`);
    }
  }, [onModalSlugChange, tooltipContent]);

  const closeModal = useCallback(() => {
    setModalState(null);
    onModalSlugChange?.(null);
  }, [onModalSlugChange]);

  useEffect(() => {
    if (!modalSlug) {
      setModalState(null);
      return;
    }
    const id = modalSlug.endsWith('-tooltip')
      ? modalSlug.slice(0, -'-tooltip'.length)
      : modalSlug;
    const contentData = tooltipContent[id as keyof typeof tooltipContent];
    if (!contentData) return;

    let title = '';
    if (id === 'current-status') title = 'About Current Solar Status';
    else if (id === 'solar-summary') title = 'About 24-Hour Solar Summary';
    else if (id === 'xray-flux') title = 'About GOES X-ray Flux';
    else if (id === 'proton-flux') title = 'About GOES Proton Flux (>=10 MeV)';
    else if (id === 'suvi-131') title = 'About SUVI 131Å Imagery';
    else if (id === 'suvi-304') title = 'About SUVI 304Å Imagery';
    else if (id === 'sdo-hmibc-1024') title = 'About SDO HMI Continuum Imagery';
    else if (id === 'sdo-hmiif-1024') title = 'About SDO HMI Intensitygram Imagery';
    else if (id === 'suvi-195') title = 'About SUVI 195Å Imagery';
    else if (id === 'suvi-284') title = 'About SUVI 284Å Imagery';
    else if (id === 'coronagraphy') title = 'About Multi-source Coronagraphy';
    else if (id === 'solar-flares') title = 'About Solar Flares';
    else if (id === 'solar-imagery') title = 'About Solar Imagery Types';
    else if (id === 'coronal-holes') title = 'About the Coronal Hole Tracker';
    else if (id === 'active-sunspots') title = 'About Active Sunspot Regions';
    else title = (id.charAt(0).toUpperCase() + id.slice(1)).replace(/([A-Z])/g, ' $1').trim();

    setModalState({ isOpen: true, title, content: contentData });
  }, [modalSlug, tooltipContent]);

  const fetchImage = useCallback(async (url: string, setState: React.Dispatch<React.SetStateAction<{url: string | null, loading: string | null}>>, isVideo: boolean = false, addCacheBuster: boolean = true, fallbackUrl?: string) => {
    const cacheKey = `${url}::${isVideo ? 'video' : 'image'}`;
    const cached = solarImageCache.get(cacheKey);
    const now = Date.now();

    // Already cached and fresh - update state immediately.
    if (cached && now - cached.fetchedAt < SOLAR_IMAGE_CACHE_TTL_MS) {
      setState({ url: cached.url, loading: null });
      setLastImagesUpdate(new Date(cached.fetchedAt).toLocaleTimeString('en-NZ'));
      return;
    }

    // Mark as loading without wiping url - caller decides what to show while waiting.
    setState(prev => ({ url: prev.url, loading: `Loading ${isVideo ? 'video' : 'image'}...` }));

    const fetchUrl = addCacheBuster ? `${url}?_=${now}` : url;

    if (isVideo) {
      solarImageCache.set(cacheKey, { url, fetchedAt: now });
      setState({ url, loading: null });
      stampIfChanged('solar-image-'+url, { url: fetchUrl }, setLastImagesUpdate);
      return;
    }

    enqueueImageLoad(() => {
      const loadAttempt = async (attempt: number) => {
        try {
          if (isLikelySameOriginOrProxy(fetchUrl)) {
            // Same-origin or explicit proxy URL - fetch as blob to get an objectURL.
            const blob = await fetchWithTimeoutAndRetry(fetchUrl, 'blob') as Blob;
            if (!blob.type.startsWith('image/')) {
              throw new Error(`Expected image blob but got ${blob.type || 'unknown'}`);
            }
            const objectUrl = URL.createObjectURL(blob);
            solarImageCache.set(cacheKey, { url: objectUrl, fetchedAt: Date.now() });
            setState({ url: objectUrl, loading: null });
          } else {
            // Cross-origin image (JSOC, NOAA SUVI, etc.) - set as img src directly.
            solarImageCache.set(cacheKey, { url: fetchUrl, fetchedAt: Date.now() });
            setState({ url: fetchUrl, loading: null });
          }
          stampIfChanged('solar-image-'+url, { url: fetchUrl }, setLastImagesUpdate);
          if (import.meta.env.DEV) console.info('[solar-preload] image loaded', url);
          releaseImageLoadSlot();
        } catch {
          if (attempt < MAX_FETCH_RETRIES) {
            // Keep loading state, retry silently - don't flash an error to the user.
            setState(prev => ({ url: prev.url, loading: 'Retrying…' }));
            window.setTimeout(() => { void loadAttempt(attempt + 1); }, 350 * (attempt + 1));
            return;
          }
          const proxyTarget = extractTargetUrlFromProxy(fetchUrl);
          if (proxyTarget) {
            forceDirectSdoRef.current = true;
            solarImageCache.set(cacheKey, { url: proxyTarget, fetchedAt: Date.now() });
            setState({ url: proxyTarget, loading: null });
            releaseImageLoadSlot();
            return;
          }
          // Try fallback URL if primary failed
          if (fallbackUrl && fallbackUrl !== url) {
            console.info('[solar-image] primary failed, trying fallback:', fallbackUrl);
            const fallbackFetchUrl = addCacheBuster ? `${fallbackUrl}?_=${Date.now()}` : fallbackUrl;
            const fallbackCacheKey = `${fallbackUrl}::image`;
            solarImageCache.set(fallbackCacheKey, { url: fallbackFetchUrl, fetchedAt: Date.now() });
            setState({ url: fallbackFetchUrl, loading: null });
            stampIfChanged('solar-image-'+fallbackUrl, { url: fallbackFetchUrl }, setLastImagesUpdate);
            releaseImageLoadSlot();
            return;
          }
          setState(prev => ({ url: prev.url, loading: 'Failed to load - tap to retry' }));
          releaseImageLoadSlot();
        }
      };
      void loadAttempt(0);
    });
  }, [stampIfChanged, forceDirectSdoRef]);


  const prefetchSolarImage = useCallback((url: string) => {
    const cacheKey = `${url}::image`;
    const now = Date.now();
    const cached = solarImageCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < SOLAR_IMAGE_CACHE_TTL_MS) return;

    const fetchUrl = `${url}?_=${now}`;
    const img = new Image();
    img.onload = () => {
      solarImageCache.set(cacheKey, { url: fetchUrl, fetchedAt: Date.now() });
    };
    img.onerror = () => {
      solarImageCache.set(cacheKey, { url: fetchUrl, fetchedAt: Date.now() });
    };
    img.src = fetchUrl;
  }, []);


  // Each address through the app's shared fetch first - which takes over a
  // request started early on opening (utils/solarBoot) and shares one with
  // any panel asking at the same moment - then the retrying fetch.
  const fetchFirstAvailableJson = useCallback(async (urls: string[]) => {
    let lastError: Error | null = null;
    for (const url of urls) {
      try {
        return JSON.parse(await sharedFetchText(url, { timeoutMs: 15000, maxAgeMs: 15000 }));
      } catch { /* the retrying fetch below */ }
      try {
        return await fetchWithTimeoutAndRetry(`${url}?_=${Date.now()}`, 'json');
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('Unknown fetch error');
      }
    }
    throw lastError ?? new Error('No data endpoint available');
  }, []);

  const fetchFirstAvailableText = useCallback(async (urls: string[]) => {
    let lastError: Error | null = null;
    for (const url of urls) {
      try {
        return await sharedFetchText(url, { timeoutMs: 15000, maxAgeMs: 15000 });
      } catch { /* the retrying fetch below */ }
      try {
        return await fetchWithTimeoutAndRetry(`${url}?_=${Date.now()}`, 'text') as string;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('Unknown fetch error');
      }
    }
    throw lastError ?? new Error('No text endpoint available');
  }, []);

  const fetchXrayFlux = useCallback(async (opts: { recentOnly?: boolean } = {}) => {
    if (isInitialLoad.current) {
        setLoadingXray('Loading X-ray flux data...');
    }
    try {
      // Primary satellite drives the main status/summary as before. Secondary
      // is fetched in parallel purely as a backup chart line - if it fails,
      // we still render the primary line exactly like before this change.
      const [primaryResult, secondaryResult] = await Promise.allSettled([
        // Topped up from what is already held; the full lists are the fallback.
        fetchGoesXrays('primary', opts).catch(() => fetchFirstAvailableJson(NOAA_XRAY_FLUX_URLS)),
        fetchGoesXrays('secondary', opts).catch(() => fetchFirstAvailableJson(NOAA_XRAY_FLUX_URLS_SECONDARY)),
      ]);

      if (primaryResult.status === 'rejected') {
        throw primaryResult.reason instanceof Error
          ? primaryResult.reason
          : new Error('Unknown fetch error');
      }

      const rawData = primaryResult.value;
      const secondaryRawData = secondaryResult.status === 'fulfilled' ? secondaryResult.value : [];

      const groupedData = new Map();
      rawData.forEach((d: any) => {
        const time = new Date(d.time_tag).getTime();
        if (!groupedData.has(time)) groupedData.set(time, { time, short: null, secondaryShort: null });
        if (d.energy === "0.1-0.8nm") groupedData.get(time).short = parseFloat(d.flux);
      });

      let secondarySatelliteNumber: number | null = null;
      secondaryRawData.forEach((d: any) => {
        const time = new Date(d.time_tag).getTime();
        if (!groupedData.has(time)) groupedData.set(time, { time, short: null, secondaryShort: null });
        if (d.energy === "0.1-0.8nm") {
          groupedData.get(time).secondaryShort = parseFloat(d.flux);
          if (typeof d.satellite === 'number') secondarySatelliteNumber = d.satellite;
        }
      });

      // The newest reading's satellite: a week of held rows can span a switch.
      const primarySatelliteNumber = [...rawData].reverse().find((d: any) => typeof d.satellite === 'number')?.satellite ?? null;
      setXrayPrimarySatellite(primarySatelliteNumber);
      setXraySecondarySatellite(secondarySatelliteNumber);

      const processedData = Array.from(groupedData.values())
        .filter(d =>
          (d.short !== null && !isNaN(d.short)) ||
          (d.secondaryShort !== null && !isNaN(d.secondaryShort))
        )
        .sort((a,b) => a.time - b.time);
        if (!processedData.length) {
          setLoadingXray('No valid X-ray data.');
          setAllXrayData([]);
          setLatestXrayFlux(null);
          setCurrentXraySummary({ flux: null, class: 'N/A' });
          stampIfChanged('solar-xray', processedData, setLastXrayUpdate);
          return;
        }
        setAllXrayData(processedData);
        setLoadingXray(null);
        // Prefer the primary satellite's latest reading for the headline
        // summary; only fall back to the secondary if primary is missing
        // at the most recent timestamp (i.e. primary is actually down).
        const lastEntry = processedData[processedData.length - 1];
        const latestFluxValue = (lastEntry.short !== null && !isNaN(lastEntry.short))
          ? lastEntry.short
          : lastEntry.secondaryShort;
        setLatestXrayFlux(latestFluxValue);
        setCurrentXraySummary({ flux: latestFluxValue, class: getXrayClass(latestFluxValue) });
        stampIfChanged('solar-xray', processedData, setLastXrayUpdate);
    } catch (e: any) {
      console.error('Error fetching X-ray flux:', e);
      setLoadingXray(`Error: ${e?.message || 'Unknown error'}`);
      setLatestXrayFlux(null);
      setCurrentXraySummary({ flux: null, class: 'N/A' });
      // keep previous last-changed timestamp on failed fetch
    } finally {
      reportInitialTask('solarXray');
    }
  }, [fetchFirstAvailableJson, reportInitialTask, setLatestXrayFlux, stampIfChanged]);

  const fetchProtonFlux = useCallback(async (opts: { recentOnly?: boolean } = {}) => {
    if (isInitialLoad.current) {
        setLoadingProton('Loading proton flux data...');
    }
    try {
      const rawData = await fetchGoesProtons('primary', opts).catch(() => fetchFirstAvailableJson(NOAA_PROTON_FLUX_URLS));
        const processedData = rawData
          .filter((d: any) => d.energy === ">=10 MeV" && d.flux !== null && !isNaN(d.flux))
          .map((d: any) => ({ time: new Date(d.time_tag).getTime(), flux: parseFloat(d.flux) }))
          .sort((a: any, b: any) => a.time - b.time);
        if (!processedData.length) {
          setLoadingProton('No valid >=10 MeV proton data.');
          setAllProtonData([]);
          setCurrentProtonSummary({ flux: null, class: 'N/A' });
          stampIfChanged('solar-proton', processedData, setLastProtonUpdate);
          return;
        }
        setAllProtonData(processedData);
        setLoadingProton(null);
        const latestFluxValue = processedData[processedData.length - 1].flux;
        setCurrentProtonSummary({ flux: latestFluxValue, class: getProtonClass(latestFluxValue) });
        stampIfChanged('solar-proton', processedData, setLastProtonUpdate);
    } catch (e: any) {
      console.error('Error fetching proton flux:', e);
      setLoadingProton(`Error: ${e?.message || 'Unknown error'}`);
      setCurrentProtonSummary({ flux: null, class: 'N/A' });
      // keep previous last-changed timestamp on failed fetch
    } finally {
      reportInitialTask('solarProton');
    }
  }, [fetchFirstAvailableJson, reportInitialTask, stampIfChanged]);

  const fetchFlares = useCallback(async () => {
    if (isInitialLoad.current) {
        setLoadingFlares('Loading solar flares...');
    }
    try {
      const data = await fetchFlareData();
      if (!data || data.length === 0) {
        setSolarFlares([]);
        setLoadingFlares(null);
        setFlaresFailed(false);
        stampIfChanged('solar-flares', [], setLastFlaresUpdate);
        return;
      }
      const processedData = data.map((flare: SolarFlare) => ({
        ...flare,
        // add derived property for convenience
        hasCME: flare.linkedEvents?.some((e: any) => e.activityID.includes('CME')) ?? false,
      })) as (SolarFlare & { hasCME: boolean })[];
      setSolarFlares(processedData);
      setLoadingFlares(null);
      setFlaresFailed(false);
      stampIfChanged('solar-flares', processedData, setLastFlaresUpdate);
      const firstStrong = processedData.find(f => f.classType?.startsWith('M') || f.classType?.startsWith('X'));
      if (firstStrong) setLatestRelevantEvent(`${firstStrong.classType} flare at ${formatNZTimestamp(firstStrong.peakTime)}`);
    } catch (error) {
      console.error('Error fetching flares:', error);
      // NASA down: no spinner and no error text - the section shows the
      // NASA offline badge instead (and keeps any flares it already had).
      setLoadingFlares(null);
      setFlaresFailed(true);
      // keep previous last-changed timestamp on failed fetch
    } finally {
      reportInitialTask('solarFlares');
    }
  }, [reportInitialTask, stampIfChanged]);

  const fetchNoaaSolarProbabilities = useCallback(async () => {
    try {
      const raw = await fetchFirstAvailableJson([NOAA_SOLAR_PROBABILITIES_URL]);
      const rows = Array.isArray(raw) ? raw : [];
      const latest = [...rows].sort((a, b) => {
        const ta = parseNoaaUtcTimestamp(a?.date) ?? 0;
        const tb = parseNoaaUtcTimestamp(b?.date) ?? 0;
        return tb - ta;
      })[0];

      if (!latest) {
        setNoaaOverallFlareProbabilities(null);
        return;
      }

      const c = toNumberOrNull(latest?.c_class_1_day ?? latest?.c_class) ?? 0;
      const m = toNumberOrNull(latest?.m_class_1_day ?? latest?.m_class) ?? 0;
      const x = toNumberOrNull(latest?.x_class_1_day ?? latest?.x_class) ?? 0;

      setNoaaOverallFlareProbabilities({
        c: Math.max(0, Math.min(100, c)),
        m: Math.max(0, Math.min(100, m)),
        x: Math.max(0, Math.min(100, x)),
        sourceDate: latest?.date ? String(latest.date) : null,
      });
    } catch (error) {
      console.error('Error fetching NOAA solar probabilities:', error);
      setNoaaOverallFlareProbabilities(null);
    }
  }, [fetchFirstAvailableJson]);

  const fetchSunspotRegions = useCallback(async () => {
    if (isInitialLoad.current) {
      setLoadingSunspotRegions('Loading active sunspot regions...');
    }

    try {
      // ── Step 1: TXT file is authoritative ──────────────────────────────────
      // solar-regions.txt defines which regions exist and provides:
      // region number, location (lat/lon), area, spot count, magnetic class.
      // Only regions in this file are shown - JSON is supplementary only.
      // All four at once: the JSON and positions used to wait for the text
      // file, a second round trip before the regions could show.
      const supplementary = Promise.all([
        fetchFirstAvailableJson([NOAA_SUNSPOT_REPORT_URL]).catch(() => null),
        fetchFirstAvailableJson([NOAA_SOLAR_REGIONS_JSON_URL]).catch(() => null),
        fetchSharpByRegion(),
      ]);
      supplementary.catch(() => {});
      const rawText = await fetchFirstAvailableText([NOAA_ACTIVE_REGIONS_TEXT_URL]);
      const textRegions = parseNoaaSolarRegionsText(rawText);

      if (textRegions.length === 0) {
        setActiveSunspotRegions([]);
        setLoadingSunspotRegions(null);
        stampIfChanged('solar-regions', [], setLastSunspotRegionsUpdate);
        return;
      }

      // Build a lookup by region number for fast merging
      const txtByRegion = new Map<string, Omit<ActiveSunspotRegion, 'trend'>>();
      textRegions.forEach(r => txtByRegion.set(r.region, r));

      // ── Step 2: JSON for supplementary data - one entry per region ─────────
      // sunspot_report.json: flare probabilities, spot count, magnetic class
      // solar_regions.json:  same, different field names - both tried, latest wins
      // SHARP positions ride along: NOAA says which regions exist, HMI says
      // where they are now. See utils/sharpPositions.
      const [sunspotReportRaw, solarRegionsRaw, sharp] = await supplementary;

      // solar_regions.json keeps a row per region per day, so the day-on-day
      // change in each region's spot count is already in this download.
      if (Array.isArray(solarRegionsRaw)) {
        const byKey: Record<string, SpotCountChange> = {};
        for (const [id, change] of Object.entries(spotCountChanges(solarRegionsRaw))) byKey[id.slice(-4)] = change;
        setSpotChanges(byKey);
      }

      // Extract JSON entries, keyed by region - keep only the LATEST entry per region
      const jsonByRegion = new Map<string, any>();
      const processJsonSource = (raw: any, source: string) => {
        if (!raw) return;
        const entries = extractActiveRegionEntries(raw, source);
        entries.forEach(entry => {
          if (!txtByRegion.has(entry.region)) return; // only augment regions from TXT
          const existing = jsonByRegion.get(entry.region);
          // Keep the latest entry by observedTime
          if (!existing || (entry.observedTime ?? 0) > (existing.observedTime ?? 0)) {
            jsonByRegion.set(entry.region, entry);
          }
        });
      };
      processJsonSource(sunspotReportRaw, 'sunspot_report.json');
      processJsonSource(solarRegionsRaw, 'solar_regions.json');

      // ── Step 3: Merge - TXT is primary, JSON fills in extras ───────────────
      const merged: ActiveSunspotRegion[] = textRegions.map(txt => {
        const json = jsonByRegion.get(txt.region) ?? null;

        // Trend: compare TXT area with JSON area if available
        let trend: ActiveSunspotRegion['trend'] = 'Stable';
        if (txt.area !== null && json?.area !== null && json?.area !== undefined) {
          const delta = (txt.area as number) - (json.area as number);
          if (delta >= 15) trend = 'Growing';
          else if (delta <= -15) trend = 'Shrinking';
        }

        return {
          // TXT fields are authoritative for identity and position
          region: txt.region,
          location: txt.location,
          latitude: txt.latitude,
          longitude: txt.longitude,
          area: txt.area,
          spotCount: txt.spotCount ?? json?.spotCount ?? null,
          magneticClass: txt.magneticClass ?? json?.magneticClass ?? null,
          classification: json?.classification ?? null,
          // The text bulletin's own validity time first: those are ITS
          // positions. The JSON's time belongs to the JSON's positions, and
          // "now" was never right - it meant no rotation correction at all.
          observedTime: txt.observedTime ?? json?.observedTime ?? latestSrsEpoch(),
          // JSON supplements probability data
          cFlareProbability: json?.cFlareProbability ?? null,
          mFlareProbability: json?.mFlareProbability ?? null,
          xFlareProbability: json?.xFlareProbability ?? null,
          protonProbability: json?.protonProbability ?? null,
          cFlareEvents24h: json?.cFlareEvents24h ?? null,
          mFlareEvents24h: json?.mFlareEvents24h ?? null,
          xFlareEvents24h: json?.xFlareEvents24h ?? null,
          previousActivity: json?.previousActivity ?? null,
          source: 'solar-regions.txt',
          trend,
        };
      })
      // Before the Earth-facing filter, so a region is judged by where it is
      // now rather than where it was at midnight.
      .map(r => withSharpPosition(r, sharp, 'observedTime'))
      .filter(r => isEarthFacingCoordinate(r.latitude, r.longitude))
      .filter(r => (r.area ?? 0) >= ACTIVE_REGION_MIN_AREA_MSH)
      .sort((a, b) => (b.area ?? -1) - (a.area ?? -1));

      const dedupedLatest = merged;

      setActiveSunspotRegions(dedupedLatest);
      setLoadingSunspotRegions(null);
      stampIfChanged('solar-regions', dedupedLatest, setLastSunspotRegionsUpdate);
    } catch (error) {
      console.error('Error fetching active sunspot regions:', error);
      // NOAA unreachable: the sunspot-history worker keeps the same list.
      const kept = await fetchSunspotHistory().catch(() => null);
      const fromWorker: ActiveSunspotRegion[] = kept ? Object.values(kept)
        .filter((r) => r.active && r.current.latitude != null && r.current.longitude != null)
        .map((r) => ({
          region: r.id,
          location: r.current.location ?? 'N/A',
          area: r.current.areaMsh,
          magneticClass: r.current.magClass,
          spotCount: r.current.spotCount,
          latitude: r.current.latitude,
          longitude: r.current.longitude,
          observedTime: r.lastSeenMs,
          trend: 'Stable' as const,
          cFlareProbability: r.current.cFlareProbability,
          mFlareProbability: r.current.mFlareProbability,
          xFlareProbability: r.current.xFlareProbability,
          protonProbability: r.current.protonProbability,
          cFlareEvents24h: null, mFlareEvents24h: null, xFlareEvents24h: null,
          previousActivity: null,
          classification: r.current.mcintosh,
          source: 'sunspot-history',
        }))
        .filter((r) => isEarthFacingCoordinate(r.latitude, longitudeAt(r.longitude as number, r.observedTime as number, Date.now())))
        .sort((a, b) => (b.area ?? -1) - (a.area ?? -1)) : [];
      setActiveSunspotRegions(fromWorker);
      setLoadingSunspotRegions(fromWorker.length ? null : `Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      reportInitialTask('solarRegions');
    }
  }, [fetchFirstAvailableJson, fetchFirstAvailableText, reportInitialTask, stampIfChanged]);

  const runAllUpdates = useCallback(() => {
    // The trackers need the HMI imagery, the regions and their probabilities,
    // and the flares (a region's card lists what it has launched). Embedded,
    // that is all that is loaded.
    fetchImage(resolveSdoImageUrl(SDO_HMI_BC_1024_URL, forceDirectSdoRef.current), setSdoHmiBc1024, false, false, SDO_HMI_BC_1024_FALLBACK);
    fetchImage(resolveSdoImageUrl(SDO_HMI_B_1024_URL, forceDirectSdoRef.current), setSdoHmiB1024, false, false, SDO_HMI_B_1024_FALLBACK);
    fetchImage(resolveSdoImageUrl(SDO_HMI_IF_1024_URL, forceDirectSdoRef.current), setSdoHmiIf1024, false, false, SDO_HMI_IF_1024_FALLBACK);
    fetchFlares();
    fetchSunspotRegions();
    fetchNoaaSolarProbabilities();
    if (embed) return;
    fetchImage(SUVI_131_URL, setSuvi131);
    fetchImage(SUVI_304_URL, setSuvi304);
    fetchImage(SUVI_195_URL, setSuvi195);
    fetchImage(SUVI_284_URL, setSuvi284);
    if (isInitialLoad.current) {
      // On opening, the latest hours first - on a first visit that is a small
      // file instead of a week's, and the page can show on it - then the rest
      // of the week straight after. On a return visit both are the same small
      // top-up, and the second is answered from the first.
      void fetchXrayFlux({ recentOnly: true }).then(() => whenAppIdle()).then(() => fetchXrayFlux());
      void fetchProtonFlux({ recentOnly: true }).then(() => whenAppIdle()).then(() => fetchProtonFlux());
    } else {
      fetchXrayFlux();
      fetchProtonFlux();
    }
  }, [embed, fetchFlares, fetchImage, fetchNoaaSolarProbabilities, fetchProtonFlux, fetchSunspotRegions, fetchXrayFlux, stampIfChanged]);

  const fetchCoronagraphState = useCallback(async () => {
    try {
      setCoronagraphLoading((prev) => prev ?? 'Refreshing coronagraph data...');
      // Shared: a preload or another panel's read from the last few seconds
      // is taken over; anything older is read again.
      const url = `${CORONAGRAPHY_WORKER_BASE}/api/state`;
      const data = (await sharedFetchJson(url, { maxAgeMs: WORKER_STATE_SHARE_MS, timeoutMs: FETCH_TIMEOUT_MS })
        .catch(() => fetchWithTimeoutAndRetry(`${url}?_=${Date.now()}`, 'json'))) as CoronagraphStateResponse;
      if (!data?.ok) throw new Error('Worker state returned not-ok response');
      setCoronagraphState(data);
      setCoronagraphLoading(null);
    } catch (error) {
      console.error('Error fetching coronagraph worker state:', error);
      setCoronagraphLoading(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, []);

  const fetchSuviWorkerState = useCallback(async () => {
    try {
      setSuviWorkerLoading((prev) => prev ?? 'Refreshing SUVI timeline...');
      // Shared, as for the coronagraphs above.
      const url = `${SUVI_DIFF_WORKER_BASE}/api/state`;
      const data = (await sharedFetchJson(url, { maxAgeMs: WORKER_STATE_SHARE_MS, timeoutMs: SUVI_WORKER_FETCH_TIMEOUT_MS })
        .catch(() => fetchWithTimeoutAndRetry(`${url}?_=${Date.now()}`, 'json',
          { timeoutMs: SUVI_WORKER_FETCH_TIMEOUT_MS, retries: 1, cache: 'no-store' }))) as SuviWorkerStateResponse;
      if (!data?.ok) throw new Error('SUVI worker state returned not-ok response');
      setSuviWorkerState(data);
      setSuviWorkerLoading(null);
    } catch (error) {
      console.error('Error fetching SUVI worker state:', error);
      setSuviWorkerLoading(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }, []);

  const fetchStereoEarthSeparation = useCallback(async () => {
    try {
      const data = await fetchWithTimeoutAndRetry(`${SOLO_BASE}/solo/position`, 'json') as any;
      const sep = data?.positions?.derived?.stereo_earth_lon_sep_deg;
      setStereoEarthSeparationDeg(Number.isFinite(sep) ? Number(sep) : null);
    } catch {
      setStereoEarthSeparationDeg(null);
    }
  }, []);

  // Coronagraphs, the SUVI timeline and STEREO's position feed panels an
  // embed does not show.
  const fetchPanelsOnly = useCallback(() => {
    if (embed) return;
    fetchCoronagraphState();
    fetchSuviWorkerState();
    fetchStereoEarthSeparation();
  }, [embed, fetchCoronagraphState, fetchSuviWorkerState, fetchStereoEarthSeparation]);

  useEffect(() => {
    runAllUpdates();
    fetchPanelsOnly();
    return registerDatasetTicker('solar-activity-data', () => {
      runAllUpdates();
      fetchPanelsOnly();
    }, REFRESH_INTERVAL_MS);
  }, [runAllUpdates, fetchPanelsOnly]);


  // The 4096px frames behind the region zoom are several megabytes each, so
  // they are warmed once the app is up and idle, not while the page is still
  // loading what it opens on.
  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;
    void whenAppIdle().then(() => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        prefetchSolarImage(resolveSdoImageUrl(SDO_HMI_BC_4096_URL, forceDirectSdoRef.current));
        prefetchSolarImage(resolveSdoImageUrl(SDO_HMI_B_4096_URL, forceDirectSdoRef.current));
        prefetchSolarImage(resolveSdoImageUrl(SDO_HMI_IF_4096_URL, forceDirectSdoRef.current));
      }, 1800);
    });
    return () => { cancelled = true; if (timer) window.clearTimeout(timer); };
  }, [prefetchSolarImage]);

  // A manual refresh - not on mount, where the effect above has just run
  // the same updates, which fetched every feed on this page twice.
  const lastRefreshSignal = useRef(refreshSignal);
  useEffect(() => {
    if (lastRefreshSignal.current === refreshSignal) return;
    lastRefreshSignal.current = refreshSignal;
    runAllUpdates();
    fetchPanelsOnly();
  }, [refreshSignal, runAllUpdates, fetchPanelsOnly]);


  useEffect(() => {
    if (reportedInitialTasks.current.size >= 4) {
      isInitialLoad.current = false;
    }
  }, [lastXrayUpdate, lastProtonUpdate, lastFlaresUpdate, lastSunspotRegionsUpdate]);

  useEffect(() => {
    if (!selectedSunspotRegion) return;
    fetchImage(resolveSdoImageUrl(SDO_HMI_BC_4096_URL, forceDirectSdoRef.current), setSdoHmiBc4096, false, false, SDO_HMI_BC_4096_FALLBACK);
    fetchImage(resolveSdoImageUrl(SDO_HMI_B_4096_URL, forceDirectSdoRef.current), setSdoHmiB4096, false, false, SDO_HMI_B_4096_FALLBACK);
    fetchImage(resolveSdoImageUrl(SDO_HMI_IF_4096_URL, forceDirectSdoRef.current), setSdoHmiIf4096, false, false, SDO_HMI_IF_4096_FALLBACK);
  }, [fetchImage, selectedSunspotRegion]);

  useEffect(() => {
    if (!onInitialLoad || initialLoadNotifiedRef.current) return;

    // Core data is sufficient - imagery is supplementary and can be slow/unavailable.
    // Each counts once it has loaded OR its fetch has failed: flares come from
    // NASA DONKI, which can be down for days, and waiting for success held the
    // app on its loading screen (reloading itself, over and over) for as long
    // as NASA was offline. A panel whose source failed says so itself.
    const done = (loaded: string | null, task: string) => !!loaded || settledTasks.has(task);
    const hasInitialCoreData = done(lastXrayUpdate, 'solarXray') && done(lastProtonUpdate, 'solarProton')
      && done(lastFlaresUpdate, 'solarFlares');

    if (hasInitialCoreData) {
      initialLoadNotifiedRef.current = true;
      onInitialLoad();
    }
  }, [
    onInitialLoad,
    lastXrayUpdate,
    lastProtonUpdate,
    lastFlaresUpdate,
    settledTasks,
  ]);

  const sunspotOverviewImage = sunspotImageryMode === 'intensity'
    ? sdoHmiIf1024
    : sunspotImageryMode === 'magnetogram'
      ? sdoHmiB1024
      : sdoHmiBc1024;

  const sunspotOverviewImage4k = sunspotImageryMode === 'intensity'
    ? sdoHmiIf4096
    : sunspotImageryMode === 'magnetogram'
      ? sdoHmiB4096
      : sdoHmiBc4096;

  // Where the Sun's axis is pointing right now. B0 swings between -7.25 and
  // +7.25 degrees over a year and moves a region by up to 12% of the solar
  // radius, which is why labels used to sit beside their spots rather than on
  // them. Recomputed whenever the imagery refreshes; it drifts about a tenth
  // of a degree a day, so that is far more often than it needs.
  const diskOrientation = useMemo(
    () => solarDiskOrientation(new Date()),
    [sunspotOverviewImage.url],
  );

  const selectedSunspotPreview = useMemo(() => {
    if (!selectedSunspotRegion || selectedSunspotRegion.latitude === null || selectedSunspotRegion.longitude === null) {
      return null;
    }

    const geometry = overviewGeometry ?? fallbackDiskGeometry(HMI_IMAGE_SIZE, HMI_IMAGE_SIZE);
    const pos = heliographicToPixel(
      selectedSunspotRegion.latitude,
      selectedSunspotRegion.longitude,
      geometry,
      diskOrientation.b0,
    );
    const constrained = constrainToSolarDiskBounds(pos.x, pos.y, geometry);

    return {
      xPercent: (constrained.x / geometry.width) * 100,
      yPercent: (constrained.y / geometry.height) * 100,
      xPx: constrained.x,
      yPx: constrained.y,
    };
  }, [selectedSunspotRegion, overviewGeometry, diskOrientation]);

  // The overview box's size in pixels. Label placement is done in pixels
  // because a label's size is fixed in pixels while its anchor is a fraction
  // of the disk, and the two only relate once the box has been measured.
  const overviewBoxRef = useRef<HTMLDivElement | null>(null);
  const [overviewBoxSize, setOverviewBoxSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = overviewBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setOverviewBoxSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── Active regions over the SUVI imagery ─────────────────────────────────
  // Off by default: the imagery panel is the one place people go to look at
  // the Sun itself, and labels over it should be something they ask for.
  const [showRegionsOnImagery, setShowRegionsOnImagery] = useState<boolean>(() => {
    try { return localStorage.getItem('suvi_show_regions') === '1'; } catch { return false; }
  });
  const toggleRegionsOnImagery = useCallback(() => {
    setShowRegionsOnImagery((prev) => {
      const next = !prev;
      try { localStorage.setItem('suvi_show_regions', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, []);

  // Both imagery panels get labels: the raw frame and the difference view.
  // They are different sizes, and on mobile the difference panel is the only
  // one rendered when that toggle is on, so labelling just the raw one would
  // leave phone users with none.
  const suviBoxRef = useRef<HTMLDivElement | null>(null);
  const suviDiffBoxRef = useRef<HTMLDivElement | null>(null);
  // Coronal holes on the imagery. Off by default everywhere: this panel is
  // about sunspot regions, and a disk covered in hole outlines the moment it
  // opens is noise until somebody asks for it.
  // One per panel. Sharing a single flag meant turning the holes on beside the
  // sunspot tracker also turned them on over the SUVI imagery two sections up,
  // which reads as the toggle defaulting to on. Persisted the same way the
  // region toggle is, so a deliberate choice survives a reload - but the
  // default, and the value after any failed read, is off.
  const [showChOnSuvi, setShowChOnSuvi] = useState<boolean>(() => {
    try { return localStorage.getItem('suvi_show_ch') === '1'; } catch { return false; }
  });
  const toggleChOnSuvi = useCallback(() => {
    setShowChOnSuvi((prev) => {
      const next = !prev;
      try { localStorage.setItem('suvi_show_ch', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const [showChOnSunspots, setShowChOnSunspots] = useState<boolean>(() => {
    try { return localStorage.getItem('sunspot_show_ch') === '1'; } catch { return false; }
  });
  const toggleChOnSunspots = useCallback(() => {
    setShowChOnSunspots((prev) => {
      const next = !prev;
      try { localStorage.setItem('sunspot_show_ch', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, []);
  // Read-only: the Coronal Hole Tracker on this same page drives detection,
  // and the store hands out one set of results to everything that asks.
  const chStore = useCoronalHoleDetections([], false);
  const [suviBoxSize, setSuviBoxSize] = useState({ width: 0, height: 0 });
  const [suviDiffBoxSize, setSuviDiffBoxSize] = useState({ width: 0, height: 0 });

  // Measured through a callback ref, not an effect. The image box only exists
  // once a frame has arrived, which is usually after the first render, and an
  // effect that looked for it then found nothing and never looked again - the
  // box stayed 0 by 0 and neither the region labels nor the coronal hole
  // outlines had anywhere to go.
  const useObservedBox = (
    ref: React.MutableRefObject<HTMLDivElement | null>,
    set: React.Dispatch<React.SetStateAction<{ width: number; height: number }>>,
  ) => {
    const observer = useRef<ResizeObserver | null>(null);
    return useCallback((el: HTMLDivElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      ref.current = el;
      if (!el || typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        set((prev) =>
          Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
            ? prev
            : { width, height });
      });
      ro.observe(el);
      observer.current = ro;
    }, [ref, set]);
  };
  const suviBoxRefCallback = useObservedBox(suviBoxRef, setSuviBoxSize);
  const suviDiffBoxRefCallback = useObservedBox(suviDiffBoxRef, setSuviDiffBoxSize);

  // The disk in a SUVI frame is a different size from the one in an HMI frame,
  // and different again between channels, so it is measured rather than
  // assumed - and measured once per source, since every frame from a source
  // shares a geometry and re-measuring on each scrub step would be wasteful.
  const [suviDiskGeometry, setSuviDiskGeometry] = useState<
    { geometry: SolarDiskGeometry; naturalWidth: number; naturalHeight: number } | null
  >(null);

  // Hovering a label pops a zoomed crop of that region, so the disk can be
  // read without clicking through to the detail panel.
  const [hoveredRegionId, setHoveredRegionId] = useState<string | null>(null);

  // The 4096px imagery on the first hover, not only on selection.
  //
  // The hover card magnifies the region, and magnifying the 1024px image
  // further than it already was only shows bigger pixels - the detail is not
  // in it. The 4096px frame has four times the resolution, so the close-up can
  // go more than twice as deep before it turns to blocks. The files are
  // already prefetched into the HTTP cache a couple of seconds after load, so
  // this is usually instant; it runs once per page.
  const hover4kRequestedRef = useRef(false);
  useEffect(() => {
    if (!hoveredRegionId || hover4kRequestedRef.current) return;
    hover4kRequestedRef.current = true;
    fetchImage(resolveSdoImageUrl(SDO_HMI_BC_4096_URL, forceDirectSdoRef.current), setSdoHmiBc4096, false, false, SDO_HMI_BC_4096_FALLBACK);
    fetchImage(resolveSdoImageUrl(SDO_HMI_B_4096_URL, forceDirectSdoRef.current), setSdoHmiB4096, false, false, SDO_HMI_B_4096_FALLBACK);
    fetchImage(resolveSdoImageUrl(SDO_HMI_IF_4096_URL, forceDirectSdoRef.current), setSdoHmiIf4096, false, false, SDO_HMI_IF_4096_FALLBACK);
  }, [hoveredRegionId, fetchImage]);

  const [closeupLightbox, setCloseupLightbox] = useState(false);

  const openSunspotCloseupInViewer = useCallback(() => {
    setCloseupLightbox(true);
  }, []);

  useEffect(() => {
    if (!sunspotOverviewImage.url) {
      setOverviewGeometry(null);
      return;
    }

    let cancelled = false;
    const source = new Image();
    // Only the measurement needs this; the displayed <img> is untouched, so a
    // host without CORS headers costs us the measurement, not the picture.
    source.crossOrigin = 'anonymous';

    source.onload = () => {
      if (cancelled) return;

      const width = source.naturalWidth || HMI_IMAGE_SIZE;
      const height = source.naturalHeight || HMI_IMAGE_SIZE;

      // Measure the disk rather than assume it. The Sun does not fill an HMI
      // frame and the margin differs between the continuum, magnetogram and
      // colourised products, so a single hardcoded radius is wrong for at
      // least two of the three - and a radius that is a few percent out moves
      // a region near the limb by more than its own width.
      const measured = measureDiskFromImage(source, width, height);
      if (measured) {
        setOverviewGeometry(measured);
        return;
      }

      // Reading pixels needs the image to be CORS-readable; if it is not, the
      // canvas is tainted and this is all we have. Stated as a fraction of the
      // frame so it survives whatever resolution the product is served at.
      setOverviewGeometry({
        width,
        height,
        cx: width * SDO_HMI_FALLBACK_CENTRE_FRACTION,
        cy: height * SDO_HMI_FALLBACK_CENTRE_FRACTION,
        radius: Math.min(width, height) * SDO_HMI_FALLBACK_RADIUS_FRACTION,
      });
    };

    source.onerror = () => {
      if (cancelled) return;
      // A CORS-less host rejects the anonymous request outright. Fall back to
      // the frame fractions rather than to nothing, or every label disappears.
      setOverviewGeometry(fallbackDiskGeometry(HMI_IMAGE_SIZE, HMI_IMAGE_SIZE));
    };

    source.src = sunspotOverviewImage.url;

    return () => {
      cancelled = true;
    };
  }, [sunspotOverviewImage.url]);


  /** NOAA regions in the shape the shared label builder wants. */
  const regionInputs: RegionInput[] = useMemo(
    () => activeSunspotRegions
      .filter((r) => r.latitude !== null && r.longitude !== null)
      .map((r) => ({
        id: r.region,
        latitude: r.latitude as number,
        longitude: r.longitude as number,
        observedAtMs: r.observedTime,
        magneticClass: r.magneticClass,
        spotCount: r.spotCount,
        area: r.area,
        color: getSunspotRiskBand(r).color,
      })),
    [activeSunspotRegions],
  );

  const regionById = useMemo(
    () => new Map(activeSunspotRegions.map((r) => [r.region, r])),
    [activeSunspotRegions],
  );
  const selectRegionById = useCallback((id: string) => {
    const region = regionById.get(id);
    if (region) setSelectedSunspotRegion(region);
  }, [regionById]);
  const regionTitle = useCallback((id: string) => {
    const r = regionById.get(id);
    return r ? `AR ${r.region} \u00b7 ${r.magneticClass || 'Unknown'} \u00b7 ${r.location}` : `AR ${id}`;
  }, [regionById]);

  // ── Sunspot history scrubber ──────────────────────────────────────────────
  // Past frames from SDO's browse archive, with every region placed where HMI
  // measured it at that hour. The newest frame is the live image exactly as
  // before, so opening the panel still shows now.
  const [spotWindowHours, setSpotWindowHours] = useState<number>(12);
  const [spotArchive, setSpotArchive] = useState<HmiFrame[]>([]);
  // Distinguishes "still fetching" from "SDO does not archive this view", which
  // look identical as an empty list and need different words.
  const [spotArchiveLoading, setSpotArchiveLoading] = useState(true);
  const [spotFrameIndex, setSpotFrameIndex] = useState(0);
  const [spotPlaying, setSpotPlaying] = useState(false);
  const [spotSpeed, setSpotSpeed] = useState(1);
  const [sharpHistory, setSharpHistory] = useState<SharpHistory>({ byRegion: new Map(), fromMs: Infinity });
  // Keyed by product: saved live frames and SDO archive frames can share one
  // scrubber, and are framed differently.
  const [archiveGeometries, setArchiveGeometries] =
    useState<Record<string, { width: number; height: number; cx: number; cy: number; radius: number }>>({});

  useEffect(() => {
    let cancelled = false;
    fetchSharpHistory().then((h) => { if (!cancelled) setSharpHistory(h); });
    return () => { cancelled = true; };
  }, [refreshSignal]);

  useEffect(() => {
    let cancelled = false;
    const now = Date.now();
    setSpotArchiveLoading(true);
    fetchHmiFrames(sunspotImageryMode, now - spotWindowHours * 3600000, now)
      .then((frames) => {
        if (cancelled) return;
        setSpotArchive(frames);
        setSpotArchiveLoading(false);
      });
    return () => { cancelled = true; };
  }, [sunspotImageryMode, spotWindowHours, refreshSignal]);

  // Every archive frame of one product shares SDO's framing, which is not
  // necessarily JSOC's live framing - so it is measured once per product,
  // not once per frame, which would stall playback.
  useEffect(() => { setArchiveGeometries({}); }, [sunspotImageryMode]);

  const spotFrames = useMemo(() => [
    ...spotArchive.map((f) => ({
      atMs: f.atMs, url: f.url as string | null, preview: f.preview, detail: f.detail, hd: f.hd, live: false,
      product: f.product ?? 'archive',
    })),
    { atMs: Date.now(), url: null as string | null, preview: undefined as string | undefined,
      detail: undefined as string | undefined, hd: undefined as string | undefined, live: true, product: 'live' },
  ], [spotArchive]);

  // Archive frames never change, so they are asked for with a week's cache
  // rather than five minutes: a replay, or the same window tomorrow, is then
  // served from the browser instead of downloaded again.
  const archiveImageUrl = useCallback((url: string) => archiveFrameSrc(url), []);

  // Which frame images are downloaded and decoded (utils/decodedImages).
  // Playback steps only onto a frame that is ready, so a first run through
  // the window waits a moment on a slow frame instead of flashing a blank or
  // half-drawn one. A frame that failed counts as ready, so playback moves
  // past it rather than stalling on it.
  const spotImageFailed = useRef(new Set<string>());
  const [detailTick, setDetailTick] = useState(0);
  const isSpotImageReady = useCallback((url: string) =>
    hasDecodedImage(url) || spotImageFailed.current.has(url), []);
  const warmSpotImage = useCallback((url: string): Promise<void> =>
    loadDecodedImage(url).then((img) => { if (!img) spotImageFailed.current.add(url); }), []);

  // Every frame's 512px copy, in the background, four at a time. About 60 KB
  // each, so even the week is a few megabytes - and it is what makes dragging
  // across the whole window immediate rather than a wait at every stop.
  // Downloaded, not decoded, so they do not push the frames playback needs
  // out of memory; and held back while playing, so they do not compete with
  // the frames about to be shown.
  const spotPlayingRef = useRef(false);
  useEffect(() => {
    const queue = spotArchive.map((f) => f.preview).filter((u): u is string => !!u).reverse();
    let cancelled = false;
    const next = () => {
      if (cancelled) return;
      if (spotPlayingRef.current) { window.setTimeout(next, 1000); return; }
      const url = queue.shift();
      if (!url) return;
      prefetchImage(archiveImageUrl(url)).then(next);
    };
    for (let k = 0; k < 4; k++) next();
    return () => { cancelled = true; };
  }, [spotArchive, archiveImageUrl]);

  // Land on now whenever the set of frames changes - the rule every imagery
  // panel in the app follows.
  const lastSpotKey = useRef('');
  useEffect(() => {
    const key = `${sunspotImageryMode}:${spotWindowHours}:${spotFrames.length}`;
    if (key === lastSpotKey.current) return;
    lastSpotKey.current = key;
    setSpotFrameIndex(spotFrames.length - 1);
  }, [sunspotImageryMode, spotWindowHours, spotFrames.length]);

  const spotIndex = Math.min(spotFrameIndex, spotFrames.length - 1);
  const spotFrame = spotFrames[spotIndex];
  const spotIsLive = spotFrame.live;
  const spotFrameMs = spotIsLive ? Date.now() : spotFrame.atMs;

  // True while the slider is moving and for a moment after. Dragging used to
  // fetch a full 1024px frame for every position the finger crossed, which is
  // why scrubbing felt slow when playback did not: playback reads ahead,
  // dragging cannot know where it is going. While dragging, the 512px copy is
  // shown instead - a fifth of the size, and preloaded - and the sharp frame
  // replaces it once the slider rests.
  const [spotDragging, setSpotDragging] = useState(false);
  const spotSettleRef = useRef<number | null>(null);
  const scrubSpotTo = useCallback((i: number) => {
    setSpotFrameIndex(i);
    setSpotDragging(true);
    if (spotSettleRef.current) window.clearTimeout(spotSettleRef.current);
    spotSettleRef.current = window.setTimeout(() => setSpotDragging(false), 250);
  }, []);
  useEffect(() => () => { if (spotSettleRef.current) window.clearTimeout(spotSettleRef.current); }, []);

  // Through the proxy: cached at the edge, and same-origin so the one
  // measurement below can read its pixels.
  const spotDisplayUrl = spotIsLive
    ? sunspotOverviewImage.url
    : archiveImageUrl((spotDragging && spotFrame.preview) || (spotFrame.url as string));

  // Playback shows the 1024px frame on the disk and in the close-up alike -
  // one download per frame - so readiness is that one image.
  const playbackUrlOf = useCallback((f: { live: boolean; url: string | null }) =>
    (f.live || !f.url ? null : archiveImageUrl(f.url)), [archiveImageUrl]);

  // Where the close-up looks, as fractions of the image. A 4096px frame is
  // not held whole - 64 MB decoded - but as a crop around this spot
  // (utils/regionCrop), and the region moves so little from frame to frame
  // that a crop cut around where it is now serves the frames ahead too.
  const closeupPosRef = useRef<{ x: number; y: number } | null>(null);

  /**
   * The close-up's sharp copy of a frame, full resolution wherever there is
   * one, at whatever cadence its source posts:
   *  - its 4096px copy: SDO's own for the archive's quarter-hours, the
   *    imagery worker's for the hours it saved from JSOC's live feed;
   *  - for a Helioviewer frame (recent magnetogram and intensity), the patch
   *    around the region at HMI's own resolution (utils/hvCrop);
   *  - else SDO's 2048px copy. A sharp copy that failed is passed over.
   * The close-up zooms six times; the 1024px frame blown up that far was what
   * made playback soft.
   */
  const sharpUrlOf = useCallback((
    f: { live: boolean; atMs: number; product?: string; detail?: string; hd?: string },
    pos: { x: number; y: number } | null,
  ): string | null => {
    if (f.live) return null;
    if (f.hd) {
      const u = archiveImageUrl(f.hd);
      if (!cropFailed(u)) return u;
    }
    if (pos && f.product && HV_FRAME_PRODUCTS.has(f.product)) {
      const u = hvCropUrl(sunspotImageryMode, f.atMs, pos.x, pos.y);
      if (u && !cropFailed(u)) return u;
    }
    return f.detail ? archiveImageUrl(f.detail) : null;
  }, [archiveImageUrl, sunspotImageryMode]);

  // Only with a close-up open - otherwise the sharp copies are never fetched.
  const closeupOpenRef = useRef(false);
  closeupOpenRef.current = !!selectedSunspotRegion;
  const detailUrlOf = useCallback((f: { live: boolean; atMs: number; product?: string; detail?: string; hd?: string }) =>
    (closeupOpenRef.current ? sharpUrlOf(f, closeupPosRef.current) : null), [sharpUrlOf]);
  const warmDetail = useCallback((url: string): Promise<void> => {
    if (!isHdUrl(url)) return warmSpotImage(url);
    const pos = closeupPosRef.current;
    return pos ? loadCrop(url, pos.x, pos.y).then(() => undefined) : Promise.resolve();
  }, [warmSpotImage]);
  const isDetailReady = useCallback((url: string): boolean => {
    if (!isHdUrl(url)) return isSpotImageReady(url);
    const pos = closeupPosRef.current;
    return !pos || cropFailed(url) || !!cropFor(url, pos.x, pos.y);
  }, [isSpotImageReady]);

  const advanceSpotFrame = useCallback((step = 1) => {
    setSpotFrameIndex((i) => {
      const n = stepFrame(i, step, spotFrames.length);
      const next = spotFrames[n];
      const url = next ? playbackUrlOf(next) : null;
      if (!url) return n;
      void warmSpotImage(url);
      const detail = detailUrlOf(next);
      if (detail) void warmDetail(detail);
      // Not loaded yet: hold this frame and try again on the next tick.
      return isSpotImageReady(url) && (!detail || isDetailReady(detail)) ? n : i;
    });
  }, [spotFrames, playbackUrlOf, detailUrlOf, warmSpotImage, warmDetail, isSpotImageReady, isDetailReady]);

  // Frames ahead, nearest first, three at a time so playback rarely has to
  // wait. Further ahead while playing, and further the faster it plays;
  // never the whole window, which at three days of 1024px frames is tens of
  // megabytes nobody asked for.
  useEffect(() => { spotPlayingRef.current = spotPlaying; }, [spotPlaying]);
  useEffect(() => {
    const ahead = !spotPlaying ? 2 : spotSpeed >= 5 ? 14 : spotSpeed >= 2 ? 10 : 8;
    // The frames playback will actually land on, which past 3x skip some.
    const step = spotPlaying ? playbackStep(spotSpeed).step : 1;
    const jobs: (() => Promise<void>)[] = [];
    let at = spotIndex;
    // The close-up's 2048px frames are four times the memory, so only the
    // next few of those are decoded ahead (utils/decodedImages keeps them
    // within what a phone allows).
    const detailAhead = spotPlaying ? 5 : 1;
    for (let k = 1; k <= ahead; k++) {
      at = stepFrame(at, step, spotFrames.length);
      const next = spotFrames[at];
      const url = next ? playbackUrlOf(next) : null;
      const detail = next && k <= detailAhead ? detailUrlOf(next) : null;
      if (url) jobs.push(() => warmSpotImage(url));
      if (detail) jobs.push(() => warmDetail(detail));
    }
    let cancelled = false;
    const work = () => {
      const job = cancelled ? undefined : jobs.shift();
      if (job) job().then(work);
    };
    for (let k = 0; k < 3; k++) work();
    return () => { cancelled = true; };
  }, [spotIndex, spotFrames, spotPlaying, spotSpeed, playbackUrlOf, detailUrlOf, warmSpotImage, warmDetail, selectedSunspotRegion]);

  const spotProduct = spotFrame.product;
  const archiveGeometry = archiveGeometries[spotProduct] ?? null;
  useEffect(() => {
    if (spotIsLive || archiveGeometry || !spotDisplayUrl) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      const w = img.naturalWidth || HMI_IMAGE_SIZE;
      const h = img.naturalHeight || HMI_IMAGE_SIZE;
      const g = measureDiskFromImage(img, w, h) ?? fallbackDiskGeometry(w, h);
      setArchiveGeometries((prev) => ({ ...prev, [spotProduct]: g }));
    };
    img.onerror = () => {
      if (cancelled) return;
      const g = fallbackDiskGeometry(HMI_IMAGE_SIZE, HMI_IMAGE_SIZE);
      setArchiveGeometries((prev) => ({ ...prev, [spotProduct]: g }));
    };
    img.src = spotDisplayUrl;
    return () => { cancelled = true; };
  }, [spotIsLive, archiveGeometry, spotDisplayUrl, spotProduct]);

  const spotGeometry = spotIsLive ? overviewGeometry : (archiveGeometry ?? overviewGeometry);

  // Two weeks of every change in every region, from the sunspot-history
  // worker. Where it has a region, its record is the history; where it is
  // unreachable, the snapshots above still are.
  const [sunspotHistory, setSunspotHistory] = useState<Record<string, RegionRecord> | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchSunspotHistory().then((h) => { if (!cancelled && h) setSunspotHistory(h); });
    return () => { cancelled = true; };
  }, [refreshSignal]);

  /**
   * The regions as they were at the frame's moment.
   *
   * Every region that existed then - including ones that have since rotated
   * away or faded, from the sunspot-history worker - with its class, spots
   * and area as they were then. Placed by HMI's smoothed hourly positions,
   * or NOAA's reported position carried for rotation where HMI has nothing.
   * A region appears on the frame where it formed and goes on the frame
   * after it was last seen; the selected one stays, grey, before it formed,
   * so its close-up can watch it form. See utils/regionsAtTime.
   */
  const { spotRegionInputs, spotPlacedFromHmi, selectedPreEmergence } = useMemo(() => {
    if (spotIsLive) return { spotRegionInputs: regionInputs, spotPlacedFromHmi: 0, selectedPreEmergence: false };
    // Every region that was on the Sun at the frame's moment - including ones
    // that have since rotated away or faded - as it was then. See
    // utils/regionsAtTime.
    const { inputs, placedFromHmi, selectedPreEmergence: preEmergence } = regionsAtFrame({
      records: sunspotHistory,
      current: regionInputs,
      sharp: sharpHistory.byRegion,
      coverageFromMs: sharpHistory.fromMs,
      atMs: spotFrameMs,
      selectedId: selectedSunspotRegion?.region ?? null,
      colourOf: (magneticClass, mFlareProbability, xFlareProbability) =>
        getSunspotRiskBand({ magneticClass, mFlareProbability, xFlareProbability } as ActiveSunspotRegion).color,
    });
    return { spotRegionInputs: inputs, spotPlacedFromHmi: placedFromHmi, selectedPreEmergence: preEmergence };
  }, [spotIsLive, regionInputs, sharpHistory, sunspotHistory, spotFrameMs, selectedSunspotRegion]);

  // The sunspot tracker's own overview, for whichever frame is on screen.
  const laidOutSunspotLabels = useMemo(() => {
    if (!spotGeometry) return [];
    return buildRegionLabels(spotRegionInputs, {
      geometry: spotGeometry,
      imageNatural: { width: spotGeometry.width, height: spotGeometry.height },
      box: overviewBoxSize,
      atMs: spotFrameMs,
      detailMinWidth: 380,
    });
  }, [spotRegionInputs, spotGeometry, overviewBoxSize, spotFrameMs]);

  /**
   * What the region close-up shows, following the scrubber.
   *
   * On the live frame this is exactly the close-up it always was. On a past
   * frame it is that frame, centred on the same anchor the disk draws the
   * region's label at - so the close-up and the disk cannot disagree about
   * where the region was - using the archive's 2048px copy so the zoom holds
   * up, or the small copy while the slider is moving.
   */
  const closeupView = useMemo((): { url: string | null; xPercent: number; yPercent: number; absent: boolean } | null => {
    if (!selectedSunspotRegion) return null;
    if (spotIsLive) {
      return selectedSunspotCloseupUrl && selectedSunspotPreview
        ? { url: selectedSunspotCloseupUrl, xPercent: selectedSunspotPreview.xPercent,
            yPercent: selectedSunspotPreview.yPercent, absent: false }
        : null;
    }
    const label = laidOutSunspotLabels.find((l) => l.id === selectedSunspotRegion.region);
    if (!label || !overviewBoxSize.width || !overviewBoxSize.height) {
      return { url: null, xPercent: 50, yPercent: 50, absent: true };
    }
    // While dragging, the small preview; otherwise, playing or not, the
    // sharp copy that holds up to the zoom (4096px, or SDO's 2048px).
    // Playback fetches it ahead and waits for it (advanceSpotFrame), so it is
    // ready by the time its frame is due; the 1024px frame stands in only
    // until it is, so stepping still shows the frame at once and then fades
    // it sharper.
    const xPercent = (label.label.anchorX / overviewBoxSize.width) * 100;
    const yPercent = (label.label.anchorY / overviewBoxSize.height) * 100;
    const detailUrl = sharpUrlOf(spotFrame, { x: xPercent / 100, y: yPercent / 100 });
    const detailReady = !!detailUrl && detailTick >= 0 && (isHdUrl(detailUrl)
      ? !!cropFor(detailUrl, xPercent / 100, yPercent / 100)
      : hasDecodedImage(detailUrl));
    const url = spotDragging && spotFrame.preview ? archiveImageUrl(spotFrame.preview)
      : detailReady ? detailUrl
        : spotFrame.url ? archiveImageUrl(spotFrame.url) : null;
    return {
      url,
      xPercent,
      yPercent,
      absent: false,
    };
  }, [selectedSunspotRegion, spotIsLive, selectedSunspotCloseupUrl, selectedSunspotPreview,
      laidOutSunspotLabels, overviewBoxSize, spotDragging, spotFrame, archiveImageUrl, sharpUrlOf, detailTick]);

  closeupPosRef.current = closeupView && !closeupView.absent && !spotIsLive
    ? { x: closeupView.xPercent / 100, y: closeupView.yPercent / 100 }
    : null;

  // Fetch the sharp copy for a region close-up once dragging stops on a
  // frame, and redraw when it is in.
  useEffect(() => {
    if (!selectedSunspotRegion || spotIsLive || spotDragging) return;
    const url = sharpUrlOf(spotFrame, closeupPosRef.current);
    if (!url || isDetailReady(url)) return;
    let cancelled = false;
    warmDetail(url).then(() => { if (!cancelled) setDetailTick((t) => t + 1); });
    return () => { cancelled = true; };
  }, [selectedSunspotRegion, spotIsLive, spotDragging, spotFrame, sharpUrlOf, warmDetail, isDetailReady, closeupView?.xPercent, closeupView?.yPercent]);

  // How long each new close-up frame fades in over the last. While playing,
  // the whole of a frame's time on screen, so one blend runs straight into
  // the next with no pause between - motion, not a pulse; when
  // settling or stepping, a short fade; while dragging, none - a finger wants
  // the picture to be where it is, now.
  const closeupFadeMs = spotDragging ? 0
    : spotPlaying ? playbackStep(spotSpeed).tickMs
      : 180;

  // ── Region history, for the growth read ──────────────────────────────────
  // NOAA only ever publishes the current state, so the worker keeps a snapshot
  // a day and this reads them back. Failing is fine: everything else about a
  // region still works, the growth panel just says it has no history yet.
  const [regionHistory, setRegionHistory] = useState<Record<string, {
    atMs: number; area: number | null; spotCount: number | null; magneticClass: string | null;
  }[]>>({});
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${PUSH_WORKER_BASE}/regions-history?days=14`, { cache: 'no-store' });
        const data = await res.json();
        if (!cancelled && data?.history) setRegionHistory(data.history);
      } catch { /* the panel says "not enough history yet" */ }
    })();
    return () => { cancelled = true; };
  }, [refreshSignal]);


  /** Flares from each region that DONKI links to a CME. */
  const cmesByRegion = useMemo(() => {
    const map = new Map<string, SolarFlare[]>();
    solarFlares.forEach((flare) => {
      if (!flare.activeRegionNum) return;
      const launched = (flare.linkedEvents ?? []).some(
        (e) => typeof e?.activityID === 'string' && e.activityID.includes('-CME'));
      if (!launched) return;
      const key = String(flare.activeRegionNum).slice(-4);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(flare);
    });
    return map;
  }, [solarFlares]);

  /**
   * Everything derived about the region on screen: where it is in its trip
   * across the disk, how much chance it has left to fire something at us,
   * whether it is still growing, and what it has already launched.
   */
  const selectedRegionInsight = useMemo(() => {
    const region = selectedSunspotRegion;
    if (!region || region.longitude === null) return null;

    const now = Date.now();
    const observedAt = region.observedTime ?? now;
    const timing = regionTiming(region.longitude, observedAt, now);
    const risk = earthDirectedRisk(
      timing, region.mFlareProbability, region.xFlareProbability, region.magneticClass);
    const record = sunspotHistory?.[region.region] ?? null;
    const fromWorker = record ? growthPoints(record) : [];
    const history = fromWorker.length >= 2 ? fromWorker : (regionHistory[region.region] ?? []);
    const growth = growthSummary(history);

    // What it actually launched, and how much of that happened while it was
    // pointed at us - which is the only part that could ever have reached here.
    const cmes = cmesByRegion.get(region.region) ?? [];
    const cmesInZone = cmes.filter((f) => {
      const t = Date.parse(f.peakTime ?? f.startTime ?? '');
      if (!Number.isFinite(t)) return false;
      const lonThen = longitudeAt(region.longitude as number, observedAt, t);
      return Math.abs(lonThen) <= 45;
    });

    return { timing, risk, growth, cmes, cmesInZone, history, record };
  }, [selectedSunspotRegion, regionHistory, sunspotHistory, cmesByRegion]);

  /**
   * The path the selected region traces across the disk.
   *
   * Four days either side of now. The past is drawn solid and the future
   * dashed, because one is a record and the other is a prediction, and a
   * single line would quietly present them as the same thing.
   */
  const selectedRegionTrack = useMemo(() => {
    const region = selectedSunspotRegion;
    if (!region || region.latitude === null || region.longitude === null) return null;
    if (!overviewGeometry || !overviewBoxSize.width) return null;

    const now = Date.now();
    const observed = region.observedTime ?? now;
    const { b0 } = solarDiskOrientation(new Date(now));
    const scale = overviewBoxSize.width / overviewGeometry.width;

    const project = (points: { atMs: number; latitude: number; longitude: number }[]) =>
      points
        .map((pt) => {
          const pos = heliographicToPixel(pt.latitude, pt.longitude, overviewGeometry, b0);
          return pos.onDisk ? { x: pos.x * scale, y: pos.y * scale, atMs: pt.atMs } : null;
        })
        .filter((pt): pt is { x: number; y: number; atMs: number } => pt !== null);

    const DAY = 86400000;
    return {
      past: project(rotationTrack(region.latitude, region.longitude, observed, now - 4 * DAY, now, 4)),
      future: project(rotationTrack(region.latitude, region.longitude, observed, now, now + 4 * DAY, 4)),
    };
  }, [selectedSunspotRegion, overviewGeometry, overviewBoxSize]);

  const displayedSunspotRegions = useMemo(() => {
    return activeSunspotRegions
      .filter((region): region is ActiveSunspotRegion => Boolean(region))
      .sort((a, b) => (b?.area ?? -1) - (a?.area ?? -1));
  }, [activeSunspotRegions]);

  // Build a lookup map: last-4-digits of activeRegionNum → flares[]
  // NASA DONKI uses 5-digit cycle numbers (e.g. 14403) while NOAA regions use 4-digit (e.g. 4403).
  // Normalising by taking the last 4 digits aligns both sources.
  const flaresByRegion = useMemo(() => {
    const map = new Map<string, SolarFlare[]>();
    solarFlares.forEach((flare) => {
      if (!flare.activeRegionNum) return;
      const key = String(flare.activeRegionNum).slice(-4);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(flare);
    });
    return map;
  }, [solarFlares]);

  const cycleSunspotImageryMode = useCallback((direction: 1 | -1) => {
    const modes: SunspotImageryMode[] = ['colorized', 'magnetogram', 'intensity'];
    const currentIndex = modes.indexOf(sunspotImageryMode);
    const nextIndex = (currentIndex + direction + modes.length) % modes.length;
    setSunspotImageryMode(modes[nextIndex]);
  }, [sunspotImageryMode]);

  const goToNextSunspot = useCallback(() => {
    if (displayedSunspotRegions.length === 0) return;
    if (!selectedSunspotRegion) {
      setSelectedSunspotRegion(displayedSunspotRegions[0]);
      return;
    }

    const currentIndex = displayedSunspotRegions.findIndex((region) => region.region === selectedSunspotRegion.region);
    const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % displayedSunspotRegions.length : 0;
    setSelectedSunspotRegion(displayedSunspotRegions[nextIndex]);
  }, [displayedSunspotRegions, selectedSunspotRegion]);


  useEffect(() => {
    if (!selectedSunspotRegion) {
      setSelectedSunspotCloseupUrl(null);
      return;
    }

    if (!sunspotOverviewImage4k.url) {
      setSelectedSunspotCloseupUrl(null);
      return;
    }

    setSelectedSunspotCloseupUrl(sunspotOverviewImage4k.url);
  }, [selectedSunspotRegion, sunspotOverviewImage4k.url]);


  useEffect(() => {
    if (selectedSunspotCloseupUrl) {
      setIsCloseupImageLoading(true);
      return;
    }
    setIsCloseupImageLoading(false);
  }, [selectedSunspotCloseupUrl]);

  // Chart options/data
  const xrayChartOptions = useMemo((): ChartOptions<'line'> => {
    const now = Date.now();
    const startTime = now - xrayTimeRange;
    const midnightAnnotations: any = {};
    const nzOffset = 12 * 3600000;
    const startDayNZ = new Date(startTime - nzOffset).setUTCHours(0,0,0,0) + nzOffset;
    for (let d = startDayNZ; d < now + 24 * 3600000; d += 24 * 3600000) {
      const midnight = new Date(d).setUTCHours(12,0,0,0);
      if (midnight > startTime && midnight < now) {
        midnightAnnotations[`midnight-${midnight}`] = {
          type: 'line', xMin: midnight, xMax: midnight,
          borderColor: 'rgba(156, 163, 175, 0.5)', borderWidth: 1, borderDash: [5, 5],
          label: { content: 'Midnight', display: true, position: 'start', color: 'rgba(156, 163, 175, 0.7)', font: { size: 10 } }
        };
      }
    }
    return {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: true, labels: { color: '#a1a1aa', boxWidth: 14, boxHeight: 2, font: { size: 11 } } },
        tooltip: { callbacks: {
          label: (c: any) => `${c.dataset.label}: ${c.parsed.y.toExponential(2)} (${c.parsed.y >= 1e-4 ? 'X' : c.parsed.y >= 1e-5 ? 'M' : c.parsed.y >= 1e-6 ? 'C' : c.parsed.y >= 1e-7 ? 'B' : 'A'}-class)`
        }},
        annotation: { annotations: midnightAnnotations }
      },
      scales: {
        x: { type: 'time', adapters: { date: { locale: enNZ } }, time: { unit: xrayTimeRange > 3 * 24 * 3600000 ? 'day' : 'hour', tooltipFormat: 'dd MMM HH:mm', displayFormats: { hour: 'HH:mm', day: 'dd MMM' } }, min: startTime, max: now, ticks: { color: '#71717a' }, grid: { color: '#3f3f46' } },
        y: { type: 'logarithmic', min: 1e-9, max: 1e-3, ticks: { color: '#71717a', callback: (v: any) => { if(v===1e-4) return 'X'; if(v===1e-5) return 'M'; if(v===1e-6) return 'C'; if(v===1e-7) return 'B'; if(v===1e-8) return 'A'; return null; } }, grid: { color: '#3f3f46' } }
      }
    };
  }, [xrayTimeRange]);

  const xrayChartData = useMemo(() => {
    if (allXrayData.length === 0) return { datasets: [] };
    const primaryLabel = xrayPrimarySatellite ? `GOES-${xrayPrimarySatellite} Long (Primary)` : 'Primary Long Flux (0.1-0.8 nm)';
    const secondaryLabel = xraySecondarySatellite ? `GOES-${xraySecondarySatellite} Long (Backup)` : 'Backup Long Flux (0.1-0.8 nm)';
    return {
      datasets: [
        {
          label: primaryLabel,
          data: allXrayData.map(d => ({x: d.time, y: d.short})),
          pointRadius: 0, tension: 0.1, spanGaps: true, fill: 'origin', borderWidth: 2,
          segment: { borderColor: (ctx: any) => getColorForFlux(ctx.p1.parsed.y, 1), backgroundColor: (ctx: any) => getColorForFlux(ctx.p1.parsed.y, 0.2) }
        },
        {
          label: secondaryLabel,
          data: allXrayData.map(d => ({x: d.time, y: d.secondaryShort})),
          pointRadius: 0, tension: 0.1, spanGaps: true, fill: false, borderWidth: 1.5,
          borderColor: 'rgba(244, 114, 182, 0.85)', borderDash: [4, 3],
        },
      ],
    };
  }, [allXrayData, xrayPrimarySatellite, xraySecondarySatellite]);

  const protonChartOptions = useMemo((): ChartOptions<'line'> => {
    const now = Date.now();
    const startTime = now - protonTimeRange;
    const midnightAnnotations: any = {};
    const nzOffset = 12 * 3600000;
    const startDayNZ = new Date(startTime - nzOffset).setUTCHours(0,0,0,0) + nzOffset;
    for (let d = startDayNZ; d < now + 24 * 3600000; d += 24 * 3600000) {
      const midnight = new Date(d).setUTCHours(12,0,0,0);
      if (midnight > startTime && midnight < now) {
        midnightAnnotations[`midnight-${midnight}`] = {
          type: 'line', xMin: midnight, xMax: midnight,
          borderColor: 'rgba(156, 163, 175, 0.5)', borderWidth: 1, borderDash: [5, 5],
          label: { content: 'Midnight', display: true, position: 'start', color: 'rgba(156, 163, 175, 0.7)', font: { size: 10 } }
        };
      }
    }
    return {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: {
          label: (c: any) => {
            const flux = c.parsed.y;
            let sClass = 'S0';
            if (flux >= 100000) sClass = 'S5'; else if (flux >= 10000) sClass = 'S4'; else if (flux >= 1000) sClass = 'S3'; else if (flux >= 100) sClass = 'S2'; else if (flux >= 10) sClass = 'S1';
            return `Flux: ${flux.toFixed(2)} pfu (${sClass}-class)`;
          }
        }},
        annotation: { annotations: midnightAnnotations }
      },
      scales: {
        x: { type: 'time', adapters: { date: { locale: enNZ } }, time: { unit: protonTimeRange > 3 * 24 * 3600000 ? 'day' : 'hour', tooltipFormat: 'dd MMM HH:mm', displayFormats: { hour: 'HH:mm', day: 'dd MMM' } }, min: startTime, max: now, ticks: { color: '#71717a' }, grid: { color: '#3f3f46' } },
        y: { type: 'logarithmic', min: 1e-4, max: 1000000, ticks: { color: '#71717a', callback: (value: any) => { if (value === 100000) return 'S5'; if (value === 10000) return 'S4'; if (value === 1000) return 'S3'; if (value === 100) return 'S2'; if (value === 10) return 'S1'; if (value === 1) return 'S0'; if (value === 0.1 || value === 0.01 || value === 0.001 || value === 0.0001) return value.toString(); return null; } }, grid: { color: '#3f3f46' } }
      }
    };
  }, [protonTimeRange]);

  const protonChartData = useMemo(() => {
    if (allProtonData.length === 0) return { datasets: [] };
    return {
      datasets: [{
        label: 'Proton Flux (>=10 MeV)',
        data: allProtonData.map(d => ({x: d.time, y: d.flux})),
        pointRadius: 0, tension: 0.1, spanGaps: true, fill: 'origin', borderWidth: 2,
        segment: { borderColor: (ctx: any) => getColorForProtonFlux(ctx.p1.parsed.y, 1), backgroundColor: (ctx: any) => getColorForProtonFlux(ctx.p1.parsed.y, 0.2) }
      }],
    };
  }, [allProtonData]);

  // --- Build the 24h summary strictly from the last 24 hours ---
  useEffect(() => {
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;

    const xray24 = allXrayData.filter(d => d.time >= dayAgo && d.time <= now);
    const proton24 = allProtonData.filter(d => d.time >= dayAgo && d.time <= now);

    const flares24 = (solarFlares as (SolarFlare & { hasCME?: boolean })[]).filter(flare => {
      const t = flare.peakTime ?? flare.startTime ?? flare.endTime;
      if (!t) return false;
      const ts = new Date(t).getTime();
      return Number.isFinite(ts) && ts >= dayAgo && ts <= now;
    });

    if (xray24.length === 0 && proton24.length === 0 && flares24.length === 0) {
      setActivitySummary(null);
      return;
    }

    const highestXray = xray24.reduce(
      (max, current) => (current.short > max.short ? current : max),
      { short: 0, time: 0 }
    );

    const highestProton = proton24.reduce(
      (max, current) => (current.flux > max.flux ? current : max),
      { flux: 0, time: 0 }
    );

    const flareCounts = { x: 0, m: 0, potentialCMEs: 0 };
    flares24.forEach(flare => {
      const type = flare.classType?.[0]?.toUpperCase();
      if (type === 'X') flareCounts.x++;
      else if (type === 'M') flareCounts.m++;
      if (isPotentialEarthDirected(flare as any)) flareCounts.potentialCMEs++;
    });

    setActivitySummary({
      highestXray: {
        flux: highestXray.short,
        class: getXrayClass(highestXray.short),
        timestamp: highestXray.time,
      },
      highestProton: {
        flux: highestProton.flux,
        class: getProtonClass(highestProton.flux),
        timestamp: highestProton.time,
      },
      flareCounts,
    });
  }, [allXrayData, allProtonData, solarFlares]);



  const solarStatus = useMemo(() => {
    const xrayFlux = currentXraySummary.flux ?? 0;
    const xrayScore = xrayFlux >= 1e-4 ? 4 : xrayFlux >= 1e-5 ? 3 : xrayFlux >= 1e-6 ? 2 : xrayFlux >= 1e-7 ? 1 : 0;

    const overallCFlareProbability = noaaOverallFlareProbabilities?.c ?? 0;
    const overallMFlareProbability = noaaOverallFlareProbabilities?.m ?? 0;
    const overallXFlareProbability = noaaOverallFlareProbabilities?.x ?? 0;
    const effectiveFlareProbability = Math.max(overallMFlareProbability, overallXFlareProbability);
    const flareScore = effectiveFlareProbability >= 70 ? 4 : effectiveFlareProbability >= 45 ? 3 : effectiveFlareProbability >= 25 ? 2 : effectiveFlareProbability >= 10 ? 1 : 0;

    const sunspotCount = displayedSunspotRegions.length;
    const sunspotScore = sunspotCount >= 10 ? 4 : sunspotCount >= 7 ? 3 : sunspotCount >= 4 ? 2 : sunspotCount >= 1 ? 1 : 0;

    const combined = xrayScore * 0.45 + flareScore * 0.35 + sunspotScore * 0.2;

    let label: 'Quiet' | 'Moderate' | 'High' | 'Very High' = 'Quiet';
    if (combined >= 3.2) label = 'Very High';
    else if (combined >= 2.3) label = 'High';
    else if (combined >= 1.3) label = 'Moderate';

    return {
      label,
      overallCFlareProbability,
      overallMFlareProbability,
      overallXFlareProbability,
      sunspotCount,
    };
  }, [currentXraySummary.flux, displayedSunspotRegions, noaaOverallFlareProbabilities]);

  const coronagraphSourceState = coronagraphState?.sources?.[coronagraphSource] ?? null;
  const coronagraphFrames = useMemo(() => {
    const all = coronagraphSourceState?.frames ?? [];
    if (coronagraphFrameWindowHours >= 24) return all;
    const cutoff = Date.now() - coronagraphFrameWindowHours * 3600 * 1000;
    return all.filter((f) => f.ts && new Date(f.ts).getTime() >= cutoff);
  }, [coronagraphSourceState?.frames, coronagraphFrameWindowHours]);
  const latestCoronagraphFrame = useMemo(() => {
    if (coronagraphFrames.length === 0) return null;
    return coronagraphFrames.reduce((latest, frame) => {
      const latestTs = latest?.ts ? new Date(latest.ts).getTime() : -Infinity;
      const frameTs = frame?.ts ? new Date(frame.ts).getTime() : -Infinity;
      return frameTs > latestTs ? frame : latest;
    }, coronagraphFrames[0] ?? null);
  }, [coronagraphFrames]);
  const clampedCoronagraphIndex = Math.min(coronagraphIndex, Math.max(0, coronagraphFrames.length - 1));
  const activeCoronagraphFrame = coronagraphFrames[clampedCoronagraphIndex] ?? null;
  const previousCoronagraphFrame = coronagraphFrames[Math.max(0, clampedCoronagraphIndex - 1)] ?? null;

  const resolveCoronagraphUrl = useCallback((url: string | null | undefined): string | null => {
    if (!url) return null;
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    return `${CORONAGRAPHY_WORKER_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
  }, []);

  const activeCoronagraphUrl = resolveCoronagraphUrl(activeCoronagraphFrame?.url);
  const previousCoronagraphUrl = resolveCoronagraphUrl(previousCoronagraphFrame?.url);

  const suviSourceKeyByMode: Record<'SUVI_131' | 'SUVI_195' | 'SUVI_284' | 'SUVI_304', SuviWorkerSourceKey> = {
    SUVI_131: 'suvi_131_secondary',
    SUVI_195: 'suvi_195_primary',
    SUVI_284: 'suvi_284_primary',
    SUVI_304: 'suvi_304_secondary',
  };
  const activeSuviSourceKey: SuviWorkerSourceKey = activeSunImage === 'SUVI_195'
    ? suviSourceKeyByMode.SUVI_195
    : activeSunImage === 'SUVI_284'
      ? suviSourceKeyByMode.SUVI_284
      : activeSunImage === 'SUVI_304'
        ? suviSourceKeyByMode.SUVI_304
        : suviSourceKeyByMode.SUVI_131;
  const activeSuviDiffConfig = SUVI_DIFF_CONFIG_BY_SOURCE[activeSuviSourceKey] ?? SUVI_DIFF_CONFIG_BY_SOURCE.suvi_131_secondary;
  const activeSuviSourceState = suviWorkerState?.sources?.[activeSuviSourceKey] ?? null;
  const suviFrames = useMemo(() => {
    const all = activeSuviSourceState?.frames ?? [];
    // Every window filters the same way. 24h used to be special-cased to
    // "return everything", which silently showed more than a day if the worker
    // held more, and looked identical to 12h if it held less.
    const cutoff = Date.now() - suviFrameWindowHours * 3600 * 1000;
    const within = all.filter((f) => f.ts && new Date(f.ts).getTime() >= cutoff);
    // If the worker's clock or ours is off enough to filter everything out,
    // showing the frames beats showing an empty panel.
    return within.length >= 2 ? within : all;
  }, [activeSuviSourceState?.frames, suviFrameWindowHours]);
  const clampedSuviFrameIndex = Math.min(suviFrameIndex, Math.max(0, suviFrames.length - 1));
  const activeSuviFrame = suviFrames[clampedSuviFrameIndex] ?? null;
  const previousSuviFrame = suviFrames[Math.max(0, clampedSuviFrameIndex - (activeSuviDiffConfig?.diffStep ?? 1))] ?? null;
  const resolveSuviWorkerUrl = useCallback((url: string | null | undefined): string | null => {
    if (!url) return null;
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    return `${SUVI_DIFF_WORKER_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
  }, []);
  const activeSuviFrameUrl = resolveSuviWorkerUrl(activeSuviFrame?.url);

  /**
   * The SUVI disk, measured from the imagery.
   *
   * This used to probe one frame - the oldest in the window - once per source,
   * and give up for good if it did not measure. SUVI frames are not all
   * usable: the 284 channel in particular often arrives nearly blank, and a
   * 24 hour window puts a day-old frame at that position. So a single bad
   * frame silently switched the labels off for a whole channel, which is
   * exactly what happened to 304, 195, 284 and to 131 at 24h.
   *
   * Now it tries several frames spread across the window, and remembers the
   * result as a fraction of the frame rather than as pixels. Every SUVI
   * composite shares a plate scale whatever the channel, so a measurement
   * taken on 131 is a valid measurement for 284 - which means a channel whose
   * own frames are all unusable still gets labels.
   */
  const suviDiskFractionRef = useRef<{ cx: number; cy: number; r: number } | null>((() => {
    // Persisted, so the first successful measurement on any channel keeps
    // every channel working on later visits too.
    try {
      const raw = localStorage.getItem('suvi_disk_fraction');
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && [parsed.cx, parsed.cy, parsed.r].every((n) => typeof n === 'number' && isFinite(n))
        ? parsed : null;
    } catch { return null; }
  })());

  // Two overlays need the disk: the active region labels and the coronal hole
  // polygons. Measuring it only for the regions quietly made one toggle depend
  // on the other - holes could not be shown unless regions were on too, because
  // without geometry the overlay has no idea how big the Sun is. Whoever needs
  // it asks for it.
  const suviNeedsDisk = showRegionsOnImagery || showChOnSuvi;

  useEffect(() => {
    if (!suviNeedsDisk || suviFrames.length === 0) { setSuviDiskGeometry(null); return; }

    // The frame on screen first, then others spread across the window, then
    // frames from the other channels. Every SUVI composite shares a plate
    // scale, so any of them answers the question - which is what makes "if one
    // view works they all should" true rather than lucky.
    const spread = (frames: { url?: string | null }[], count: number) => {
      if (frames.length === 0) return [];
      const picks = count === 1 ? [frames.length - 1] : Array.from(
        { length: count }, (_, i) => Math.round((i / (count - 1)) * (frames.length - 1)));
      return picks.map((i) => frames[i]);
    };

    const ownFrames = [
      suviFrames[Math.max(0, Math.min(clampedSuviFrameIndex, suviFrames.length - 1))],
      ...spread(suviFrames, 5),
    ];
    const otherFrames = Object.entries(suviWorkerState?.sources ?? {})
      .filter(([key]) => key !== activeSuviSourceKey)
      .flatMap(([, src]) => spread((src as { frames?: { url?: string | null }[] })?.frames ?? [], 2));

    const urls = [...new Set(
      [...ownFrames, ...otherFrames]
        .map((f) => resolveSuviWorkerUrl(f?.url))
        .filter((u): u is string => !!u),
    )];
    if (urls.length === 0) { setSuviDiskGeometry(null); return; }

    let cancelled = false;

    const loadAndMeasure = (url: string) => new Promise<
      { geometry: SolarDiskGeometry; naturalWidth: number; naturalHeight: number } | null
    >((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const naturalWidth = img.naturalWidth;
        const naturalHeight = img.naturalHeight;
        const geometry = measureDiskFromImage(img, naturalWidth, naturalHeight);
        resolve(geometry ? { geometry, naturalWidth, naturalHeight } : null);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });

    (async () => {
      for (const url of urls) {
        const measured = await loadAndMeasure(url);
        if (cancelled) return;
        if (measured) {
          const fraction = diskAsFraction(measured.geometry, {
            width: measured.naturalWidth, height: measured.naturalHeight,
          });
          suviDiskFractionRef.current = fraction;
          try { localStorage.setItem('suvi_disk_fraction', JSON.stringify(fraction)); } catch { /* ignore */ }
          setSuviDiskGeometry(measured);
          return;
        }
      }

      if (cancelled) return;

      // Nothing in this channel measured. Fall back to the proportions of the
      // last SUVI disk that did - they are the same instrument and the same
      // product, so the Sun sits in the same place in the frame.
      const known = suviDiskFractionRef.current;
      const sizeUrl = urls[0];
      if (!known || !sizeUrl) { setSuviDiskGeometry(null); return; }

      const sizer = new Image();
      sizer.onload = () => {
        if (cancelled) return;
        const naturalWidth = sizer.naturalWidth || 1280;
        const naturalHeight = sizer.naturalHeight || 1280;
        setSuviDiskGeometry({
          naturalWidth,
          naturalHeight,
          geometry: diskFromFraction(known, { width: naturalWidth, height: naturalHeight }),
        });
      };
      sizer.onerror = () => { if (!cancelled) setSuviDiskGeometry(null); };
      sizer.src = sizeUrl;
    })();

    return () => { cancelled = true; };
    // clampedSuviFrameIndex is deliberately absent: re-measuring on every frame
    // of playback would be wasteful, and the window's frames all share a disk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suviNeedsDisk, activeSuviSourceKey, suviFrameWindowHours, suviFrames.length > 0, suviWorkerState?.sources]);

  /**
   * Active regions placed on the SUVI frame currently being shown.
   *
   * Takes the panel size rather than closing over one, because the raw and
   * difference panels are different sizes and each needs its own layout - the
   * same regions, but labels dodge each other differently in a narrower box,
   * and on mobile the difference panel is the only one on screen.
   */
  /**
   * What clicking a SUVI frame opens.
   *
   * The fullscreen view gets the regions too, laid out against its own size -
   * it is several times bigger than the panel, so reusing the panel's
   * positions would put the labels in the wrong place and the leaders at the
   * wrong length. Falls back to a plain image when the disk has not been
   * measured or the overlay is switched off.
   */
  const openSuviInViewer = useCallback((): Parameters<typeof setViewerMedia>[0] => {
    if (!activeSuviFrameUrl) return null;
    const frameMs = activeSuviFrame?.ts ? new Date(activeSuviFrame.ts).getTime() : Date.now();
    if (!showRegionsOnImagery || !suviDiskGeometry || !Number.isFinite(frameMs)) {
      return { url: activeSuviFrameUrl, type: 'image' };
    }
    return {
      url: activeSuviFrameUrl,
      type: 'image_with_labels',
      regions: regionInputs,
      geometry: suviDiskGeometry.geometry,
      imageNatural: { width: suviDiskGeometry.naturalWidth, height: suviDiskGeometry.naturalHeight },
      atMs: frameMs,
    };
  }, [activeSuviFrameUrl, activeSuviFrame?.ts, showRegionsOnImagery, suviDiskGeometry, regionInputs]);

  const buildSuviRegionLabels = useCallback((box: { width: number; height: number }) => {
    if (!showRegionsOnImagery || !suviDiskGeometry) return [];
    const frameMs = activeSuviFrame?.ts ? new Date(activeSuviFrame.ts).getTime() : Date.now();
    if (!Number.isFinite(frameMs)) return [];
    return buildRegionLabels(regionInputs, {
      geometry: suviDiskGeometry.geometry,
      imageNatural: { width: suviDiskGeometry.naturalWidth, height: suviDiskGeometry.naturalHeight },
      box,
      atMs: frameMs,
    });
  }, [showRegionsOnImagery, suviDiskGeometry, activeSuviFrame?.ts, regionInputs]);

  // ── Coronal holes over the imagery ────────────────────────────────────────
  // The holes are heliographic, so they can be drawn over any picture of the
  // Sun - but only against that picture's own disk. SUVI frames use the disk
  // the detector measured in them; the sunspot tracker's HMI frames are framed
  // differently and use their own.
  const suviFrameMs = useMemo(() => {
    const ms = activeSuviFrame?.ts ? new Date(activeSuviFrame.ts).getTime() : NaN;
    return Number.isFinite(ms) ? ms : Date.now();
  }, [activeSuviFrame?.ts]);

  // The same tracks and the same numbers the Coronal Hole Tracker shows, so a
  // hole is CH97 wherever it appears. Drawing from tracks rather than from one
  // frame's detections also stops holes blinking out in the frames where the
  // detector happened to miss them.
  const chTracks = useMemo(
    () => chStore.tracks ?? buildChTracks(framesForTracking(chStore)),
    [chStore.tracks, chStore.history, chStore.detections],
  );
  const chNumbers = useMemo(() => numberTracks(chTracks), [chTracks]);
  const chNumberOf = useCallback((trackKey: string) => chNumbers.get(trackKey), [chNumbers]);

  const suviChHoles = useMemo(
    () => (showChOnSuvi ? drawableHoles(chStore, chTracks, suviFrameMs) : []),
    [showChOnSuvi, chStore, chTracks, suviFrameMs],
  );

  const suviNatural = useMemo(() => (
    suviDiskGeometry
      ? { width: suviDiskGeometry.naturalWidth, height: suviDiskGeometry.naturalHeight }
      : null
  ), [suviDiskGeometry]);

  // As the region labels do: the holes at the moment of the frame on screen,
  // turned with the Sun to it, on that frame's disk. Drawn at "now" they sat
  // still while the scrubber turned the Sun underneath them.
  const sunspotChHoles = useMemo(
    () => (showChOnSunspots ? drawableHoles(chStore, chTracks, spotFrameMs) : []),
    [showChOnSunspots, chStore, chTracks, spotFrameMs],
  );
  const spotChNatural = useMemo(() => (
    spotGeometry ? { width: spotGeometry.width, height: spotGeometry.height } : null
  ), [spotGeometry]);
  const spotChDiskFraction = useMemo(() => (
    spotGeometry ? diskAsFraction(spotGeometry, { width: spotGeometry.width, height: spotGeometry.height }) : null
  ), [spotGeometry]);

  const suviRegionLabels = useMemo(
    () => buildSuviRegionLabels(suviBoxSize),
    [buildSuviRegionLabels, suviBoxSize],
  );
  const suviDiffRegionLabels = useMemo(
    () => buildSuviRegionLabels(suviDiffBoxSize),
    [buildSuviRegionLabels, suviDiffBoxSize],
  );

  const previousSuviFrameUrl = resolveSuviWorkerUrl(previousSuviFrame?.url);
  const latestCoronagraphAgeMs = useMemo(() => {
    if (!latestCoronagraphFrame?.ts) return null;
    const ts = new Date(latestCoronagraphFrame.ts).getTime();
    if (Number.isNaN(ts)) return null;
    return Math.max(0, Date.now() - ts);
  }, [latestCoronagraphFrame?.ts]);
  const coronagraphStalenessNotice = useMemo(() => {
    if (latestCoronagraphAgeMs == null || latestCoronagraphAgeMs < 60 * 60 * 1000) return null;
    const totalMinutes = Math.floor(latestCoronagraphAgeMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const ageLabel = hours > 0
      ? `${hours}h${minutes > 0 ? ` ${minutes}m` : ''}`
      : `${minutes}m`;
    return `Latest available frame is ${ageLabel} old. Coronagraph feeds commonly have outages or delays for a few hours, and occasionally up to about a day.`;
  }, [latestCoronagraphAgeMs]);

  const stereoAlignmentLabel = useMemo(() => {
    if (stereoEarthSeparationDeg == null) return 'STEREO-A alignment unknown right now.';
    if (stereoEarthSeparationDeg <= 25) return `STEREO-A is near Earth line (${stereoEarthSeparationDeg.toFixed(1)}°) - halo interpretation is more reliable.`;
    if (stereoEarthSeparationDeg <= 60) return `STEREO-A is moderately off-axis (${stereoEarthSeparationDeg.toFixed(1)}°) - halo shape can be skewed.`;
    return `STEREO-A is strongly off-axis (${stereoEarthSeparationDeg.toFixed(1)}°) - poor for Earth-directed halo signatures.`;
  }, [stereoEarthSeparationDeg]);

  useEffect(() => {
    if (coronagraphFrames.length === 0) {
      setCoronagraphIndex(0);
      setCoronagraphPlaying(false);
      return;
    }
    setCoronagraphIndex(coronagraphFrames.length - 1);
    setCoronagraphPlaying(false);
  }, [coronagraphSource, coronagraphFrames.length]);

  // Remember which moment is on screen, so a poll that reshapes the frame list
  // can put the scrubber back on the same frame rather than on the same index.
  const activeSuviFrameTsRef = useRef<string | null>(null);
  useEffect(() => { activeSuviFrameTsRef.current = activeSuviFrame?.ts ?? null; }, [activeSuviFrame?.ts]);

  // One effect owns the scrubber's position. There used to be two, and both
  // stopped playback whenever the frame count changed - which a thirty second
  // poll does routinely. A three hour window plays through before the next
  // poll lands so nobody noticed; twenty-four hours takes over a minute and
  // was being killed two or three times on the way through.
  const suviTimelineKeyRef = useRef<string>('');
  const suviHadFramesRef = useRef(false);
  useEffect(() => {
    const key = `${activeSuviSourceKey}|${suviFrameWindowHours}`;
    // Going from no frames to some frames is a first load, not a poll. The key
    // is recorded on the first render, while the list is still empty, so the
    // frames landing afterwards does not look like a switch - and the ref
    // holding "what was on screen" is updated earlier in the same commit, so
    // by the time this runs it already points at whatever sits at index zero.
    // That made the position effect faithfully hold the oldest frame.
    const arrived = !suviHadFramesRef.current && suviFrames.length > 0;
    const switched = suviTimelineKeyRef.current !== key || arrived;
    suviTimelineKeyRef.current = key;
    suviHadFramesRef.current = suviFrames.length > 0;

    const { index, stopPlayback } = nextFramePosition({
      frames: suviFrames,
      previousTs: activeSuviFrameTsRef.current,
      previousIndex: suviFrameIndexRef.current,
      switched,
    });
    setSuviFrameIndex(index);
    if (stopPlayback) setSuviPlaying(false);
    // suviFrameIndex is read through a ref on purpose: including it here would
    // re-run this on every frame of playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSuviSourceKey, suviFrameWindowHours, suviFrames]);

  useEffect(() => {
    setCoronagraphIndex(Math.max(0, coronagraphFrames.length - 1));
    setCoronagraphPlaying(false);
  }, [coronagraphFrameWindowHours, coronagraphFrames.length]);

  // Keep loading refs in sync so interval closures see current values
  useEffect(() => { suviFrameIndexRef.current = suviFrameIndex; }, [suviFrameIndex]);
  useEffect(() => { suviFrameLoadingRef.current = suviFrameLoading; }, [suviFrameLoading]);
  useEffect(() => { coronagraphFrameLoadingRef.current = coronagraphFrameLoading; }, [coronagraphFrameLoading]);

  useEffect(() => {
    if (!suviPlaying || suviFrames.length < 2) return;
    const { tickMs: frameIntervalMs, step } = playbackStep(suviPlaybackSpeed, 200);
    const timer = window.setInterval(() => {
      // Don't advance until the current frame has finished loading - keeps
      // the scrubber and the displayed frame in sync at all playback speeds.
      if (suviFrameLoadingRef.current) return;
      setSuviFrameIndex((prev) => stepFrame(prev, step, suviFrames.length));
    }, frameIntervalMs);
    return () => window.clearInterval(timer);
  }, [suviPlaying, suviFrames.length, suviPlaybackSpeed]);

  const canStepSuviFrames = suviFrames.length > 1;
  const goToPreviousSuviFrame = useCallback(() => {
    if (!canStepSuviFrames) return;
    setSuviPlaying(false);
    setSuviFrameIndex((prev) => (prev - 1 + suviFrames.length) % suviFrames.length);
  }, [canStepSuviFrames, suviFrames.length]);

  const goToNextSuviFrame = useCallback(() => {
    if (!canStepSuviFrames) return;
    setSuviPlaying(false);
    setSuviFrameIndex((prev) => (prev + 1) % suviFrames.length);
  }, [canStepSuviFrames, suviFrames.length]);

  const downloadSuviFrame = useCallback(() => {
    if (suviDifference && suviCanvasRef.current) {
      const sourceLabel = activeSuviSourceState?.label ?? activeSuviSourceKey;
      const timestampPart = activeSuviFrame?.ts
        ? activeSuviFrame.ts.replace(/[:.]/g, '-')
        : String(Date.now());
      const fileName = `${sourceLabel.replace(/\s+/g, '-').toLowerCase()}-${timestampPart}-diff.png`;
      const link = document.createElement('a');
      link.href = suviCanvasRef.current.toDataURL('image/png');
      link.download = fileName;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }
    if (!activeSuviFrameUrl) return;
    const sourceLabel = activeSuviSourceState?.label ?? activeSuviSourceKey;
    const timestampPart = activeSuviFrame?.ts
      ? activeSuviFrame.ts.replace(/[:.]/g, '-')
      : String(Date.now());
    const fileName = `${sourceLabel.replace(/\s+/g, '-').toLowerCase()}-${timestampPart}.png`;
    const link = document.createElement('a');
    link.href = activeSuviFrameUrl;
    link.download = fileName;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [activeSuviFrame?.ts, activeSuviFrameUrl, activeSuviSourceKey, activeSuviSourceState?.label, suviDifference]);

  useEffect(() => {
    if (!coronagraphPlaying || coronagraphFrames.length < 2) return;
    const { tickMs: frameIntervalMs, step } = playbackStep(coronagraphPlaybackSpeed, 200);
    const timer = window.setInterval(() => {
      if (coronagraphFrameLoadingRef.current) return;
      setCoronagraphIndex((prev) => stepFrame(prev, step, coronagraphFrames.length));
    }, frameIntervalMs);
    return () => window.clearInterval(timer);
  }, [coronagraphPlaying, coronagraphFrames.length, coronagraphPlaybackSpeed]);

  useEffect(() => {
    if (!activeSuviFrameUrl) {
      setSuviFrameLoading(false);
      return;
    }
    let cancelled = false;
    const urlsToLoad: string[] = [activeSuviFrameUrl];
    if (suviDifference && previousSuviFrameUrl && previousSuviFrameUrl !== activeSuviFrameUrl) {
      urlsToLoad.push(previousSuviFrameUrl);
    }
    const pendingUrls = urlsToLoad.filter((url) => !loadedFrameUrlsRef.current.has(url));
    if (pendingUrls.length === 0) {
      setSuviFrameLoading(false);
      return;
    }
    setSuviFrameLoading(true);

    const loadImage = (src: string) => new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        loadedFrameUrlsRef.current.add(src);
        resolve();
      };
      img.onerror = reject;
      img.src = src;
    });

    (async () => {
      try {
        await Promise.all(pendingUrls.map((url) => loadImage(url)));
      } catch {
        // Non-blocking: image element/canvas will still attempt rendering.
      } finally {
        if (!cancelled) setSuviFrameLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [activeSuviFrameUrl, previousSuviFrameUrl, suviDifference]);

  useEffect(() => {
    if (!activeCoronagraphUrl) {
      setCoronagraphFrameLoading(false);
      return;
    }
    let cancelled = false;
    const urlsToLoad: string[] = [activeCoronagraphUrl];
    if (coronagraphDifference && previousCoronagraphUrl && previousCoronagraphUrl !== activeCoronagraphUrl) {
      urlsToLoad.push(previousCoronagraphUrl);
    }
    const pendingUrls = urlsToLoad.filter((url) => !loadedFrameUrlsRef.current.has(url));
    if (pendingUrls.length === 0) {
      setCoronagraphFrameLoading(false);
      return;
    }
    setCoronagraphFrameLoading(true);

    const loadImage = (src: string) => new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        loadedFrameUrlsRef.current.add(src);
        resolve();
      };
      img.onerror = reject;
      img.src = src;
    });

    (async () => {
      try {
        await Promise.all(pendingUrls.map((url) => loadImage(url)));
      } catch {
        // Non-blocking: image element/canvas will still attempt rendering.
      } finally {
        if (!cancelled) setCoronagraphFrameLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [activeCoronagraphUrl, previousCoronagraphUrl, coronagraphDifference]);

  useEffect(() => {
    if (suviFrames.length === 0) return;
    const controller = new AbortController();

    const loadOne = (url: string) => new Promise<void>((resolve) => {
      if (loadedFrameUrlsRef.current.has(url)) { resolve(); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => { loadedFrameUrlsRef.current.add(url); resolve(); };
      img.onerror = () => resolve(); // resilient - skip failures
      img.src = url;
    });

    const preload = async () => {
      const BATCH = 8;
      const urls = suviFrames
        .map((f) => resolveSuviWorkerUrl(f?.url))
        .filter((u): u is string => !!u);
      for (let i = 0; i < urls.length; i += BATCH) {
        if (controller.signal.aborted) return;
        await Promise.all(urls.slice(i, i + BATCH).map(loadOne));
      }
    };

    void preload();
    return () => controller.abort();
  }, [suviFrames, resolveSuviWorkerUrl]);

  useEffect(() => {
    if (coronagraphFrames.length === 0) return;
    const controller = new AbortController();

    const loadOne = (url: string) => new Promise<void>((resolve) => {
      if (loadedFrameUrlsRef.current.has(url)) { resolve(); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => { loadedFrameUrlsRef.current.add(url); resolve(); };
      img.onerror = () => resolve(); // resilient - skip failures
      img.src = url;
    });

    const preload = async () => {
      const BATCH = 8;
      const urls = coronagraphFrames
        .map((f) => resolveCoronagraphUrl(f?.url))
        .filter((u): u is string => !!u);
      for (let i = 0; i < urls.length; i += BATCH) {
        if (controller.signal.aborted) return;
        await Promise.all(urls.slice(i, i + BATCH).map(loadOne));
      }
    };

    void preload();
    return () => controller.abort();
  }, [coronagraphFrames, resolveCoronagraphUrl]);

  const canStepCoronagraphFrames = coronagraphFrames.length > 1;
  const goToPreviousCoronagraphFrame = useCallback(() => {
    if (!canStepCoronagraphFrames) return;
    setCoronagraphPlaying(false);
    setCoronagraphIndex((prev) => (prev - 1 + coronagraphFrames.length) % coronagraphFrames.length);
  }, [canStepCoronagraphFrames, coronagraphFrames.length]);

  const goToNextCoronagraphFrame = useCallback(() => {
    if (!canStepCoronagraphFrames) return;
    setCoronagraphPlaying(false);
    setCoronagraphIndex((prev) => (prev + 1) % coronagraphFrames.length);
  }, [canStepCoronagraphFrames, coronagraphFrames.length]);

  const downloadCoronagraphFrame = useCallback(() => {
    if (coronagraphDifference && coronagraphCanvasRef.current) {
      const sourceLabel = coronagraphSourceState?.label ?? coronagraphSource;
      const timestampPart = activeCoronagraphFrame?.ts
        ? activeCoronagraphFrame.ts.replace(/[:.]/g, '-')
        : String(Date.now());
      const fileName = `${sourceLabel.replace(/\s+/g, '-').toLowerCase()}-${timestampPart}-diff.png`;
      const link = document.createElement('a');
      link.href = coronagraphCanvasRef.current.toDataURL('image/png');
      link.download = fileName;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }
    if (!activeCoronagraphUrl) return;
    const sourceLabel = coronagraphSourceState?.label ?? coronagraphSource;
    const timestampPart = activeCoronagraphFrame?.ts
      ? activeCoronagraphFrame.ts.replace(/[:.]/g, '-')
      : String(Date.now());
    const fileName = `${sourceLabel.replace(/\s+/g, '-').toLowerCase()}-${timestampPart}.jpg`;
    const link = document.createElement('a');
    link.href = activeCoronagraphUrl;
    link.download = fileName;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [activeCoronagraphFrame?.ts, activeCoronagraphUrl, coronagraphSource, coronagraphSourceState?.label, coronagraphDifference]);

  // ── GIF download helpers ─────────────────────────────────────────────────────
  const gifMaxDim = 800; // scale frames to keep GIF file size sane

  const loadImageAsync = useCallback((src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  }), []);

  const renderDiffFrame = useCallback((
    prevImg: HTMLImageElement, currImg: HTMLImageElement, w: number, h: number,
    gain: number, noiseFloor: number, gamma: number,
  ): ImageData => {
    const oA = document.createElement('canvas'); oA.width = w; oA.height = h;
    const oB = document.createElement('canvas'); oB.width = w; oB.height = h;
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const aCtx = oA.getContext('2d', { willReadFrequently: true })!;
    const bCtx = oB.getContext('2d', { willReadFrequently: true })!;
    const ctx = out.getContext('2d', { willReadFrequently: true })!;
    aCtx.drawImage(prevImg, 0, 0, w, h);
    bCtx.drawImage(currImg, 0, 0, w, h);
    const dA = aCtx.getImageData(0, 0, w, h);
    const dB = bCtx.getImageData(0, 0, w, h);
    const res = ctx.createImageData(w, h);
    for (let i = 0; i < dA.data.length; i += 4) {
      const aGray = (dA.data[i] + dA.data[i+1] + dA.data[i+2]) / 3;
      const bGray = (dB.data[i] + dB.data[i+1] + dB.data[i+2]) / 3;
      const rawDelta = Math.abs(bGray - aGray);
      const aboveNoise = Math.max(0, rawDelta - noiseFloor);
      const amplified = Math.min(255, aboveNoise * gain);
      const normalized = Math.pow(amplified / 255, gamma);
      const [r, g, b] = colorizeCoronagraphDelta(normalized);
      res.data[i] = r; res.data[i+1] = g; res.data[i+2] = b; res.data[i+3] = 255;
    }
    return res;
  }, [colorizeCoronagraphDelta]);

  const renderRawFrame = useCallback((img: HTMLImageElement, w: number, h: number): ImageData => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }, []);

  /** Stamp NZT timestamp into top-right corner of an ImageData by drawing on an offscreen canvas. */
  const stampTimestamp = useCallback((imgData: ImageData, timestamp: string | null): ImageData => {
    if (!timestamp) return imgData;
    const c = document.createElement('canvas'); c.width = imgData.width; c.height = imgData.height;
    const ctx = c.getContext('2d')!;
    ctx.putImageData(imgData, 0, 0);
    const fontSize = Math.max(11, Math.round(imgData.width * 0.028));
    ctx.font = `bold ${fontSize}px monospace`;
    ctx.textAlign = 'right';
    const nzt = new Date(timestamp).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    const label = `${nzt} NZT`;
    const pad = Math.round(fontSize * 0.5);
    const textW = ctx.measureText(label).width;
    // Background pill
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.beginPath();
    ctx.roundRect(imgData.width - textW - pad * 2, pad * 0.4, textW + pad * 1.4, fontSize + pad * 0.8, 4);
    ctx.fill();
    // Text
    ctx.fillStyle = '#e5e5e5';
    ctx.fillText(label, imgData.width - pad, pad + fontSize * 0.85);
    return ctx.getImageData(0, 0, imgData.width, imgData.height);
  }, []);

  const doSuviGifDownload = useCallback(async (useDiff: boolean) => {
    setSuviGifPrompt(false);
    if (suviFrames.length < 2 || suviGifProgress) return;
    setSuviGifProgress({ done: 0, total: suviFrames.length });
    try {
      const resolvedUrls = suviFrames.map(f => resolveSuviWorkerUrl(f?.url)).filter(Boolean) as string[];
      if (resolvedUrls.length < 2) return;
      const probe = await loadImageAsync(resolvedUrls[0]);
      const aspect = probe.naturalWidth / probe.naturalHeight;
      const w = aspect >= 1 ? gifMaxDim : Math.round(gifMaxDim * aspect);
      const h = aspect >= 1 ? Math.round(gifMaxDim / aspect) : gifMaxDim;
      const delayMs = Math.max(40, Math.round(200 / suviPlaybackSpeed));
      const gifFrames: GifFrame[] = [];
      const cfg = activeSuviDiffConfig;
      for (let i = 0; i < resolvedUrls.length; i++) {
        const curr = await loadImageAsync(resolvedUrls[i]);
        let data: ImageData;
        const step = cfg.diffStep ?? 1;
        if (useDiff && i >= step) {
          const prev = await loadImageAsync(resolvedUrls[i - step]);
          data = renderDiffFrame(prev, curr, w, h, cfg.gain, cfg.noiseFloor, cfg.gamma);
        } else if (useDiff && i > 0) {
          const prev = await loadImageAsync(resolvedUrls[Math.max(0, i - 1)]);
          data = renderDiffFrame(prev, curr, w, h, cfg.gain, cfg.noiseFloor, cfg.gamma);
        } else {
          data = renderRawFrame(curr, w, h);
        }
        data = stampTimestamp(data, suviFrames[i]?.ts ?? null);
        gifFrames.push({ data, delayMs });
        setSuviGifProgress({ done: i + 1, total: resolvedUrls.length });
      }
      const blob = encodeGif(w, h, gifFrames);
      const sourceLabel = activeSuviSourceState?.label ?? activeSuviSourceKey;
      const suffix = useDiff ? '-diff' : '';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sourceLabel.replace(/\s+/g, '-').toLowerCase()}-${suviFrameWindowHours}h-${suviPlaybackSpeed}x${suffix}.gif`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) { console.error('GIF encode failed:', e); }
    finally { setSuviGifProgress(null); }
  }, [suviFrames, suviGifProgress, resolveSuviWorkerUrl, loadImageAsync, suviPlaybackSpeed, activeSuviDiffConfig, renderDiffFrame, renderRawFrame, stampTimestamp, activeSuviSourceState?.label, activeSuviSourceKey, suviFrameWindowHours]);

  const doCoronagraphGifDownload = useCallback(async (useDiff: boolean) => {
    setCoronagraphGifPrompt(false);
    if (coronagraphFrames.length < 2 || coronagraphGifProgress) return;
    setCoronagraphGifProgress({ done: 0, total: coronagraphFrames.length });
    try {
      const resolvedUrls = coronagraphFrames.map(f => resolveCoronagraphUrl(f?.url)).filter(Boolean) as string[];
      if (resolvedUrls.length < 2) return;
      const probe = await loadImageAsync(resolvedUrls[0]);
      const aspect = probe.naturalWidth / probe.naturalHeight;
      const w = aspect >= 1 ? gifMaxDim : Math.round(gifMaxDim * aspect);
      const h = aspect >= 1 ? Math.round(gifMaxDim / aspect) : gifMaxDim;
      const delayMs = Math.max(40, Math.round(200 / coronagraphPlaybackSpeed));
      const gifFrames: GifFrame[] = [];
      for (let i = 0; i < resolvedUrls.length; i++) {
        const curr = await loadImageAsync(resolvedUrls[i]);
        let data: ImageData;
        if (useDiff && i > 0) {
          const prev = await loadImageAsync(resolvedUrls[i - 1]);
          data = renderDiffFrame(prev, curr, w, h, CORONAGRAPH_DIFF_GAIN, CORONAGRAPH_DIFF_NOISE_FLOOR, CORONAGRAPH_DIFF_GAMMA);
        } else {
          data = renderRawFrame(curr, w, h);
        }
        data = stampTimestamp(data, coronagraphFrames[i]?.ts ?? null);
        gifFrames.push({ data, delayMs });
        setCoronagraphGifProgress({ done: i + 1, total: resolvedUrls.length });
      }
      const blob = encodeGif(w, h, gifFrames);
      const sourceLabel = coronagraphSourceState?.label ?? coronagraphSource;
      const suffix = useDiff ? '-diff' : '';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sourceLabel.replace(/\s+/g, '-').toLowerCase()}-${coronagraphFrameWindowHours}h-${coronagraphPlaybackSpeed}x${suffix}.gif`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) { console.error('GIF encode failed:', e); }
    finally { setCoronagraphGifProgress(null); }
  }, [coronagraphFrames, coronagraphGifProgress, resolveCoronagraphUrl, loadImageAsync, coronagraphPlaybackSpeed, renderDiffFrame, renderRawFrame, stampTimestamp, coronagraphSourceState?.label, coronagraphSource, coronagraphFrameWindowHours]);

  useEffect(() => {
    const canvas = suviCanvasRef.current;
    if (!canvas || !activeSuviFrameUrl || !previousSuviFrameUrl || activeSuviFrameUrl === previousSuviFrameUrl) return;
    let cancelled = false;

    const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });

    (async () => {
      try {
        const getWatermark = () => new Promise<HTMLImageElement>((resolve, reject) => {
          if (diffWatermarkRef.current?.complete) {
            resolve(diffWatermarkRef.current);
            return;
          }
          const img = diffWatermarkRef.current ?? new Image();
          diffWatermarkRef.current = img;
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = reject;
          if (!img.src) img.src = DIFF_WATERMARK_URL;
        });
        const [prevImg, currImg] = await Promise.all([loadImage(previousSuviFrameUrl), loadImage(activeSuviFrameUrl)]);
        if (cancelled) return;
        const width = Math.min(prevImg.naturalWidth || prevImg.width, currImg.naturalWidth || currImg.width);
        const height = Math.min(prevImg.naturalHeight || prevImg.height, currImg.naturalHeight || currImg.height);
        if (!width || !height) return;

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        const tempA = document.createElement('canvas');
        const tempB = document.createElement('canvas');
        tempA.width = tempB.width = width;
        tempA.height = tempB.height = height;
        const aCtx = tempA.getContext('2d', { willReadFrequently: true });
        const bCtx = tempB.getContext('2d', { willReadFrequently: true });
        if (!aCtx || !bCtx) return;
        aCtx.drawImage(prevImg, 0, 0, width, height);
        bCtx.drawImage(currImg, 0, 0, width, height);

        const dataA = aCtx.getImageData(0, 0, width, height);
        const dataB = bCtx.getImageData(0, 0, width, height);
        const out = ctx.createImageData(width, height);
        for (let i = 0; i < dataA.data.length; i += 4) {
          const aGray = (dataA.data[i] + dataA.data[i + 1] + dataA.data[i + 2]) / 3;
          const bGray = (dataB.data[i] + dataB.data[i + 1] + dataB.data[i + 2]) / 3;
          const rawDelta = Math.abs(bGray - aGray);
          const aboveNoise = Math.max(0, rawDelta - activeSuviDiffConfig.noiseFloor);
          const amplified = Math.min(255, aboveNoise * activeSuviDiffConfig.gain);
          const normalized = Math.pow(amplified / 255, activeSuviDiffConfig.gamma);
          const [r, g, b] = colorizeCoronagraphDelta(normalized);
          out.data[i] = r;
          out.data[i + 1] = g;
          out.data[i + 2] = b;
          out.data[i + 3] = 255;
        }
        ctx.putImageData(out, 0, 0);

        const watermark = await getWatermark();
        if (!cancelled && watermark?.naturalWidth && watermark?.naturalHeight) {
          const targetWidth = Math.max(48, Math.round(width * 0.12));
          const ratio = watermark.naturalHeight / watermark.naturalWidth;
          const targetHeight = Math.max(20, Math.round(targetWidth * ratio));
          const pad = Math.max(8, Math.round(width * 0.015));
          const x = width - targetWidth - pad;
          const y = height - targetHeight - pad;
          ctx.save();
          ctx.globalAlpha = 0.88;
          ctx.drawImage(watermark, x, y, targetWidth, targetHeight);
          ctx.restore();
        }
      } catch {
        // Silent fallback: UI remains on raw frame if diff generation fails.
      }
    })();

    return () => { cancelled = true; };
  }, [activeSuviFrameUrl, previousSuviFrameUrl, colorizeCoronagraphDelta, activeSuviDiffConfig]);

  useEffect(() => {
    const canvas = coronagraphCanvasRef.current;
    if (!canvas || !activeCoronagraphUrl || !previousCoronagraphUrl || activeCoronagraphUrl === previousCoronagraphUrl) return;
    let cancelled = false;

    const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });

    (async () => {
      try {
        const getWatermark = () => new Promise<HTMLImageElement>((resolve, reject) => {
          if (diffWatermarkRef.current?.complete) {
            resolve(diffWatermarkRef.current);
            return;
          }
          const img = diffWatermarkRef.current ?? new Image();
          diffWatermarkRef.current = img;
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = reject;
          if (!img.src) img.src = DIFF_WATERMARK_URL;
        });
        const [prevImg, currImg] = await Promise.all([loadImage(previousCoronagraphUrl), loadImage(activeCoronagraphUrl)]);
        if (cancelled) return;
        const width = Math.min(prevImg.naturalWidth || prevImg.width, currImg.naturalWidth || currImg.width);
        const height = Math.min(prevImg.naturalHeight || prevImg.height, currImg.naturalHeight || currImg.height);
        if (!width || !height) return;

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        const tempA = document.createElement('canvas');
        const tempB = document.createElement('canvas');
        tempA.width = tempB.width = width;
        tempA.height = tempB.height = height;
        const aCtx = tempA.getContext('2d', { willReadFrequently: true });
        const bCtx = tempB.getContext('2d', { willReadFrequently: true });
        if (!aCtx || !bCtx) return;
        aCtx.drawImage(prevImg, 0, 0, width, height);
        bCtx.drawImage(currImg, 0, 0, width, height);

        const dataA = aCtx.getImageData(0, 0, width, height);
        const dataB = bCtx.getImageData(0, 0, width, height);
        const out = ctx.createImageData(width, height);
        for (let i = 0; i < dataA.data.length; i += 4) {
          const aGray = (dataA.data[i] + dataA.data[i + 1] + dataA.data[i + 2]) / 3;
          const bGray = (dataB.data[i] + dataB.data[i + 1] + dataB.data[i + 2]) / 3;
          const rawDelta = Math.abs(bGray - aGray);
          const aboveNoise = Math.max(0, rawDelta - CORONAGRAPH_DIFF_NOISE_FLOOR);
          const amplified = Math.min(255, aboveNoise * CORONAGRAPH_DIFF_GAIN);
          const normalized = Math.pow(amplified / 255, CORONAGRAPH_DIFF_GAMMA);
          const [r, g, b] = colorizeCoronagraphDelta(normalized);
          out.data[i] = r;
          out.data[i + 1] = g;
          out.data[i + 2] = b;
          out.data[i + 3] = 255;
        }
        ctx.putImageData(out, 0, 0);

        const watermark = await getWatermark();
        if (!cancelled && watermark?.naturalWidth && watermark?.naturalHeight) {
          const targetWidth = Math.max(48, Math.round(width * 0.12));
          const ratio = watermark.naturalHeight / watermark.naturalWidth;
          const targetHeight = Math.max(20, Math.round(targetWidth * ratio));
          const pad = Math.max(8, Math.round(width * 0.015));
          const x = width - targetWidth - pad;
          const y = height - targetHeight - pad;
          ctx.save();
          ctx.globalAlpha = 0.88;
          ctx.drawImage(watermark, x, y, targetWidth, targetHeight);
          ctx.restore();
        }
      } catch {
        // Silent fallback: UI remains on raw frame if diff generation fails.
      }
    })();

    return () => { cancelled = true; };
  }, [activeCoronagraphUrl, previousCoronagraphUrl, colorizeCoronagraphDelta]);

  // --- RENDER ---
  return (
    <div
      className={embed ? "w-full text-neutral-300 relative" : "w-full h-full bg-neutral-900 text-neutral-300 relative"}
      // The panorama waits for the loading screen to go, leaving the network
      // to the data the page opens on. Not attachment fixed: this box never
      // scrolls, so fixed only cost a repaint on every scroll frame.
      style={embed ? undefined : { backgroundImage: appReady ? `url('https://photos.spottheaurora.co.nz/Spot%20The%20Aurora/Rapahoe%20Blue%20Aurora%20-%20Full%20Pano.jpg')` : undefined, backgroundSize: 'cover', backgroundPosition: 'center' }}
    >
      {!embed && <>
      <div className="absolute inset-0 z-0" style={{ background: 'linear-gradient(180deg, rgba(6,9,18,0.62) 0%, rgba(6,9,18,0.86) 45%, #060912 100%)' }}></div>
      <StarField />
      </>}
      <div className={embed ? "w-full relative z-10" : "w-full h-full overflow-y-auto p-5 relative z-10 styled-scrollbar"}>
        {!embed && <style>{`body { overflow-y: auto !important; } .styled-scrollbar::-webkit-scrollbar { width: 8px; } .styled-scrollbar::-webkit-scrollbar-track { background: #060912; } .styled-scrollbar::-webkit-scrollbar-thumb { background: #2c3a5c; } @keyframes sunspotPulse { 0%{transform:scale(1);opacity:.95} 100%{transform:scale(2.25);opacity:0} }`}</style>}
        <div className="container mx-auto">
          {!embed && (
          <header className="mb-6">
            <h1 className="text-3xl sm:text-4xl font-extrabold text-neutral-50">The Sun now</h1>
            <p className="text-sm text-neutral-400 mt-1">Flares, sunspots, coronal holes and the latest imagery. Switch to the 3D view to follow anything that leaves.</p>
          </header>
          )}

          <main className="grid grid-cols-12 gap-5">
            {!embed && (<>
            <div className="col-span-12 card bg-neutral-950/80 p-4 mb-4 flex flex-col sm:flex-row justify-between items-center text-sm">
              <div className="flex-1 text-center sm:text-left mb-2 sm:mb-0">
                <div className="flex items-center gap-2 justify-center sm:justify-start mb-1">
                  <h3 className="text-neutral-200 font-semibold">
                  Current Status: <span className={`font-bold ${
                    solarStatus.label === 'Quiet' ? 'text-green-400' :
                    solarStatus.label === 'Moderate' ? 'text-yellow-400' :
                    solarStatus.label === 'High' ? 'text-orange-400' : 'text-red-500'
                  }`}>{solarStatus.label}</span>
                  </h3>
                  <button onClick={() => openModal('current-status')} className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700" title="About current solar status">?</button>
                </div>
                <p>X-ray Flux: <span className="font-mono text-cyan-300">{currentXraySummary.flux !== null ? currentXraySummary.flux.toExponential(2) : 'N/A'}</span> ({currentXraySummary.class || 'N/A'})</p>
                <p>Overall C flare probability: <span className="font-mono text-yellow-300">{solarStatus.overallCFlareProbability.toFixed(0)}%</span> · Overall M flare probability: <span className="font-mono text-orange-300">{solarStatus.overallMFlareProbability.toFixed(0)}%</span> · Overall X flare probability: <span className="font-mono text-red-300">{solarStatus.overallXFlareProbability.toFixed(0)}%</span></p>
                <p>Sunspot regions: <span className="font-mono text-emerald-300">{solarStatus.sunspotCount}</span></p>
              </div>
              <div className="flex-1 text-center sm:text-right">
                <h3 className="text-neutral-200 font-semibold mb-1">Latest Event:</h3>
                <p className="text-orange-300 italic">{latestRelevantEvent || 'No significant events recently.'}</p>
              </div>
            </div>

            <SolarActivitySummaryDisplay summary={activitySummary} onOpenModal={openModal} />

            <div id="goes-xray-flux-section" className="col-span-12 card bg-neutral-950/80 p-4 h-[500px] flex flex-col">
              <div className="flex justify-center items-center gap-2">
                <h2 className="text-xl font-semibold text-white mb-2">GOES X-ray Flux</h2>
                <button onClick={() => openModal('xray-flux')} className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700" title="Information about X-ray Flux.">?</button>
              </div>
              <TimeRangeButtons onSelect={setXrayTimeRange} selected={xrayTimeRange} />
              <div className="flex-grow relative mt-2" title={tooltipContent['xray-flux']}>
                {xrayChartData.datasets[0]?.data.length > 0 ? <Line data={xrayChartData} options={xrayChartOptions} /> : <LoadingSpinner message={loadingXray} />}
              </div>
              <div className="text-right text-xs text-neutral-500 mt-2">Last updated: {lastXrayUpdate || 'N/A'}</div>
            </div>

            {/* --- SOLAR IMAGERY (Full Width) --- */}
            <div id="suvi-imagery-section" className="col-span-12 card bg-neutral-950/80 p-4 flex flex-col">
              <div className="flex justify-center items-center gap-2">
                <h2 className="text-xl font-semibold text-white mb-2">Solar Imagery</h2>
                <button
                  onClick={() => openModal('solar-imagery')}
                  className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700"
                  title="Information about Solar Imagery types."
                >
                  ?
                </button>
              </div>

              <div className="flex justify-center gap-2 my-2 flex-wrap mb-4">
                <button onClick={() => setActiveSunImage('SUVI_131')} className={`px-3 py-1 text-xs rounded transition-colors ${activeSunImage === 'SUVI_131' ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}>SUVI 131Å</button>
                <button onClick={() => setActiveSunImage('SUVI_304')} className={`px-3 py-1 text-xs rounded transition-colors ${activeSunImage === 'SUVI_304' ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}>SUVI 304Å</button>
                <button onClick={() => setActiveSunImage('SUVI_195')} className={`px-3 py-1 text-xs rounded transition-colors ${activeSunImage === 'SUVI_195' ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}>SUVI 195Å</button>
                <button onClick={() => setActiveSunImage('SUVI_284')} className={`px-3 py-1 text-xs rounded transition-colors ${activeSunImage === 'SUVI_284' ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}>SUVI 284Å</button>
              </div>

              {/* Controls row: time window + mobile diff toggle + source label */}
              <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
                <div className="flex flex-wrap items-center gap-3">
                  <ImageryTimeRangeButtons selected={suviFrameWindowHours} onSelect={setSuviFrameWindowHours} />
                  {/* Slider toggle - hidden on desktop where both panels are always visible */}
                  <label className="lg:hidden flex items-center gap-3 cursor-pointer select-none">
                    <div className="relative">
                      <input type="checkbox" className="sr-only" checked={suviDifference} onChange={(e) => setSuviDifference(e.target.checked)} />
                      <div className={`block w-10 h-6 rounded-full transition-colors ${suviDifference ? 'bg-sky-600' : 'bg-neutral-600'}`} />
                      <div className={`dot absolute left-1 top-1 bg-white w-4 h-4 rounded-full transition-transform ${suviDifference ? 'translate-x-full' : ''}`} />
                    </div>
                    <span className="text-sm font-medium text-neutral-300">Difference imagery</span>
                  </label>
                  <button
                    type="button"
                    onClick={toggleRegionsOnImagery}
                    aria-pressed={showRegionsOnImagery}
                    // Same pill as the channel and time-range buttons beside
                    // it, so the imagery controls read as one set.
                    className={`px-3 py-1 text-xs rounded transition-colors ${
                      showRegionsOnImagery
                        ? 'bg-sky-600 text-white'
                        : 'bg-neutral-700 hover:bg-neutral-600'}`}
                    title="Overlay NOAA sunspot regions, positioned for the frame being shown"
                  >
                    View sunspot regions
                  </button>
                  <button
                    type="button"
                    onClick={toggleChOnSuvi}
                    aria-pressed={showChOnSuvi}
                    className={`px-3 py-1 text-xs rounded transition-colors ${
                      showChOnSuvi
                        ? 'bg-sky-600 text-white'
                        : 'bg-neutral-700 hover:bg-neutral-600'}`}
                    title="Overlay coronal holes detected in SUVI 195, rotated to the frame being shown"
                  >
                    View coronal holes
                  </button>
                  {showChOnSuvi && activeSunImage !== 'SUVI_195' && (
                    // Coronal holes are dark in 195 and 193 and not much else,
                    // so on another channel the outline sits over nothing
                    // obvious. Saying where it came from stops that reading as
                    // the overlay being wrong.
                    <span className="text-[11px] text-neutral-500">measured in 195Å</span>
                  )}
                </div>
                <span className="text-xs text-neutral-500">
                  {activeSuviSourceState?.label ?? ' - '} · {suviFrames.length} frame(s)
                  {(() => {
                    // The buttons say what was asked for; this says what came
                    // back. A worker holding less than the window asked for
                    // otherwise looks like a broken button.
                    const span = frameSpanHours(suviFrames);
                    if (span == null) return null;
                    return ` · ${span < 1 ? `${Math.round(span * 60)} min` : `${span.toFixed(1)}h`} of data`;
                  })()}
                </span>
              </div>

              {/* Viewer - flex-row on desktop (side by side), stacked on mobile */}
              <div className="flex flex-col lg:flex-row gap-3 flex-grow">
                {/* Raw panel: always visible on desktop; hidden on mobile when diff is active */}
                <div className={`flex-1 flex flex-col min-h-[220px] sm:min-h-[260px] ${suviDifference ? 'hidden lg:flex' : 'flex'}`}>
                  <div className="hidden lg:block text-xs text-center text-neutral-500 mb-1 font-medium tracking-wide uppercase">Raw</div>
                  <div className="flex-1 rounded-lg border border-neutral-800 bg-black overflow-hidden relative">
                    {suviWorkerLoading && !activeSuviFrameUrl && <LoadingSpinner message={suviWorkerLoading} />}
                    {!suviWorkerLoading && !activeSuviFrameUrl && (
                      <div className="w-full h-full flex items-center justify-center text-neutral-400 italic">No SUVI imagery available.</div>
                    )}
                    {activeSuviFrameUrl && (
                      <div
                        ref={suviBoxRefCallback}
                        className="w-full h-full relative cursor-pointer"
                        onClick={() => setViewerMedia(openSuviInViewer())}
                      >
                        <img src={activeSuviFrameUrl} alt={`${imageryModeLabels[activeSunImage]} frame`} className="w-full h-full object-contain" />

                        {showChOnSuvi && (
                          <CoronalHoleOverlay
                            holes={suviChHoles}
                            atMs={suviFrameMs}
                            natural={suviNatural}
                            box={suviBoxSize}
                            numberOf={chNumberOf}
                            subdued
                          />
                        )}

                        <SunspotLabelOverlay
                          labels={suviRegionLabels}
                          boxSize={suviBoxSize}
                          selectedId={selectedSunspotRegion?.region}
                          onSelect={selectRegionById}
                          titleFor={regionTitle}
                          idPrefix="suvi-raw"
                        />

                        {showRegionsOnImagery && suviRegionLabels.length === 0 && (
                          // Top-left: the frame carries a burned-in timestamp
                          // along the bottom that this used to sit on top of.
                          <div className="absolute top-1 left-2 text-[10px] text-neutral-400 bg-black/60 rounded px-1.5 py-0.5 pointer-events-none">
                            {suviDiskGeometry
                              ? 'No active regions on the visible disk'
                              : 'Measuring the disk\u2026'}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Diff panel: always visible on desktop; shown on mobile only when diff toggle is on */}
                <div className={`flex-1 flex flex-col min-h-[220px] sm:min-h-[260px] ${suviDifference ? 'flex' : 'hidden lg:flex'}`}>
                  <div className="hidden lg:block text-xs text-center text-neutral-500 mb-1 font-medium tracking-wide uppercase">Difference</div>
                  <div className="flex-1 rounded-lg border border-neutral-800 bg-black overflow-hidden relative">
                    {suviWorkerLoading && !activeSuviFrameUrl && <LoadingSpinner message={suviWorkerLoading} />}
                    {!suviWorkerLoading && !activeSuviFrameUrl && (
                      <div className="w-full h-full flex items-center justify-center text-neutral-400 italic">No SUVI imagery available.</div>
                    )}
                    {activeSuviFrameUrl && (
                      <div
                        ref={suviDiffBoxRefCallback}
                        className="w-full h-full relative cursor-pointer"
                        onClick={() => setViewerMedia(openSuviInViewer())}
                      >
                        <canvas ref={suviCanvasRef} className="w-full h-full object-contain" />
                        {showChOnSuvi && (
                          <CoronalHoleOverlay
                            holes={suviChHoles}
                            atMs={suviFrameMs}
                            natural={suviNatural}
                            box={suviDiffBoxSize}
                            numberOf={chNumberOf}
                            subdued
                          />
                        )}
                        <SunspotLabelOverlay
                          labels={suviDiffRegionLabels}
                          boxSize={suviDiffBoxSize}
                          selectedId={selectedSunspotRegion?.region}
                          onSelect={selectRegionById}
                          titleFor={regionTitle}
                          idPrefix="suvi-diff"
                        />
                        {!previousSuviFrameUrl && (
                          <div className="absolute inset-0 flex items-center justify-center text-xs text-neutral-400 bg-black/40">Need at least 2 frames for difference view.</div>
                        )}
                      </div>
                    )}
                    {suviFrameLoading && activeSuviFrameUrl && (
                      <div className="absolute inset-0 z-10 flex items-center justify-center text-xs text-neutral-200 bg-black/45">Loading selected frame…</div>
                    )}
                  </div>
                </div>
              </div>

              {/* Diff legend - always shown on desktop, mobile only when toggle is on */}
              <div className={`mt-2 rounded border border-neutral-700/70 bg-neutral-900/70 px-3 py-2 ${suviDifference ? 'block' : 'hidden lg:block'}`}>
                <div className="text-[11px] text-neutral-300 mb-1">Difference intensity (colour guide)</div>
                <div className="mt-2 h-3 w-full rounded" style={{ background: DIFF_LEGEND_GRADIENT }} />
                <div className="mt-1 flex justify-between text-[10px] text-neutral-400">
                  <span>None / very low</span>
                  <span>Low</span>
                  <span>Moderate</span>
                  <span>High</span>
                  <span>Extreme</span>
                </div>
              </div>

              <div className="mt-3 space-y-2 flex-shrink-0">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={goToPreviousSuviFrame}
                    disabled={!canStepSuviFrames}
                    className="px-3 py-1.5 text-xs rounded bg-neutral-700 hover:bg-neutral-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Previous frame"
                  >
                    ◀ Prev
                  </button>
                  <button
                    onClick={() => setSuviPlaying((prev) => !prev)}
                    disabled={!canStepSuviFrames}
                    className="px-3 py-1.5 text-xs rounded bg-sky-700 hover:bg-sky-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                    title={suviPlaying ? 'Pause' : 'Play'}
                  >
                    {suviPlaying ? '⏸ Pause' : '▶ Play'}
                  </button>
                  <button
                    onClick={goToNextSuviFrame}
                    disabled={!canStepSuviFrames}
                    className="px-3 py-1.5 text-xs rounded bg-neutral-700 hover:bg-neutral-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Next frame"
                  >
                    Next ▶
                  </button>
                  <button
                    onClick={downloadSuviFrame}
                    disabled={!activeSuviFrameUrl}
                    className="px-3 py-1.5 text-xs rounded bg-emerald-700 hover:bg-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                    title="Download current frame"
                  >
                    ⬇ Download frame
                  </button>
                  <div className="relative">
                    <button
                      onClick={() => setSuviGifPrompt(p => !p)}
                      disabled={suviFrames.length < 2 || !!suviGifProgress}
                      className="px-3 py-1.5 text-xs rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                      title="Download animation as GIF"
                    >
                      {suviGifProgress ? `Encoding ${suviGifProgress.done}/${suviGifProgress.total}` : 'Download GIF'}
                    </button>
                    {suviGifPrompt && !suviGifProgress && (
                      <div className="absolute bottom-full left-0 mb-1 bg-neutral-900 border border-neutral-700 rounded-lg shadow-xl p-2 z-50 min-w-[160px]">
                        <p className="text-[10px] text-neutral-400 px-2 mb-1">Choose imagery type</p>
                        <button onClick={() => doSuviGifDownload(true)} className="w-full text-left px-3 py-1.5 text-xs rounded hover:bg-neutral-700/60 text-neutral-100 transition-colors">Difference imagery</button>
                        <button onClick={() => doSuviGifDownload(false)} className="w-full text-left px-3 py-1.5 text-xs rounded hover:bg-sky-700/50 text-sky-200 transition-colors">Normal imagery</button>
                      </div>
                    )}
                  </div>
                  <label className="ml-auto flex items-center gap-2 text-xs text-neutral-300">
                    Speed
                    <select
                      value={suviPlaybackSpeed}
                      onChange={(e) => setSuviPlaybackSpeed(Number(e.target.value) as PlaybackSpeedOption)}
                      className="rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-xs text-neutral-200"
                      title="Playback speed"
                    >
                      {PLAYBACK_SPEED_OPTIONS.map((speed) => (
                        <option key={`suvi-speed-${speed}`} value={speed}>
                          {speed}x
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, suviFrames.length - 1)}
                  value={clampedSuviFrameIndex}
                  onChange={(e) => {
                    setSuviPlaying(false);
                    setSuviFrameIndex(Number(e.target.value));
                  }}
                  className="w-full accent-sky-500"
                />
                <div className="mt-1 text-xs text-neutral-500 text-right">
                  {activeSuviFrame ? `Frame: ${formatNZTimestamp(activeSuviFrame.ts)} · fetched ${activeSuviFrame.fetched_at ? formatNZTimestamp(activeSuviFrame.fetched_at) : ' - '}` : 'No frame selected'}
                </div>
                <div className="text-[11px] text-neutral-500 leading-relaxed">
                  Imagery source: NOAA SWPC SUVI. Difference imagery processing and visualization by TNR Protography.
                </div>
              </div>

              <div className="text-right text-xs text-neutral-500 mt-2">Last updated: {lastImagesUpdate || 'N/A'}</div>
            </div>

            </>)}

            <div id="active-sunspots-section" className="col-span-12 card bg-neutral-950/80 p-4 flex flex-col min-h-0 lg:min-h-[680px]">
              <div className="flex justify-between items-center gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-semibold text-white">Active Sunspot Tracker</h2>
                  <button onClick={() => openModal('active-sunspots')} className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700" title="Information about active sunspot overlays.">?</button>
                </div>
                <div className="text-[11px] text-neutral-500">NOAA + SDO mapped to visible disk</div>
              </div>

              <div className="flex items-center gap-2 mb-4 flex-wrap">
                <button onClick={() => setSunspotImageryMode('colorized')} className={`px-3 py-1 text-xs rounded transition-colors ${sunspotImageryMode === 'colorized' ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}>HMI Colorized</button>
                <button onClick={() => setSunspotImageryMode('magnetogram')} className={`px-3 py-1 text-xs rounded transition-colors ${sunspotImageryMode === 'magnetogram' ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}>HMI Magnetogram</button>
                <button onClick={() => setSunspotImageryMode('intensity')} className={`px-3 py-1 text-xs rounded transition-colors ${sunspotImageryMode === 'intensity' ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}>HMI Intensity</button>
                <button
                  type="button"
                  onClick={toggleChOnSunspots}
                  aria-pressed={showChOnSunspots}
                  className={`px-3 py-1 text-xs rounded transition-colors ${showChOnSunspots ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}
                  title="Overlay coronal holes detected in SUVI 195, drawn against this image's own disk"
                >View coronal holes</button>
                <div className="ml-auto text-[11px] text-neutral-500">{displayedSunspotRegions.length} Earth-facing regions</div>
              </div>

              {/* With a region open, three panels: the disk (top left), the region
                  itself - close-up, figures and outlook - down the right, and the
                  region's history in the space under the disk, which used to sit
                  empty beside a long column. On a phone they stack in that order. */}
              <div className={`grid grid-cols-1 lg:grid-cols-12 gap-4 flex-grow ${selectedSunspotRegion ? 'lg:grid-rows-[auto_1fr]' : ''}`}>
                <div className="lg:col-span-7 lg:col-start-1 lg:row-start-1 rounded-lg border border-neutral-800 bg-black/80 p-3 min-h-0 flex flex-col justify-center">
                  <div
                    ref={overviewBoxRef}
                    className="relative aspect-square w-full max-w-[700px] max-h-[70vh] md:max-h-[680px] mx-auto cursor-zoom-in"
                    title={`${tooltipContent['active-sunspots']} (click for 4K)`}
                    onClick={() => {
                      if (!sunspotOverviewImage.url && !sunspotOverviewImage.loading) {
                        fetchImage(
                          resolveSdoImageUrl(sunspotImageryMode === 'intensity' ? SDO_HMI_IF_1024_URL : sunspotImageryMode === 'magnetogram' ? SDO_HMI_B_1024_URL : SDO_HMI_BC_1024_URL, forceDirectSdoRef.current),
                          sunspotImageryMode === 'intensity' ? setSdoHmiIf1024 : sunspotImageryMode === 'magnetogram' ? setSdoHmiB1024 : setSdoHmiBc1024,
                          false,
                          false,
                        );
                        return;
                      }
                      if (!spotIsLive && spotDisplayUrl) {
                        setViewerMedia({ url: spotDisplayUrl, type: 'image' });
                        return;
                      }
                      if (!sunspotOverviewImage4k.url) return;
                      if (!overviewGeometry) {
                        setViewerMedia({ url: sunspotOverviewImage4k.url, type: 'image' });
                        return;
                      }
                      setViewerMedia({
                        url: sunspotOverviewImage4k.url,
                        type: 'image_with_labels',
                        regions: regionInputs,
                        geometry: overviewGeometry,
                        imageNatural: { width: overviewGeometry.width, height: overviewGeometry.height },
                        atMs: Date.now(),
                      });
                    }}
                  >
                    {spotDisplayUrl && (
                      <img
                        src={spotDisplayUrl}
                        alt={spotIsLive ? 'SDO sunspot overview' : `SDO sunspot overview, ${new Date(spotFrameMs).toUTCString()}`}
                        className="w-full h-full object-contain rounded-lg"
                      />
                    )}
                    {(loadingSunspotRegions || sunspotOverviewImage.loading) && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center rounded-lg bg-black/60">
                        <svg className="animate-spin h-8 w-8 text-neutral-300" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                        </svg>
                        <p className="mt-2 text-sm text-neutral-300 italic">{sunspotOverviewImage.loading || loadingSunspotRegions}</p>
                      </div>
                    )}
                    {(!sunspotOverviewImage.url && !sunspotOverviewImage.loading) && (
                      <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/60 text-amber-200 text-sm">Failed to load - tap to retry</div>
                    )}

                    {/* The selected region's path across the disk. Under the
                        labels, so a track never crosses over a box. */}
                    {selectedRegionTrack && overviewBoxSize.width > 0 && (
                      <svg
                        className="absolute inset-0 w-full h-full pointer-events-none"
                        viewBox={`0 0 ${overviewBoxSize.width} ${overviewBoxSize.height}`}
                        aria-hidden="true"
                      >
                        {([['past', selectedRegionTrack.past, false],
                           ['future', selectedRegionTrack.future, true]] as const).map(([key, pts, dashed]) => (
                          pts.length >= 2 && (
                            <g key={key}>
                              <polyline
                                points={pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')}
                                fill="none" stroke="rgba(0,0,0,0.7)" strokeWidth={3.4}
                                strokeLinecap="round" strokeDasharray={dashed ? '5 5' : undefined}
                              />
                              <polyline
                                points={pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')}
                                fill="none" stroke="#fbbf24" strokeWidth={1.4}
                                strokeOpacity={dashed ? 0.65 : 0.9}
                                strokeLinecap="round" strokeDasharray={dashed ? '5 5' : undefined}
                              />
                            </g>
                          )
                        ))}
                      </svg>
                    )}

                    {showChOnSunspots && (
                      <CoronalHoleOverlay
                        holes={sunspotChHoles}
                        atMs={spotFrameMs}
                        natural={spotChNatural}
                        box={overviewBoxSize}
                        numberOf={chNumberOf}
                        diskOverride={spotChDiskFraction}
                        subdued
                      />
                    )}

                    <SunspotLabelOverlay
                      labels={laidOutSunspotLabels}
                      boxSize={overviewBoxSize}
                      selectedId={selectedSunspotRegion?.region}
                      onSelect={selectRegionById}
                      titleFor={regionTitle}
                      onHover={setHoveredRegionId}
                      idPrefix="hmi"
                    />

                    {/* Hover zoom. Sits on the opposite side of the disk from
                        the region, so the thing being magnified is never under
                        the card magnifying it. */}
                    {(() => {
                      if (!hoveredRegionId || !overviewBoxSize.width || !spotDisplayUrl) return null;
                      const hovered = laidOutSunspotLabels.find((l) => l.id === hoveredRegionId);
                      const region = regionById.get(hoveredRegionId);
                      if (!hovered || !region) return null;

                      const xPct = (hovered.label.anchorX / overviewBoxSize.width) * 100;
                      const yPct = (hovered.label.anchorY / overviewBoxSize.height) * 100;
                      // Deeper on the 4096px frame, which has the detail to
                      // support it; the 1024px frame stays at 6x, where it
                      // already starts to go blocky.
                      const sharp4k = spotIsLive ? sunspotOverviewImage4k.url : null;
                      const ZOOM = sharp4k ? 14 : 6;
                      const CARD = 168;
                      const onLeft = xPct > 50;

                      return (
                        <div
                          className="absolute z-20 pointer-events-none rounded-lg border border-neutral-700 bg-black/90 shadow-xl overflow-hidden"
                          style={{
                            width: CARD,
                            [onLeft ? 'left' : 'right']: 8,
                            top: Math.max(8, Math.min(overviewBoxSize.height - CARD - 34, hovered.label.anchorY - CARD / 2)),
                          } as React.CSSProperties}
                        >
                          <div className="relative overflow-hidden" style={{ width: CARD, height: CARD }}>
                            <img
                              src={sharp4k ?? spotDisplayUrl}
                              alt=""
                              className="absolute max-w-none"
                              style={{
                                width: `${ZOOM * 100}%`,
                                height: `${ZOOM * 100}%`,
                                left: `${50 - xPct * ZOOM}%`,
                                top: `${50 - yPct * ZOOM}%`,
                              }}
                            />
                            <div className="absolute inset-0 ring-1 ring-inset ring-white/10" />
                            {/* Crosshair on the region itself, dead centre. */}
                            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border border-amber-300/80" />
                          </div>
                          <div className="px-2 py-1 border-t border-neutral-800">
                            <div className="text-[10px] font-bold text-amber-300">AR {region.region}</div>
                            <div className="text-[9px] text-neutral-400">
                              {[region.magneticClass?.toUpperCase(), region.area ? `${region.area} MSH` : null]
                                .filter(Boolean).join(' \u00b7 ') || region.location}
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* History. The window buttons sit with the scrubber rather
                      than in the header, so the imagery buttons up there stay
                      about WHAT is shown and these about WHEN. */}
                  <div className="w-full max-w-[700px] mx-auto">
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {SPOT_WINDOW_OPTIONS.map((h) => (
                        <button
                          key={h}
                          type="button"
                          onClick={() => { setSpotPlaying(false); setSpotWindowHours(h); }}
                          className={`px-3 py-1 text-xs rounded transition-colors ${
                            spotWindowHours === h ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}
                        >{h < 48 ? `${h}h` : `${h / 24}d`}</button>
                      ))}
                      <span className="ml-auto text-[11px] text-neutral-500">
                        {spotArchive.length > 0
                          ? `${spotFrames.length} frames`
                          : spotArchiveLoading
                            ? 'Loading history...'
                            : 'No past frames for this view yet - try another'}
                      </span>
                    </div>
                    <FrameScrubber
                      count={spotFrames.length}
                      index={spotIndex}
                      onIndex={scrubSpotTo}
                      onAdvance={advanceSpotFrame}
                      playing={spotPlaying}
                      onPlaying={setSpotPlaying}
                      speed={spotSpeed}
                      onSpeed={setSpotSpeed}
                      caption={spotIsLive
                        ? 'Frame: latest'
                        : <>
                            Frame: {new Date(spotFrameMs).toLocaleString('en-NZ', {
                              timeZone: 'Pacific/Auckland', weekday: 'short', day: 'numeric', month: 'short',
                              hour: 'numeric', minute: '2-digit', hour12: true,
                            })}
                            {' · '}{spotPlacedFromHmi} of {spotRegionInputs.length} placed from HMI at this hour
                          </>}
                    />
                  </div>
                </div>

                <div className={`lg:col-span-5 lg:col-start-8 lg:row-start-1 ${selectedSunspotRegion ? 'lg:row-span-2' : ''} rounded-lg border border-neutral-800 bg-neutral-900/70 p-3 flex flex-col min-h-0 lg:min-h-[480px]`}>
                  {selectedSunspotRegion ? (
                    <>
                      <div className="flex items-start justify-between mb-3 gap-2">
                        <div>
                          <div className="text-lg text-amber-300 font-bold">AR {selectedSunspotRegion.region}</div>
                          <div className="text-xs text-neutral-400">{selectedSunspotRegion.location || 'Unknown location'}</div>
                        </div>
                        <button className="text-xs px-2 py-1 rounded bg-neutral-800 hover:bg-neutral-700" onClick={() => setSelectedSunspotRegion(null)}>Back to all sunspots</button>
                      </div>

                      <div className="flex gap-2 mb-3">
                        <button className="text-xs px-2 py-1 rounded bg-sky-700 hover:bg-sky-600" onClick={goToNextSunspot}>Next sunspot</button>
                        <span className="text-[11px] text-neutral-400 self-center">Swipe close-up to switch imagery</span>
                      </div>

                      {closeupLightbox && closeupView?.url && (
                        <div
                          className="fixed inset-0 z-[3000] bg-black/95 flex items-center justify-center cursor-zoom-out"
                          onClick={() => setCloseupLightbox(false)}
                        >
                          <div className="relative w-[90vw] h-[90vw] max-w-[90vh] max-h-[90vh] overflow-hidden rounded-lg">
                            <SunspotCloseupCanvas
                              url={closeupView.url}
                              xPercent={closeupView.xPercent}
                              yPercent={closeupView.yPercent}
                              fadeMs={closeupFadeMs}
                              alt={`AR ${selectedSunspotRegion?.region} fullscreen closeup`}
                              className="absolute inset-0 w-full h-full"
                            />
                          </div>
                          <div className="absolute top-4 right-4 text-white/60 text-sm">Click anywhere to close</div>
                          <div className="absolute bottom-4 text-white/60 text-sm">AR {selectedSunspotRegion?.region} · {selectedSunspotRegion?.location}</div>
                        </div>
                      )}

                      <div
                        className="rounded-md border border-neutral-800 bg-black/70 aspect-square w-full max-w-[320px] lg:max-w-none mx-auto overflow-hidden mb-3 cursor-zoom-in"
                        onClick={openSunspotCloseupInViewer}
                        onTouchStart={(event) => {
                          touchStartXRef.current = event.touches[0]?.clientX ?? null;
                        }}
                        onTouchEnd={(event) => {
                          const startX = touchStartXRef.current;
                          const endX = event.changedTouches[0]?.clientX ?? null;
                          touchStartXRef.current = null;
                          if (startX === null || endX === null) return;
                          const delta = endX - startX;
                          if (Math.abs(delta) < 40) return;
                          cycleSunspotImageryMode(delta < 0 ? 1 : -1);
                        }}
                      >
                        {selectedPreEmergence && !closeupView?.absent && (
                          <p className="text-[11px] text-neutral-400 mb-1.5 -mt-1">
                            Before AR {selectedSunspotRegion.region} existed. This is the patch of surface it emerged
                            from, followed as the Sun turned - scrub forward to watch it form.
                          </p>
                        )}
                        {closeupView?.absent ? (
                          <div className="w-full h-full flex items-center justify-center p-4 text-center text-xs text-neutral-500">
                            The site AR {selectedSunspotRegion.region} emerged from was still round the east limb
                            at this moment, so there is nothing to see of it yet.
                          </div>
                        ) : closeupView?.url ? (
                          <div className="relative w-full h-full overflow-hidden bg-black">
                            <SunspotCloseupCanvas
                              url={closeupView.url}
                              xPercent={closeupView.xPercent}
                              yPercent={closeupView.yPercent}
                              fadeMs={closeupFadeMs}
                              alt={`AR ${selectedSunspotRegion.region} closeup`}
                              className="absolute inset-0 w-full h-full"
                              onReady={() => setIsCloseupImageLoading(false)}
                            />
                            {isCloseupImageLoading && (
                              <div className="absolute inset-0 flex items-center justify-center bg-black/45">
                                <LoadingSpinner message="Loading close-up image..." />
                              </div>
                            )}
                          </div>
                        ) : sunspotOverviewImage4k.loading || !sunspotOverviewImage4k.url ? (
                          <div className="w-full h-full flex items-center justify-center">
                            <LoadingSpinner message="Loading close-up image..." />
                          </div>
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-xs text-neutral-500">Close-up unavailable</div>
                        )}
                      </div>

                      {spotFrames.length > 1 && (
                        <div className="mb-3 -mt-1">
                          <input
                            type="range"
                            min={0}
                            max={spotFrames.length - 1}
                            value={spotIndex}
                            onChange={(e) => { setSpotPlaying(false); scrubSpotTo(Number(e.target.value)); }}
                            className="w-full accent-sky-500"
                            aria-label="Scrub this region through time"
                          />
                          <div className="flex justify-between text-[10px] text-neutral-500">
                            <span>{spotWindowHours < 48 ? `${spotWindowHours}h ago` : `${spotWindowHours / 24}d ago`}</span>
                            <span className="text-neutral-400">
                              {spotIsLive ? 'Latest' : new Date(spotFrameMs).toLocaleString('en-NZ', {
                                timeZone: 'Pacific/Auckland', weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
                              })}
                            </span>
                            <span>now</span>
                          </div>
                        </div>
                      )}

                      <div className="space-y-1.5 text-xs">
                        <div className="flex justify-between"><span className="text-neutral-500">Magnetic Class</span><span className="text-neutral-100 font-semibold">{selectedSunspotRegion.magneticClass || ' - '}</span></div>
                        <div className="flex justify-between"><span className="text-neutral-500">Area</span><span className="text-neutral-100 font-semibold">{selectedSunspotRegion.area ? `${selectedSunspotRegion.area} MSH` : ' - '}</span></div>
                        <div className="flex justify-between"><span className="text-neutral-500">Spot Count</span><span className="text-neutral-100 font-semibold">{selectedSunspotRegion.spotCount ?? ' - '}{(() => {
                          // NOAA's day-on-day change for this region: more
                          // spots in a day is a region building, not decaying.
                          const change = spotChanges[String(selectedSunspotRegion.region).slice(-4)];
                          if (!change) return null;
                          return (
                            <span className={`ml-1.5 font-normal ${change.delta > 0 ? 'text-amber-300' : change.delta < 0 ? 'text-sky-300' : 'text-neutral-400'}`}>
                              ({change.delta > 0 ? '+' : ''}{change.delta} in 24h)
                            </span>
                          );
                        })()}</span></div>
                        <div className="flex justify-between"><span className="text-neutral-500">Trend</span><span className="text-neutral-100 font-semibold">{(() => {
                          // Area and spot count over the last day, from the
                          // sunspot-history worker; NOAA's own two files otherwise.
                          const rec = sunspotHistory?.[selectedSunspotRegion.region];
                          const t = rec ? regionTrend(rec) : null;
                          if (!t) return selectedSunspotRegion.trend;
                          const bits = [
                            t.areaDelta != null && t.areaDelta !== 0 ? `${t.areaDelta > 0 ? '+' : ''}${t.areaDelta} MSH` : null,
                            t.spotDelta != null && t.spotDelta !== 0 ? `${t.spotDelta > 0 ? '+' : ''}${t.spotDelta} spots` : null,
                          ].filter(Boolean);
                          return <>{t.label}{bits.length > 0 && <span className="ml-1.5 font-normal text-neutral-400">({bits.join(', ')} in 24h)</span>}</>;
                        })()}</span></div>
                        <div className="flex justify-between"><span className="text-neutral-500">M-flare probability</span><span className="text-orange-300 font-semibold">{selectedSunspotRegion.mFlareProbability != null ? `${selectedSunspotRegion.mFlareProbability}%` : ' - '}</span></div>
                        <div className="flex justify-between"><span className="text-neutral-500">X-flare probability</span><span className="text-red-300 font-semibold">{selectedSunspotRegion.xFlareProbability != null ? `${selectedSunspotRegion.xFlareProbability}%` : ' - '}</span></div>
                        <div className="flex justify-between"><span className="text-neutral-500">Proton probability</span><span className="text-fuchsia-300 font-semibold">{selectedSunspotRegion.protonProbability != null ? `${selectedSunspotRegion.protonProbability}%` : ' - '}</span></div>
                        {(() => {
                          const regionKey = String(selectedSunspotRegion.region).slice(-4);
                          const matched = flaresByRegion.get(regionKey) ?? [];
                          const mCount = matched.filter(f => f.classType?.toUpperCase().startsWith('M')).length;
                          const xCount = matched.filter(f => f.classType?.toUpperCase().startsWith('X')).length;
                          return (
                            <div className="flex justify-between">
                              <span className="text-neutral-500">7-day flare events</span>
                              <span className="text-neutral-100 font-semibold">
                                M <span className={mCount > 0 ? 'text-orange-300' : ''}>{mCount > 0 ? mCount : ' - '}</span>
                                {' · '}
                                X <span className={xCount > 0 ? 'text-red-300' : ''}>{xCount > 0 ? xCount : ' - '}</span>
                              </span>
                            </div>
                          );
                        })()}
                        <div className="flex justify-between gap-3"><span className="text-neutral-500">Previous activity</span><span className="text-neutral-100 font-semibold text-right max-w-[65%]">{selectedSunspotRegion.previousActivity || ' - '}</span></div>
                      </div>

                      {/* ── Where it is in its trip, and what that means ── */}
                      {selectedRegionInsight && (() => {
                        const { timing, risk } = selectedRegionInsight;
                        const levelColour = {
                          none: '#9aa2b1', low: '#44dd88', moderate: '#facc15',
                          high: '#fb923c', severe: '#ef4444',
                        }[risk.level];
                        const days = (n: number) => `${Math.abs(n).toFixed(1)} day${Math.abs(n) === 1 ? '' : 's'}`;

                        // A journey bar: east limb on the left, west on the right,
                        // with the Earth-facing stretch marked out in the middle.
                        const pos = ((timing.longitude + 90) / 180) * 100;

                        return (
                          <div className="mt-4 rounded-lg border border-neutral-800 bg-neutral-900/40 p-3">
                            <div className="text-[11px] uppercase tracking-widest text-neutral-500 mb-2">
                              Position and outlook
                            </div>

                            <div className="relative h-6 mb-1">
                              {/* The stretch where a CME from here could reach us:
                                  the same +-45 degrees the CME alert uses. */}
                              <div className="absolute inset-y-2 left-0 right-0 rounded bg-neutral-800" />
                              <div className="absolute inset-y-2 rounded bg-sky-500/25 border-x border-sky-500/40"
                                   style={{ left: '25%', right: '25%' }} />
                              <div
                                className="absolute top-0 -translate-x-1/2 flex flex-col items-center"
                                style={{ left: `${Math.max(0, Math.min(100, pos))}%` }}
                              >
                                <div className="w-2 h-2 rounded-full bg-amber-300 ring-2 ring-black" />
                                <div className="w-px h-3 bg-amber-300/70" />
                              </div>
                            </div>
                            <div className="flex justify-between text-[9px] text-neutral-600 mb-2.5">
                              <span>East limb</span><span>Faces Earth</span><span>West limb</span>
                            </div>

                            <div className="space-y-1.5 text-xs">
                              <div className="flex justify-between">
                                <span className="text-neutral-500">Facing Earth</span>
                                <span className="font-semibold text-right" style={{ color: levelColour }}>
                                  {timing.strikeZonePassed
                                    ? `Left ${days(timing.daysLeftInStrikeZone || 0)} ago`.replace('0.0 days', 'recently')
                                    : timing.inStrikeZone
                                      ? `Yes, for another ${days(timing.daysLeftInStrikeZone)}`
                                      : `In ${days(timing.daysToStrikeZone)}`}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-neutral-500">
                                  {timing.daysToCentralMeridian >= 0 ? 'Faces us most directly' : 'Passed the meridian'}
                                </span>
                                <span className="text-neutral-100 font-semibold">
                                  {timing.daysToCentralMeridian >= 0
                                    ? `in ${days(timing.daysToCentralMeridian)}`
                                    : `${days(timing.daysToCentralMeridian)} ago`}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-neutral-500">Rotates out of view</span>
                                <span className="text-neutral-100 font-semibold">
                                  {timing.daysToWestLimb > 0 ? `in ${days(timing.daysToWestLimb)}` : 'already has'}
                                </span>
                              </div>
                            </div>

                            {/* The chance figure, with its working shown. */}
                            <div className="mt-3 pt-2.5 border-t border-neutral-800">
                              <div className="flex items-center gap-2 mb-1">
                                <span className="text-xs font-semibold" style={{ color: levelColour }}>{risk.label}</span>
                                {risk.complexField && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/30">
                                    COMPLEX FIELD
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-neutral-400 leading-relaxed">{risk.note}</p>
                            </div>

                          </div>
                        );
                      })()}

                    </>
                  ) : (
                    <div className="flex-1 overflow-y-auto styled-scrollbar pr-1">
                      <div className="text-xs uppercase tracking-[0.2em] text-neutral-500 mb-2">Active Regions</div>
                      {displayedSunspotRegions.map((region) => {
                        const riskBand = getSunspotRiskBand(region);
                        return (
                          <button
                            key={`list-${region.region}-${region.location}`}
                            className="w-full text-left rounded-md border border-neutral-800 bg-neutral-950/70 p-2.5 mb-2 hover:bg-neutral-800/90 transition-colors"
                            onClick={() => setSelectedSunspotRegion(region)}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-semibold text-neutral-100">AR {region.region}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ color: riskBand.color, borderColor: `${riskBand.color}80`, backgroundColor: `${riskBand.color}20` }}>{riskBand.label}</span>
                            </div>
                            <div className="text-[11px] text-neutral-400 mt-1">{region.location || 'Unknown'} · {region.magneticClass || 'Unclassified'}</div>
                            {(() => {
                              const change = spotChanges[String(region.region).slice(-4)];
                              if (!change) return null;
                              return (
                                <div className="text-[11px] text-neutral-400 mt-0.5">
                                  {change.now} spots · <span className={change.delta > 0 ? 'text-amber-300' : change.delta < 0 ? 'text-sky-300' : 'text-neutral-400'}>
                                    {change.delta > 0 ? '+' : ''}{change.delta} in 24h
                                  </span>
                                </div>
                              );
                            })()}
                          </button>
                        );
                      })}
                      {!loadingSunspotRegions && displayedSunspotRegions.length === 0 && (
                        <div className="text-xs text-neutral-500 text-center py-8">No Earth-facing regions available right now.</div>
                      )}
                    </div>
                  )}
                </div>

                {/* ── The selected region's history, under the disk ── */}
                {selectedSunspotRegion && (
                  <div className="lg:col-span-7 lg:col-start-1 lg:row-start-2 self-start rounded-lg border border-neutral-800 bg-neutral-900/70 p-3">
                    <div className="text-[11px] uppercase tracking-widest text-neutral-500 mb-1">
                      AR {selectedSunspotRegion.region} over time
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5">
                      <div>
                        {selectedRegionInsight && (() => {
                          const { timing, growth, cmes, cmesInZone, history } = selectedRegionInsight;
                          return (
                            <>
                            {/* Growth, from the worker's daily snapshots. */}
                            <div className="mt-3 pt-2.5 border-t border-neutral-800">
                              <div className="flex justify-between items-baseline mb-1.5">
                                <span className="text-xs text-neutral-500">Growth</span>
                                <span className="text-xs font-semibold text-neutral-100">{growth.label}</span>
                              </div>
                              {history.length >= 2 ? (
                                <>
                                  <GrowthChart history={history} />
                                  <div className="flex justify-between text-[10px] text-neutral-500 mt-0.5">
                                    <span>{growth.days.toFixed(0)}d ago</span>
                                    <span>
                                      {growth.areaChange != null && (growth.areaChange > 0 ? '+' : '')}
                                      {growth.areaChange ?? ' - '} MSH
                                      {growth.spotChange != null && growth.spotChange !== 0
                                        && `, ${growth.spotChange > 0 ? '+' : ''}${growth.spotChange} spots`}
                                    </span>
                                    <span>now</span>
                                  </div>
                                  {growth.classChanged && (
                                    <p className="text-[10px] text-amber-300/80 mt-1">
                                      Magnetic class has changed over this window.
                                    </p>
                                  )}
                                </>
                              ) : (
                                <p className="text-[11px] text-neutral-500">
                                  Day-to-day history builds up from daily snapshots. Not enough days yet for this region.
                                </p>
                              )}
                            </div>

                            {/* What it has actually launched. */}
                            <div className="mt-3 pt-2.5 border-t border-neutral-800">
                              <div className="flex justify-between items-baseline">
                                <span className="text-xs text-neutral-500">CMEs launched</span>
                                <span className="text-xs font-semibold text-neutral-100">
                                  {cmes.length === 0 ? 'None in 7 days' : `${cmes.length} in 7 days`}
                                </span>
                              </div>
                              {cmes.length > 0 && (
                                <p className="text-[11px] text-neutral-400 leading-relaxed mt-1">
                                  {cmesInZone.length > 0
                                    ? `${cmesInZone.length} of them left while the region was aimed at Earth.`
                                    : 'None of them left while the region was aimed at Earth, so none were headed our way.'}
                                </p>
                              )}
                              {timing.strikeZonePassed && (
                                <p className="text-[11px] text-neutral-500 leading-relaxed mt-1">
                                  It has rotated past the Earth-facing window. Anything it launches now goes wide.
                                </p>
                              )}
                            </div>
                            </>
                          );
                        })()}
                        {/* ── Flares from NASA DONKI matched to this region ── */}
                        {(() => {
                          const regionKey = String(selectedSunspotRegion.region).slice(-4);
                          const matched = flaresByRegion.get(regionKey) ?? [];
                          return (
                            <div className="mt-3 pt-2.5 border-t border-neutral-800">
                              <div className="text-[11px] uppercase tracking-widest text-neutral-500 mb-1.5">
                                Flares from this region
                                <span className="ml-2 text-neutral-400 normal-case tracking-normal">
                                  ({matched.length} in last 7 days)
                                </span>
                              </div>
                              {matched.length === 0 ? (
                                <div className="text-xs text-neutral-600 italic">No flares recorded for AR {selectedSunspotRegion.region} in the last 7 days.</div>
                              ) : (
                                <div className="space-y-1 max-h-[160px] overflow-y-auto styled-scrollbar pr-1">
                                  {matched.map((flare, i) => {
                                    const colors = getColorForFlareClass(flare.classType);
                                    const peakDate = flare.peakTime ? new Date(flare.peakTime) : null;
                                    const peakStr = peakDate
                                      ? `${peakDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${peakDate.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })} UTC`
                                      : ' - ';
                                    return (
                                      <div
                                        key={flare.flrID ?? i}
                                        className="flex items-center justify-between rounded px-2 py-1 bg-neutral-900/60 border border-neutral-800"
                                      >
                                        <div className="flex items-center gap-2">
                                          <span
                                            className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${colors.text}`}
                                            style={{ backgroundColor: colors.background }}
                                          >
                                            {flare.classType}
                                          </span>
                                          {(flare as any).hasCME && (
                                            <span className="text-[10px] text-sky-400 border border-sky-700 rounded px-1">CME</span>
                                          )}
                                        </div>
                                        <span className="text-[11px] text-neutral-400">{peakStr}</span>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                      <div>
                        {/* Hourly, from the same instrument as the image. */}
                        {selectedRegionInsight && (
                          <RegionMagneticHistory
                            region={selectedSunspotRegion.region}
                            record={selectedRegionInsight.record}
                            markerMs={spotIsLive ? null : spotFrameMs}
                            windowHours={spotWindowHours}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="text-right text-xs text-neutral-500 mt-2">Last updated: {lastSunspotRegionsUpdate || 'N/A'}</div>
            </div>

            <CoronalHoleTracker
              onOpenModal={openModal}
              regions={regionInputs}
              onViewInVisualisation={onViewCoronalHolesInVisualization}
            />

            {!embed && (<>
            {/* IPS section removed entirely */}


            <div id="solar-flares-section" className="col-span-12 card bg-neutral-950/80 p-4 flex flex-col min-h-[400px]">
              <div className="flex justify-center items-center gap-2">
                <h2 className="text-xl font-semibold text-white text-center mb-4">Latest Solar Flares (Last 7 Days)</h2>
                <button onClick={() => openModal('solar-flares')} className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700" title="Information about Solar Flares.">?</button>
                {/* While NASA is down, beside the title - unless the list is
                    empty, when it sits where the flares would be. */}
                {!(flaresFailed && solarFlares.length === 0) && <div className="mb-4"><NasaOfflineBadge failed={flaresFailed} /></div>}
              </div>
              <div className="flex-grow overflow-y-auto max-h-96 styled-scrollbar pr-2">
                {loadingFlares ? (
                  <LoadingSpinner message={loadingFlares} />
                ) : flaresFailed && solarFlares.length === 0 ? (
                  <div className="flex justify-center items-center h-full py-10"><NasaOfflineBadge failed align="center" /></div>
                ) : solarFlares.length > 0 ? (
                  <ul className="space-y-2">
                    {solarFlares.map((flare: any) => {
                      const { background, text } = getColorForFlareClass(flare.classType);
                      const cmeHighlight = flare.hasCME ? 'border-sky-400 shadow-lg shadow-sky-500/10' : 'border-transparent';
                      // Where on the disk it went off. The X-rays arrive in
                      // eight minutes wherever it happened; the longitude is
                      // what decides whether anything it threw off comes here.
                      const zone = diskZoneFor(parseLongitude(flare.sourceLocation));
                      const zoneStyle = zone?.zone === 'earth strike zone'
                        ? 'bg-emerald-900/60 text-emerald-300 border border-emerald-700/60'
                        : 'bg-neutral-700/60 text-neutral-300 border border-neutral-600/60';
                      return (
                        <li key={flare.flrID} onClick={() => setSelectedFlare(flare)} className={`bg-neutral-800 p-2 rounded text-sm cursor-pointer transition-all hover:bg-neutral-700 border-2 ${cmeHighlight}`}>
                          <div className="flex justify-between items-center gap-2">
                            <span>
                              <strong className={`px-2 py-0.5 rounded ${text}`} style={{ backgroundColor: background }}>{flare.classType}</strong>
                              <span className="ml-2">at {formatNZTimestamp(flare.peakTime)}</span>
                            </span>
                            <span className="flex items-center gap-2 shrink-0">
                              {zone && (
                                <span className={`text-[11px] px-2 py-0.5 rounded ${zoneStyle}`} title={`${flare.sourceLocation} - ${zone.note}`}>
                                  {zone.label}
                                </span>
                              )}
                              {flare.hasCME && <span className="text-xs font-bold text-sky-400 animate-pulse">CME Event</span>}
                            </span>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <div className="flex items-center justify-center h-full">
                    <p className="text-center text-neutral-400 italic">No solar flares detected recently.</p>
                  </div>
                )}
              </div>
              <div className="text-right text-xs text-neutral-500 mt-2">Last updated: {lastFlaresUpdate || 'N/A'}</div>
            </div>

            <div id="coronagraph-section" className="col-span-12 card bg-neutral-950/80 p-4 min-h-[620px] flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-semibold text-white">Coronagraphy - Multi Source</h2>
                  <button onClick={() => openModal('coronagraphy')} className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700" title="Information about Coronagraphy.">?</button>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {CORONAGRAPH_SOURCES.map((src) => (
                    <button
                      key={src.key}
                      onClick={() => setCoronagraphSource(src.key)}
                      className={`px-3 py-1 text-xs rounded transition-colors ${coronagraphSource === src.key ? 'bg-sky-600 text-white' : 'bg-neutral-700 hover:bg-neutral-600'}`}
                    >
                      {src.label}
                    </button>
                  ))}
                </div>
              </div>

              {coronagraphSource === 'stereo_cor2' && (
                <div className="mb-3 px-3 py-2 rounded border border-violet-700/40 bg-violet-900/20 text-xs text-violet-200">
                  {stereoAlignmentLabel}
                </div>
              )}

              {/* Controls row: time window + mobile diff toggle + source label */}
              <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
                <div className="flex flex-wrap items-center gap-3">
                  <ImageryTimeRangeButtons selected={coronagraphFrameWindowHours} onSelect={setCoronagraphFrameWindowHours} />
                  <label className="lg:hidden flex items-center gap-3 cursor-pointer select-none">
                    <div className="relative">
                      <input type="checkbox" className="sr-only" checked={coronagraphDifference} onChange={(e) => setCoronagraphDifference(e.target.checked)} />
                      <div className={`block w-10 h-6 rounded-full transition-colors ${coronagraphDifference ? 'bg-sky-600' : 'bg-neutral-600'}`} />
                      <div className={`dot absolute left-1 top-1 bg-white w-4 h-4 rounded-full transition-transform ${coronagraphDifference ? 'translate-x-full' : ''}`} />
                    </div>
                    <span className="text-sm font-medium text-neutral-300">Difference imagery</span>
                  </label>
                </div>
                <span className="text-xs text-neutral-500">{coronagraphSourceState?.label ?? ' - '} · {coronagraphFrames.length} frame(s)</span>
              </div>
              {coronagraphStalenessNotice && (
                <div className="mb-2 px-3 py-2 rounded border border-amber-700/50 bg-amber-900/20 text-xs text-amber-200">
                  {coronagraphStalenessNotice}
                </div>
              )}

              <div className="flex flex-col lg:flex-row gap-3 flex-grow">
                {/* Raw panel */}
                <div className={`flex-1 flex flex-col min-h-[220px] sm:min-h-[260px] ${coronagraphDifference ? 'hidden lg:flex' : 'flex'}`}>
                  <div className="hidden lg:block text-xs text-center text-neutral-500 mb-1 font-medium tracking-wide uppercase">Raw</div>
                  <div className="flex-1 rounded-lg border border-neutral-800 bg-black overflow-hidden relative">
                    {coronagraphLoading && !activeCoronagraphUrl && <LoadingSpinner message={coronagraphLoading} />}
                    {!coronagraphLoading && !activeCoronagraphUrl && (
                      <div className="w-full h-full flex items-center justify-center text-neutral-400 italic">No coronagraph imagery available.</div>
                    )}
                    {activeCoronagraphUrl && (
                      <div className="w-full h-full relative cursor-pointer" onClick={() => setViewerMedia({ url: activeCoronagraphUrl, type: 'image' })}>
                        <img src={activeCoronagraphUrl} alt="Coronagraph frame" className="w-full h-full object-contain" />
                      </div>
                    )}
                  </div>
                </div>

                {/* Diff panel */}
                <div className={`flex-1 flex flex-col min-h-[220px] sm:min-h-[260px] ${coronagraphDifference ? 'flex' : 'hidden lg:flex'}`}>
                  <div className="hidden lg:block text-xs text-center text-neutral-500 mb-1 font-medium tracking-wide uppercase">Difference</div>
                  <div className="flex-1 rounded-lg border border-neutral-800 bg-black overflow-hidden relative">
                    {coronagraphLoading && !activeCoronagraphUrl && <LoadingSpinner message={coronagraphLoading} />}
                    {!coronagraphLoading && !activeCoronagraphUrl && (
                      <div className="w-full h-full flex items-center justify-center text-neutral-400 italic">No coronagraph imagery available.</div>
                    )}
                    {activeCoronagraphUrl && (
                      <div className="w-full h-full relative cursor-pointer" onClick={() => setViewerMedia({ url: activeCoronagraphUrl, type: 'image' })}>
                        <canvas ref={coronagraphCanvasRef} className="w-full h-full object-contain" />
                        {!previousCoronagraphUrl && (
                          <div className="absolute inset-0 flex items-center justify-center text-xs text-neutral-400 bg-black/40">Need at least 2 frames for difference view.</div>
                        )}
                      </div>
                    )}
                    {coronagraphFrameLoading && activeCoronagraphUrl && (
                      <div className="absolute inset-0 z-10 flex items-center justify-center text-xs text-neutral-200 bg-black/45">Loading selected frame…</div>
                    )}
                  </div>
                </div>
              </div>

              {/* Diff legend */}
              <div className={`mt-2 rounded border border-neutral-700/70 bg-neutral-900/70 px-3 py-2 ${coronagraphDifference ? 'block' : 'hidden lg:block'}`}>
                <div className="text-[11px] text-neutral-300 mb-1">Difference intensity (colour guide)</div>
                <div className="mt-2 h-3 w-full rounded" style={{ background: DIFF_LEGEND_GRADIENT }} />
                <div className="mt-1 flex justify-between text-[10px] text-neutral-400">
                  <span>None / very low</span>
                  <span>Low</span>
                  <span>Moderate</span>
                  <span>High</span>
                  <span>Extreme</span>
                </div>
              </div>

              <div className="mt-3 space-y-2 flex-shrink-0">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={goToPreviousCoronagraphFrame}
                    disabled={!canStepCoronagraphFrames}
                    className="px-3 py-1.5 text-xs rounded bg-neutral-700 hover:bg-neutral-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Previous frame"
                  >
                    ◀ Prev
                  </button>
                  <button
                    onClick={() => setCoronagraphPlaying((prev) => !prev)}
                    disabled={!canStepCoronagraphFrames}
                    className="px-3 py-1.5 text-xs rounded bg-sky-700 hover:bg-sky-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                    title={coronagraphPlaying ? 'Pause' : 'Play'}
                  >
                    {coronagraphPlaying ? '⏸ Pause' : '▶ Play'}
                  </button>
                  <button
                    onClick={goToNextCoronagraphFrame}
                    disabled={!canStepCoronagraphFrames}
                    className="px-3 py-1.5 text-xs rounded bg-neutral-700 hover:bg-neutral-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    title="Next frame"
                  >
                    Next ▶
                  </button>
                  <button
                    onClick={downloadCoronagraphFrame}
                    disabled={!activeCoronagraphUrl}
                    className="px-3 py-1.5 text-xs rounded bg-emerald-700 hover:bg-emerald-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                    title="Download current frame"
                  >
                    ⬇ Download frame
                  </button>
                  <div className="relative">
                    <button
                      onClick={() => setCoronagraphGifPrompt(p => !p)}
                      disabled={coronagraphFrames.length < 2 || !!coronagraphGifProgress}
                      className="px-3 py-1.5 text-xs rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold transition-colors"
                      title="Download animation as GIF"
                    >
                      {coronagraphGifProgress ? `Encoding ${coronagraphGifProgress.done}/${coronagraphGifProgress.total}` : 'Download GIF'}
                    </button>
                    {coronagraphGifPrompt && !coronagraphGifProgress && (
                      <div className="absolute bottom-full left-0 mb-1 bg-neutral-900 border border-neutral-700 rounded-lg shadow-xl p-2 z-50 min-w-[160px]">
                        <p className="text-[10px] text-neutral-400 px-2 mb-1">Choose imagery type</p>
                        <button onClick={() => doCoronagraphGifDownload(true)} className="w-full text-left px-3 py-1.5 text-xs rounded hover:bg-neutral-700/60 text-neutral-100 transition-colors">Difference imagery</button>
                        <button onClick={() => doCoronagraphGifDownload(false)} className="w-full text-left px-3 py-1.5 text-xs rounded hover:bg-sky-700/50 text-sky-200 transition-colors">Normal imagery</button>
                      </div>
                    )}
                  </div>
                  <label className="ml-auto flex items-center gap-2 text-xs text-neutral-300">
                    Speed
                    <select
                      value={coronagraphPlaybackSpeed}
                      onChange={(e) => setCoronagraphPlaybackSpeed(Number(e.target.value) as PlaybackSpeedOption)}
                      className="rounded bg-neutral-800 border border-neutral-700 px-2 py-1 text-xs text-neutral-200"
                      title="Playback speed"
                    >
                      {PLAYBACK_SPEED_OPTIONS.map((speed) => (
                        <option key={`coronagraph-speed-${speed}`} value={speed}>
                          {speed}x
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, coronagraphFrames.length - 1)}
                  value={clampedCoronagraphIndex}
                  onChange={(e) => {
                    setCoronagraphPlaying(false);
                    setCoronagraphIndex(Number(e.target.value));
                  }}
                  className="w-full accent-sky-500"
                />
                <div className="mt-1 text-xs text-neutral-500 text-right">
                  {activeCoronagraphFrame ? `Frame: ${formatNZTimestamp(activeCoronagraphFrame.ts)} · fetched ${activeCoronagraphFrame.fetched_at ? formatNZTimestamp(activeCoronagraphFrame.fetched_at) : ' - '}` : 'No frame selected'}
                </div>
                <div className="text-[11px] text-neutral-500 leading-relaxed">
                  Imagery credits: NOAA SWPC (GOES-19 CCOR-1, SWFO-L1 CCOR-2), NASA/ESA SOHO LASCO (C2/C3), and NASA STEREO-A SECCHI (COR2). Difference imagery processing and visualization by TNR Protography.
                </div>
              </div>
            </div>

            <div className="col-span-12 card bg-neutral-950/80 p-4 h-[500px] flex flex-col">
              <div className="flex justify-center items-center gap-2">
                <h2 className="text-xl font-semibold text-white mb-2">GOES Proton Flux ({'>'}=10 MeV)</h2>
                <button onClick={() => openModal('proton-flux')} className="p-1 rounded-full text-neutral-400 hover:bg-neutral-700" title="Information about Proton Flux.">?</button>
              </div>
              <TimeRangeButtons onSelect={setProtonTimeRange} selected={protonTimeRange} />
              <div className="flex-grow relative mt-2" title={tooltipContent['proton-flux']}>
                {protonChartData.datasets[0]?.data.length > 0 ? <Line data={protonChartData} options={protonChartOptions} /> : <LoadingSpinner message={loadingProton} />}
              </div>
              <div className="text-right text-xs text-neutral-500 mt-2">Last updated: {lastProtonUpdate || 'N/A'}</div>
            </div>

            </>)}
          </main>

          {!embed && (
          <footer className="page-footer mt-10 pt-8 border-t border-neutral-700 text-center text-neutral-400 text-sm">
            <h3 className="text-lg font-semibold text-neutral-200 mb-4">About This Dashboard</h3>
            <p className="max-w-3xl mx-auto leading-relaxed">This dashboard provides real-time information on solar X-ray flux, proton flux, solar flares, and related space weather phenomena. Data is sourced directly from official NASA and NOAA APIs.</p>
            <p className="max-w-3xl mx-auto leading-relaxed mt-4"><strong>Disclaimer:</strong> Solar activity can be highly unpredictable. While this dashboard provides the latest available data, interpretations are for informational purposes only.</p>
            <div className="mt-6"><button onClick={() => setIsFaqOpen(true)} className="flex items-center gap-2 mx-auto px-4 py-2 bg-neutral-800/80 border border-neutral-700/60 rounded-lg text-neutral-300 hover:bg-neutral-700/90 transition-colors"><svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg><span>Frequently Asked Questions</span></button></div>
            <div className="mt-4 flex justify-center"><a href="https://www.facebook.com/spot.the.aurora" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 px-4 py-2 bg-[#1877F2]/10 border border-[#1877F2]/25 rounded-lg text-neutral-300 hover:bg-[#1877F2]/20 transition-colors"><svg className="w-5 h-5 text-[#1877F2]" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg><span>Like us on Facebook</span></a></div>
            <div className="mt-8 text-xs text-neutral-500">
              <p>Data provided by <a href="https://www.swpc.noaa.gov/" target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">NOAA SWPC</a> & <a href="https://api.nasa.gov/" target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">NASA</a></p>
              <p className="mt-2">Visualization and Development by <a href="https://www.tnrprotography.co.nz" target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">TNR Protography</a></p>
            </div>
          </footer>
          )}
          <FaqModal isOpen={isFaqOpen} onClose={() => setIsFaqOpen(false)} />
        </div>
      </div>

      {/* Flare Modal */}
      <InfoModal
        isOpen={!!selectedFlare}
        onClose={() => setSelectedFlare(null)}
        title={`Flare Details: ${selectedFlare?.flrID || ''}`}
        content={
          selectedFlare && (
            <div className="space-y-2">
              <p><strong>Class:</strong> {selectedFlare.classType}</p>
              <p><strong>Begin Time (NZT):</strong> {formatNZTimestamp(selectedFlare.startTime)}</p>
              <p><strong>Peak Time (NZT):</strong> {formatNZTimestamp(selectedFlare.peakTime)}</p>
              <p><strong>End Time (NZT):</strong> {formatNZTimestamp(selectedFlare.endTime)}</p>
              <p><strong>Source Location:</strong> {selectedFlare.sourceLocation}</p>
              <p><strong>Active Region:</strong> {(() => {
                if (!selectedFlare.activeRegionNum) return 'N/A';
                const displayNum = String(selectedFlare.activeRegionNum).slice(-4);
                const matchedRegion = activeSunspotRegions.find(
                  r => String(r.region).slice(-4) === displayNum
                );
                if (!matchedRegion) return `AR ${displayNum}`;
                return (
                  <button
                    className="text-amber-300 hover:text-amber-200 underline underline-offset-2 font-semibold transition-colors"
                    title={`Jump to AR ${displayNum} in Active Sunspot Tracker`}
                    onClick={() => {
                      setSelectedFlare(null);
                      setSelectedSunspotRegion(matchedRegion);
                      setTimeout(() => {
                        document.getElementById('active-sunspots-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }, 50);
                    }}
                  >
                    AR {displayNum} ↑
                  </button>
                );
              })()}</p>
              <p><strong>CME Associated:</strong> {(selectedFlare as any).hasCME ? 'Yes' : 'No'}</p>
              <p><a href={selectedFlare.link} target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">View on NASA DONKI</a></p>
              {(selectedFlare as any).hasCME && selectedFlare.linkedEvents?.find((e: any) => e.activityID.includes('CME')) && (() => {
                const linkedCME = selectedFlare.linkedEvents!.find((e: any) => e.activityID.includes('CME'))!;
                const cmeId = linkedCME.activityID;
                return (
                  <button
                    onClick={() => {
                      onViewCMEInVisualization(cmeId);
                      setSelectedFlare(null);
                    }}
                    className="mt-4 w-full px-4 py-2 bg-sky-600 text-white rounded-md text-sm font-semibold hover:bg-sky-500 transition-colors flex items-center justify-center gap-2"
                  >
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/></svg>
                    View CME in Visualization
                    <span className="text-indigo-300 text-xs font-normal opacity-80 truncate max-w-[160px]">{cmeId.replace(/^.*?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-CME-\d+)$/, '$1')}</span>
                  </button>
                );
              })()}
            </div>
          )
        }
      />

      {/* General Info Modal */}
      {modalState && (
        <InfoModal
          isOpen={modalState.isOpen}
          onClose={closeModal}
          title={modalState.title}
          content={modalState.content}
        />
      )}
    </div>
  );
};

export default SolarActivityDashboard;
// --- END OF FILE src/components/SolarActivityDashboard.tsx ---