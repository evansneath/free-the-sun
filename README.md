# Free The Sun

An open-source, 100% client-side **home solar & battery sizing, tariff simulation, and financial analysis** web application built for homeowners and energy engineers.

**Live App:** https://evansneath.github.io/free-the-sun/  
**Docs:** [Changelog](./CHANGELOG.md) · [Roadmap / TODO](./TODO.md) · [License (AGPL-3.0)](./LICENSE) · [Attribution Notice](./NOTICE)

![Free The Sun simulated 24-hour solar generation, household load, utility tariff window, and battery charge/discharge chart](./docs/screenshots/simulated-day.png)

---

## Overview

Free The Sun runs entirely in the browser with no backend server and no mandatory API keys. Users model their household load habits (including multi-EV charging fleets), draw roof planes on satellite imagery, select any utility across all 50 US states + DC (or define custom tariffs), and evaluate Solar-Only vs. Solar + Battery economics across 8,760 hourly weather timesteps.

### Core Capabilities
- **8,760-Hour Physics & Weather Simulation:** Uses 3-year historical Open-Meteo ERA5/IFS hourly archive data (aligned to local IANA timezone & DST) to model Plane-of-Array (POA) irradiance, Hay-Davies diffuse sky, ASHRAE glass reflection, Faiman wind-cooled cell temperature, and tilt-dependent rooftop snow shedding.
- **Satellite Roof Mapping & Panel Packing:** Free high-resolution Esri World Imagery + Leaflet polygon drawing (with optional Google Maps JS API support), concave-safe physical panel packing, setback enforcement, and directional shade-aware placement.
- **Nationwide Utility & Tariff Engine (All 50 US States + DC):** Includes 154 pre-configured utility providers (229 rate plans, including 122 seasonal Summer/Winter schedules) covering flat, seasonal, 2- and 3-period Time-of-Use (TOU) with Super Off-Peak windows, inclining/declining block tiers, seasonal peak demand charges & split windows, 6-holiday US TOU exemptions, 1:1 net metering, dollar credit banks, **Net Billing (NEM 3.0 + Non-Bypassable Charges)**, **Zero-Export**, and **Standalone Off-Grid** multi-day winter storm autonomy—plus an interactive Rate Plan Manager with season-month/demand editing and JSON import/export.
- **Household, EV Fleet & Outage Backup Modeling:** Derives 24-hour weekday/weekend load curves from home size, HVAC (including dual-fuel heat pumps), appliances, humidity equipment, and up to 6 configurable EVs (commute distance, efficiency, overhead, charger kW, winter range loss, and start-hour staggering), paired with breakeven-first sizing and optional load-shed **backup runtime (hours)** or **fixed-kWh** battery reserve targets.
- **25-Year Financial, Opportunity-Cost & Built-In Glossary UX:** Models panel degradation, battery fade & mid-life pack swaps, utility inflation, tax credits, flat rebates, Virtual Power Plant (VPP) credits, **Cash vs. Solar Loan** amortization (including dealer fee gross-up & Month-18 incentive re-amortization), retained-cash compound investment returns (**NPV** & break-even return), and **P10–P90** sensitivity bands—with inline interactive glossary definitions (`TMY`, `Azimuth`, `P10–P90`, `NPV`, `NEM`, `NBC`, `VPP`, and more) throughout the app.
- **Portable Projects:** Toggleable browser session caching, JSON project export/import, and formatted print-to-PDF assessment reports.

---

## Tech Stack

- **UI:** React 19, TypeScript 5.8 (strict), Tailwind CSS v4, Lucide Icons
- **Mapping & Charts:** Leaflet 1.9, Recharts 2.15
- **Build & Test:** Vite 7, Vitest 3
- **External Free APIs (client-side):** Open-Meteo Archive API (weather), Esri World Imagery (satellite tiles), OpenStreetMap Nominatim & Photon (geocoding)

---

## Project Structure

