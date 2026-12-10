# Spot The Aurora — marketing site

A standalone static marketing site that explains and sells the Spot The Aurora app.
It does **not** touch the app in `basic---to-go-live-nasa-cme-modeler/` — it only
describes it.

Plain HTML + one CSS file. No build step, no dependencies, no JavaScript framework.
Edit the HTML directly.

## Pages

| File | Purpose |
|---|---|
| `index.html` | Home — hero, proof, the problem with Kp, the three world-firsts, the Sun→ground chain, alerts, audiences, devices, support |
| `features.html` | Every feature, page by page, plus the full alert table |
| `how-it-works.html` | The science — score inputs, location adjustment, substorms, moon gating, alert geometry, and honest limitations |
| `data.html` | Every data source with refresh rates |
| `faq.html` | Frequently asked questions |
| `about.html` | The story, the numbers, and the tip jar |
| `changelog.html` | Every release, newest first |
| `404.html` | Not-found page |
| `assets/site.css` | The entire stylesheet |

## Deploying to Cloudflare Pages

1. Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git.
2. Pick this repository.
3. **Build command:** leave empty. **Build output directory:** `marketing-site`
4. Add your custom domain.

`_headers` sets caching and basic security headers; Pages picks it up automatically.

## Before it goes live

### 1. Set the domain

The site currently assumes `https://about.spottheaurora.co.nz`. If you use a different
domain, find-and-replace it across all files:

```bash
cd marketing-site
grep -rl 'about.spottheaurora.co.nz' . | xargs sed -i 's|about\.spottheaurora\.co\.nz|YOUR-DOMAIN.co.nz|g'
```

This affects canonical tags, Open Graph URLs, `robots.txt` and `sitemap.xml`.

### 2. Add the screenshots

Every image slot is a placeholder box showing the filename it wants and what should be
in it. Drop the real file into `assets/screenshots/` and replace the placeholder block:

```html
<!-- from -->
<div class="shot"><div class="shot-ph">
  <span class="k">hero-forecast-dashboard.png</span>
  <span class="d">...</span>
</div></div>

<!-- to -->
<div class="shot">
  <img src="/assets/screenshots/hero-forecast-dashboard.png" alt="Spot The Aurora forecast dashboard" width="1600" height="1000">
</div>
```

Screenshots wanted, in priority order:

| Filename | Page | What it should show |
|---|---|---|
| `hero-forecast-dashboard.png` | index | Forecast page, Simple View — big score, status sentence, Now/15/30/60 slots. Landscape. Best on a night with a decent score. |
| `cme-3d-heliosphere.png` | index | The 3D CME scene — Sun, Earth, a CME in flight, timeline visible |
| `coronal-hole-detection.png` | index | SUVI disk with a detected coronal hole outlined, and/or the Parker spiral arms |
| `magnetotail-visualisation.png` | index | The Magnetotail scene mid-substorm. A short screen recording would be even better. |
| `phone-notification.png` | index | Phone screenshot of a real visibility alert on the lock screen. Portrait. |
| `devices-responsive.png` | index | Phone + tablet + desktop side by side |
| `forecast-simple-view.png` | features | Simple View close-up |
| `forecast-advanced-view.png` | features | Advanced View — gauge row plus a chart |
| `solar-activity-page.png` | features | X-ray flux with a flare marked, or the sunspot tracker |
| `cme-3d-wide.png` | features | Full-width 3D scene with the controls panel visible |
| `substorm-panel.png` | how-it-works | Substorm panel showing status and P30/P60 |
| `moon-arc-chart.png` | how-it-works | Moon arc chart with illumination and rise/set |
| `tnr-aurora-photo.jpg` | about | Your best aurora photograph. This is the emotional anchor of the page. |

Keep images under ~400 KB each (WebP is ideal) so the pages stay fast.

### 3. Check the professional-praise wording

`index.html` and `about.html` say the visualisations have drawn praise from NOAA SWPC
directors, MetService and space weather researchers, with a disclaimer that the project
is not affiliated with or endorsed by them. If you'd rather name people, quote them
directly, or soften it, that text is in the "Who's using it" section of `index.html`
and the stats note in `about.html`.

### 4. Analytics (optional)

If you want GA on this site too, paste the same gtag snippet used in the app's
`index.html` into the `<head>` of each page.

## Design system

**Emission lines.** Deep-space navy, and colour taken from the subject's own
light rather than a brand accent. The visibility tiers use the lines
literally: naked eye green, phone red, long exposure violet.