```text
├── .github/workflows/
│   └── ci-deploy.yml          # GitHub Actions CI (typecheck, Vitest, build) & Pages CD
├── src/
│   ├── components/            # Step 01–06 UI, map studio, EV & Rate Plan modals, glossary & PDF report
│   ├── config/                # App version & optional creator/repo URLs
│   ├── data/
│   │   ├── climate.ts         # Open-Meteo 8,760-hour TMY fetcher & weather synthesis
│   │   ├── equipment.ts       # Solar panel & battery hardware presets
│   │   ├── glossary.ts        # Interactive solar, tariff & financial glossary definitions
│   │   └── utilities/         # 50-state + DC regional catalogs, geo-matcher, tariff builders
│   ├── engine/
│   │   ├── geometry.ts        # Roof area, azimuth inference, concave-safe panel packing
│   │   ├── loadProfile.ts     # Household & per-EV hourly load synthesis
│   │   ├── recommender.ts     # System sizing, Cash vs. Loan NPV & P10–P90 financial engine
│   │   ├── simulation.ts      # 24-hr & 365-day battery dispatch and tariff billing engine
│   │   ├── solar.ts           # Solar position, POA irradiance, Faiman thermal & snow models
│   │   └── __tests__/         # Unit, invariant, and adversarial test suites (Vitest)
│   ├── types/                 # Shared TypeScript domain models
│   └── utils/                 # Address geocoding & JSON session persistence
├── CHANGELOG.md               # Release history (SemVer)
├── TODO.md                    # Planned features & engineering roadmap
├── LICENSE                    # GNU AGPL-3.0-only license text
└── NOTICE                     # Attribution & Section 7 additional terms
```

---

## Local Development

### Prerequisites
- **Node.js 22+** (Node 24 LTS recommended; matches CI)
- **npm 10+**

### Install & Run
```bash
git clone https://github.com/evansneath/free-the-sun.git
cd free-the-sun
npm ci
npm run dev
```

Open `http://localhost:5173/` in your browser.

### Optional Environment Variables
Copy [`.env.example`](./.env.example) to `.env` if you want to customize optional build-time settings (none are required to run the app):

| Variable | Purpose | Default |
| --- | --- | --- |
| `VITE_GOOGLE_MAPS_API_KEY` | Enables optional Google Maps satellite view alongside free Esri imagery | *(empty — uses free Esri/Leaflet)* |
| `VITE_BASE_PATH` | Public base URL path for subpath deployments (e.g. `/free-the-sun/`) | `/` |
| `VITE_SITE_URL` | Canonical public URL for Open Graph, Twitter Card, and JSON-LD metadata | GitHub Pages URL |
| `VITE_TIP_JAR_URL` | Creator support link shown in the UI | GitHub Sponsors URL |
| `VITE_SOURCE_REPO_URL` | Source repository link shown in the footer | This GitHub repo |

### Useful Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server with hot reload on port `5173` |
| `npm run typecheck` | Run strict TypeScript type-checking (`tsc --noEmit`) |
| `npm test` | Run the full Vitest test suite once (`vitest run`) |
| `npm run test:watch` | Run Vitest in interactive watch mode |
| `npm run build` | Run `tsc -b` and build the production bundle into `dist/` |
| `npm run preview` | Serve the built `dist/` bundle locally for production verification |

---

## Deployment

### Continuous Deployment to GitHub Pages (Included)
This repository ships with [`.github/workflows/ci-deploy.yml`](./.github/workflows/ci-deploy.yml):

1. **Pull Requests & Pushes to `main`:** Runs the `test` job (`npm ci`, `npm run typecheck`, `npm test`, and `npm run build`).
2. **Pushes to `main` (or manual `workflow_dispatch`):** Once `test` passes, the `deploy` job uses `actions/configure-pages` to automatically detect the site's base path (`/free-the-sun/` on default GitHub Pages, or `/` if a custom domain is later attached), builds `dist/` with `VITE_BASE_PATH`, adds `.nojekyll`, and deploys via `actions/deploy-pages`.

**One-time repository setup:**
1. Open **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
2. *(Optional)* Add any `VITE_*` values from [`.env.example`](./.env.example) under **Settings → Secrets and variables → Actions → Variables**.
3. Push to `main` (or trigger manually under **Actions → CI & Deploy to GitHub Pages → Run workflow**).

### Manual / Custom Static Hosting
Because Free The Sun is a pure static SPA, you can host the built `dist/` folder on any static host (Cloudflare Pages, Netlify, Vercel, S3/CloudFront, Nginx):

```bash
# Root domain deployment (https://example.com/)
npm run build

# Subpath deployment (https://example.com/free-the-sun/)
VITE_BASE_PATH=/free-the-sun/ npm run build
```

---

## Documentation & Roadmap

- **[CHANGELOG.md](./CHANGELOG.md)** — Detailed history of releases and physics/tariff updates.
- **[TODO.md](./TODO.md)** — Planned future enhancements (3D horizon shading, keep-out zones, inverter topologies, Green Button CSV import, and more).

---

## License

Copyright © 2026 Evan Sneath.

Free The Sun is licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** with **Section 7 Additional Terms** requiring preservation of attribution and legal notices in deployed interfaces (no commercial white-labeling or rebranding).

- Full license text: [LICENSE](./LICENSE)
- Attribution & additional terms: [NOTICE](./NOTICE)
- Support development: [GitHub Sponsors](https://github.com/sponsors/evansneath)