| Token | Value | Source |
|---|---|---|
| `--o557` | `#6dffb0` | Oxygen 557.7 nm, the green your eye sees. Primary action. |
| `--o630` | `#ff5c7a` | Oxygen 630 nm, the red a camera finds. Phone tier. |
| `--n428` | `#a08cff` | Nitrogen 427.8 nm, violet fringe. Long exposure tier. |
| `--he304` | `#ff8a3d` | SDO 304 A, the chromosphere. Solar content. |
| `--fe171` | `#f5c451` | SDO 171 A, the corona. CMEs. |
| `--void` / `--panel` / `--hair` | `#060912` / `#0f1628` / `#1f2a44` | Page, surfaces, rules |
| `--ink` / `--text` / `--muted` | `#eef2ff` / `#c4cbe0` / `#8e97b6` | Headings, body, secondary |

**Type**: Montserrat (variable, headings, buttons) and Fira Sans (text), both
self-hosted from `public/assets/fonts/` with their OFL licences.

**Components**: `.readout` (the live forecast, one `.rd-row` per slot with a
`data-tier`), `.spectrum` (the 380 to 700 nm strip with the three auroral lines
at their true positions, under section heads), `.distance` with `.leg` rows
(Sun to sky journey line), `.reasons`, `.tracks`, `.board` for raised panels.
Wrap one heading word in `<em class="l557">` (or `l630`, `l428`, `l304`,
`l171`) to give it a line colour. No labels above headings.

**Motion**: one moment. The readout's bars grow in when the live forecast
arrives. Off under reduced motion.

## Build

This is no longer a plain static folder. It is a Vite build, because the site
**imports the app's real components** rather than reimplementing them.

```bash
cd marketing-site
npm install
npm run build      # -> marketing-site/dist
npm run dev        # local dev server
```

### Cloudflare Pages settings, these changed

| Setting | Value |
|---|---|
| Root directory | `marketing-site` |
| Build command | `npm install && npm run build` |
| Build output directory | `dist` |

The old settings (no build command, output `marketing-site`) will now publish
raw source and the embeds will not work.

`vite.config.ts` aliases `@app` to `../basic---to-go-live-nasa-cme-modeler`.
That path is outside the Pages root directory but inside the repo, which is
fine because Cloudflare clones the whole repository.

Anything in `public/` is copied to `dist` verbatim: `robots.txt`,
`sitemap.xml`, `_headers`, and `assets/screenshots/`.

## Live elements

### The app's real components, embedded

`src/embeds.tsx` mounts the **app's own components**, imported from the app
source next door. There is one implementation of each model in this repository,
not a copy that can drift.

| Mount point | What it renders | Imported from |
|---|---|---|
| `<div data-app-embed="cme">` | The 3D heliosphere with the current NASA CME catalogue | `@app/components/SimulationCanvas` |
| `<div data-app-embed="coronalhole">` | Same scene with coronal holes and their Parker spiral streams | `SimulationCanvas` + `@app/hooks/useCoronalHoles` |
| `<div data-app-embed="magnetotail">` | The magnetotail scene | `@app/components/MagnetotailStatus` |
| `<div data-app-embed="forecast">` | The five slot visibility forecast | `@app/hooks/useForecastData` |

The scenes loop with no controls: 3 days of history, 4 days ahead, 5x speed.

The scenes use the app's own **behind Earth, looking at the Sun** camera
(`ViewMode.SIDE` + `FocusTarget.EARTH`, the `Sun -> Earth -> Camera` branch of
`moveCamera`). That effect only runs when `activeView` or `focusTarget` change,
and on mount the camera does not exist yet, so the focus is applied from
`onCameraReady` rather than on a timer.

`functions/api/proxy/image.js` is a Pages Function mirroring the app worker's
image proxy, including its host allow list. The coronal hole detector fetches
the SUVI image same-origin so `getImageData()` can read it; without this the
request 404s on this domain.

`useForecastData` **does not fetch on its own.** In the app,
`ForecastDashboard` calls `fetchAllData(true, getGaugeStyle)` in an effect and
re-runs it on a ticker. Nothing here was doing that, so the hook sat at
`isLoading` forever and both the forecast and the magnetotail stayed on their
loading messages. A single hidden `ForecastProvider` now runs the hook, calls
`fetchAllData` on mount and every 60 seconds, and publishes to both embeds, so
the page makes one set of requests rather than one per embed.

Earth's textures (day, normal, specular, clouds), the atmosphere glow and the
**auroral oval shader** are all built into `SimulationCanvas` and need no props.
The oval has a faint base opacity and brightens through its own uniforms when a
CME reaches Earth, scaled by impact speed (`speedToLatBoundaryDeg` and
`speedToIntensity`). The scene is given the live `bzSouth` and
`measuredWindSpeedKms` from the shared forecast data, so the Bz indicator and the
drag model match the app rather than sitting on defaults.

**Two things this required, both worth knowing about.**

*Tailwind.* The app's components are written with Tailwind classes. Without it
the scene wrapper (`w-full h-full`) collapsed to zero height and the canvas
rendered nothing. `tailwind.config.cjs` scans the app's components and **has
preflight disabled**, so only utilities are emitted and Tailwind's base reset
cannot fight `assets/site.css`.

*A Three.js load race.* `SimulationCanvas` loads Three, OrbitControls and GSAP
itself, and its `loadScript` resolves as soon as a `<script>` with that src is
in the DOM, whether or not it has finished loading. The app only ever mounts one
scene, so it never hits this. This page mounts two: the second saw the first's
`three.min.js` tag, resolved immediately, and injected OrbitControls before
`THREE` existed, leaving both canvases blank. `embeds.tsx` now loads those three
files once, strictly in order, before mounting any scene. Scenes are also
lazy-mounted on scroll so two WebGL contexts do not start up together.

The forecast slot derivation is the one piece of app logic duplicated here
(`ForecastEmbed`), copied from `ForecastDashboard.tsx`'s `simpleTimelineSlots`,
because that logic lives inline in a component that also renders the whole
dashboard. It now runs on the app's real `useForecastData` output, so the inputs
are identical. If you are happy for the app to be touched, extracting that block
into a shared module would remove the duplication entirely.

## Change log

`changelog.html` uses one template per release, and new entries must match it:

```html
<article class="release" id="v1-7">
  <div class="release-head">
    <span class="release-ver">v1.7</span>
    <span class="release-tag">Latest</span>   <!-- newest release only -->
    <span class="release-date">1 May 2026</span>
  </div>
  <h2>Short title, sentence case</h2>
  <p>One or two lines on what the release was about.</p>
  <h3>New</h3>      <ul class="list">...</ul>
  <h3>Improved</h3> <ul class="list">...</ul>
  <h3>Fixed</h3>    <ul class="list">...</ul>
</article>
```

Each release is wrapped in its own `<section class="release-band">` (add `alt`
to every second one for the alternating background) so entries read as separate
blocks rather than running together.

Newest first, `Latest` tag moves to the new entry, and only include the
subsections that apply. Each bullet leads with a bold noun phrase, then a plain
sentence. Voice rules below apply here too.

## Notifications

Push notifications are **not mentioned anywhere on this site**, by request.
That covers alert categories, the alert geometry, moon-adjusted alert
thresholds, per-person alerts and the "turn the alerts on" call to action, all
of which were removed. If they come back, the relevant sections were on
`index.html`, `features.html` (`#alerts`), `how-it-works.html` (`#alerts`) and
`faq.html`, and are in the git history.

## Voice rules

The copy follows Dean's voice guide. If you edit or add anything, keep to these:

- **No em dashes.** Use commas, full stops, or restructure the sentence.
- **No emojis.** Card accents are CSS gradient bars (`.card .icon`), not glyphs.
- **One exclamation mark per page, maximum.** Currently zero.
- Story first, photo second. Lead with what happened, not what the screenshot shows.
- Understate. State the achievement plainly, then undercut it.
- Name places specifically: Greymouth, the Coast, Oban, Twizel, Rapahoe.
- Avoid: blessed, grateful, humbled, epic, content, check out, don't forget to follow,
  and marketing speak generally.

A checker for the mechanical rules:

```bash
cd marketing-site
grep -l 'mdash\|—' *.html          # should return nothing
grep -o '!' *.html | sort | uniq -c  # one per page at most
```

## Figures used on the site

These are stated as fact and should be refreshed periodically:

- 80,000+ users and 466,000 views — Google Analytics, Feb–Sep 2026
- 4m 07s average engagement time per active user — same period
- ~14,000 unique visitors / 347,000 requests in 30 days — Cloudflare, Aug 19 – Sep 18 2026
- 60-second refresh, 10 alert categories, 7 live cameras — verified against the app source

Everything else on the site was written from the app's own source code and in-app
technical documentation.
