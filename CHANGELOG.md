# Changelog

All notable changes to **Free The Sun** will be documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html):
- **MAJOR** (`X.0.0`): Incompatible changes to saved schemas, utility tariff formats, or core architecture.
- **MINOR** (`1.X.0`): New features, utilities, hardware models, or simulation capabilities.
- **PATCH** (`1.0.X`): Bug fixes, physics calibrations, and UI refinements.

## [1.10.0] - 2026-12-23

### Added
- **Load-Shed Backup Hours & Fixed-kWh Battery Reserve:** Replaced percentage-only backup reserve with selectable **Backup Runtime (hours)** (derived from estimated essential load-shed household draw via `estimateEssentialBackupLoadKw` / `resolveBatteryBackupReserve` in [loadProfile.ts](./src/engine/loadProfile.ts)) or **Fixed Reserve (kWh)**, featuring a fixed-width non-shifting slider with range-exceeded visual cues and PDF report backup target summaries.
- **Interactive Technical Glossary & Viewport-Clamped Tooltips:** Added `<GlossaryTerm />` ([GlossaryTerm.tsx](./src/components/GlossaryTerm.tsx)) and a central definitions catalog ([glossary.ts](./src/data/glossary.ts)) defining key solar, tariff, and financial terms (`TMY`, `Azimuth`, `Pitch`, `P10 / P50 / P90`, `NPV`, `IRR`, `ROI`, `LCOE`, `NEM`, `Net Billing`, `NBC`, `TOU`, `VPP`, `SoC`, `kW vs. kWh`, `Zero-Export`, `Off-Grid`, `DC Expansion`, `Stacked Inverters`) via hover/click/focus dash-underlined tooltips, and upgraded [InfoTooltip.tsx](./src/components/InfoTooltip.tsx) to a viewport-clamped React portal.
- **Seasonal Demand Charges & Multi-Period TOU Support:** Added `SeasonalDemandOverride` (`months`, `ratePerKw`, optional seasonal `windows`) to `DemandChargeRule` ([models.ts](./src/types/models.ts)), month-aware demand billing (`getDemandRateForMonth` & `isDemandWindowHour`) in [simulation.ts](./src/engine/simulation.ts) and [recommender.ts](./src/engine/recommender.ts), seasonal demand labels on the Simulated Standard Day chart ([RecommendationDashboard.tsx](./src/components/RecommendationDashboard.tsx)), and `makeMultiPeriodPlan` plus seasonal formatting helpers (`formatMonthsShort`, `formatTimeWindowsShort`, `formatDemandRateSummary`) in [planBuilders.ts](./src/data/utilities/planBuilders.ts).
- **Rate Plan Seasonal Transparency & Editor Controls:** Surfaced active season months, TOU time windows, and seasonal demand breakdowns directly on Step 03 rate plan cards ([UtilitySection.tsx](./src/components/UtilitySection.tsx)), and added editable season-month selectors and per-season demand charge inputs in [RatePlanManagerModal.tsx](./src/components/RatePlanManagerModal.tsx).
- **Top & Bottom Project & Reports Sections with Browser Cache Toggle:** Exploded the header Project modal into dedicated top (before Step 01) and bottom (after Step 06, with a **Back to Top** button) sections in [App.tsx](./src/App.tsx) featuring a synced **Cache inputs across sessions** toggle (`loadCachePreference` / `saveCachePreference` in [sessionStorage.ts](./src/utils/sessionStorage.ts)).
- **Automated Utility Catalog & Seasonal Billing Test Suite:** Added [utilities.test.ts](./src/engine/__tests__/utilities.test.ts) validating all 153 US utilities / 227 rate plans for 12-month coverage, unique fallbacks, valid TOU/demand windows, tier monotonicity, and end-to-end seasonal demand simulation.
- **Documentation, SEO & Open Graph Assets:** Added developer [README.md](./README.md) with embedded [simulated-day.png](./docs/screenshots/simulated-day.png) screenshot, Open Graph / Twitter Card / JSON-LD metadata, `og-image.png`, `favicon.svg`, `site.webmanifest`, `robots.txt`, and `sitemap.xml`.

### Changed
- **Nationwide 50-State Utility Tariff Audit & 2025–2026 Refresh (Catalog `v7`):** Audited all 153 US utilities (227 plans) across [west.ts](./src/data/utilities/west.ts), [northeast.ts](./src/data/utilities/northeast.ts), [south.ts](./src/data/utilities/south.ts), and [midwest.ts](./src/data/utilities/midwest.ts), expanding seasonal Summer/Winter schedules from **78 → 122 plans** and upgrading **16 multi-period 3-tier / Super Off-Peak schedules**:
  - *West:* Updated PG&E, SCE, and SDG&E to the `$24.15/mo` Base Services Charge; added PG&E `E-ELEC` Part-Peak, SCE Weekend Mid-Peak & Winter Super Off-Peak, SDG&E Jun–Oct Summer & Super Off-Peak (`EV-TOU-5` / `TOU-DR1`), LADWP seasonal `R-1A` & 3-period `R-1B`, SMUD Summer Mid-Peak, APS Winter Super Off-Peak & seasonal demand (`Rate R-3`), SRP 3-season energy + seasonal split-window demand (`Plan E-27` / `E-26`), Puget Sound Energy seasonal `Schedule 307 TOU` (Oct–Mar morning+evening vs. Apr–Sep evening), Seattle City Light 3-period `RST`, Portland General 3-period `Schedule 7 TOD`, and Hawaiian Electric 3-period Shift & Save (`ARD TOU-R`).
  - *Northeast:* Converted ConEd `SC-1`, PSEG LI `Rate 180`, JCP&L, ACE, New England 6-month Basic/Standard/Last Resort Service utilities (Eversource MA/CT/NH, National Grid MA, UI, Rhode Island Energy, Liberty/Unitil NH), and PA PTC utilities (PECO, PPL, Duquesne Light, FirstEnergy PA) to seasonal schedules; upgraded ConEd `SC-1 Rate III` (Summer Super-Peak + weekend off-peak), PSE&G NJ `RS-TOU-3P` (seasonal 3-period), CMP `A-TOU`, and GMP `Rate 11 TOU`.
  - *South:* Converted BGE, Pepco MD/DC, Delmarva Power DE, Duke Energy FL `RS-1`, TVA distributors (NES, MLGW, KUB, Huntsville), Mississippi Power `R-61`, and Appalachian Power WV to seasonal/3-season schedules; added Pepco MD `R-TM TOU`, MLGW `RS-TOU`, and Appalachian Power VA `RS-TOU`; updated Austin Energy 2026 4-tier rates.
  - *Midwest:* Converted ComEd `BES`, Ameren IL `DS-1` (with Winter >800 kWh block), MGE `Rg-2A`, Ohio NEMS utilities (AEP, FirstEnergy, Duke), and Black Hills SD to seasonal schedules; upgraded ComEd `BEST` and Alliant WI `Rg-5` to seasonal 3-period TOU and refreshed 2026 Indiana/Wisconsin rates.
  - Bumped utility catalog storage to `v7` in [registry.ts](./src/data/utilities/registry.ts) with automatic custom-utility migration from `v6`/`v5`.
- **Breakeven-First Defaults & Neutral Household Presets:** Defaulted percentage tax credit to `0%` (reflecting US federal credit expiration), defaulted `wantsBatteryBackup` to `false` so the recommender minimizes breakeven unless outage backup is requested, removed overflowing credit preset chips, renamed `"Map Source"` to `"Advanced"` in Step 02, and aligned Step 01 defaults to typical US homes (`0` EVs, `Away during work hours (9–5)`, `Gas / Propane` water heater, `2,000 sq ft`, unchecked evening electric range, `0%` shade on newly drawn roofs).

### Fixed
- **Numeric Input Live-Typing Clamping:** Fixed `<NumericInput>` ([NumericInput.tsx](./src/components/NumericInput.tsx)) so intermediate multi-digit edits are never prematurely clamped while typing and raised safety upper caps across numeric inputs.
- **Modal, Mobile & Report Polish:** Added `Escape`-to-close and backdrop scroll fixes across modals, eliminated mobile legend/grid overflows, fixed PDF `ft²` typography and backup reserve summaries ([AssessmentPrintReport.tsx](./src/components/AssessmentPrintReport.tsx)), fixed default GitHub Sponsors Tip Jar configuration, upgraded GitHub Pages CI to `actions/upload-pages-artifact@v5`, and added `.gitignore` excluding build artifacts and `node_modules`.

## [1.9.0] - 2026-12-21

### Added
- **Nationwide 50-State + DC Utility Provider Catalog (154 Providers):** Expanded the built-in utility catalog from Colorado-only to **all 50 US states + District of Columbia** (153 US utilities + Custom template) across four US Census regional catalogs ([west.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/west.ts) incl. Colorado, [south.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/south.ts), [midwest.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/midwest.ts), [northeast.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/northeast.ts), unified in [index.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/index.ts)) covering major IOUs, municipal/public power utilities, ERCOT REP buyback/Free Nights options, California NEM 3.0, Hawaii Smart DER, Arizona RCP/E-27, Nevada NMR-405, Michigan Inflow/Outflow, Indiana EDG, Illinois CEJA supply-only credits, Ohio NEMS, TVA Dispersed Power, New England 1:1/NEM 2.0, and more.
- **State-Aware Border-Safe Geo-Matching:** Added `extractUsStateCodeFromAddress` and Haversine-based `findNearestUtilityProvider` ([geo.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/geo.ts), [planBuilders.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/planBuilders.ts)) so border cities (e.g. Vancouver WA, Jersey City NJ, Kansas City KS) stay locked to their own state's utilities, while moving across states on the map automatically updates the active utility and international sites fall back cleanly to Custom Electric Utility.
- **State Filtering, Grouped Selector & Native Net Billing UX:** Added a **State Filter** dropdown and state-grouped combobox (surfacing the user's map-area state first and supporting full-state-name search) in [UtilitySection.tsx](file:///home/evan/workspace/free-the-sun/src/components/UtilitySection.tsx) and [RatePlanManagerModal.tsx](file:///home/evan/workspace/free-the-sun/src/components/RatePlanManagerModal.tsx), added editable State tags on custom providers, upgraded catalog storage to `v6` with automatic migration of user-added `v5` custom utilities ([registry.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/registry.ts)), and surfaced tariff-native Net Billing indicators consistently in Step 03, Step 06, and printed PDF reports.
- **Seasonal Tariff Builders:** Added `makeSeasonalStandardPlan` and `makeSeasonalTouPlan` plus Net Billing / NBC support in `makeStandardPlan` ([planBuilders.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/planBuilders.ts)).

## [1.8.0] - 2026-12-21

### Added
- **Net Billing (Instant Avoided-Cost Export / NEM 3.0) Mode:** Added `Net Billing (NEM 3.0)` as a 4th interconnection mode in Step 03 & Step 06 plus per-period `exportRatePerKwh`, optional Non-Bypassable Charges (`nonBypassableChargePerKwh`), and a 1-click **+ Add Net Billing (NEM 3.0)** template in [RatePlanManagerModal.tsx](file:///home/evan/workspace/free-the-sun/src/components/RatePlanManagerModal.tsx).
- **Inclining / Declining Block Tiered Rates & TOU Holiday Exemptions:** Added monthly `usageTiers` block pricing in [simulation.ts](file:///home/evan/workspace/free-the-sun/src/engine/simulation.ts) (wired into Black Hills Energy `Schedule RS-1` and San Isabel Electric `Classic Rate` in [colorado.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/colorado.ts), plus editable block tiers in the Rate Plan Manager) and 6-holiday US utility Off-Peak exemptions (`holidayOffPeak`) across both 365-day TMY and parametric modes.
- **Cash vs. Solar Loan Financing, Investment Opportunity Cost (NPV) & P10–P90 Sensitivity Bands:** Added full month-by-month solar loan modeling (`APR`, `term`, `down payment`, `dealer fee %` gross-up, Month-18 incentive re-amortization), side-by-side **Cash vs. Loan** opportunity-cost analysis tracking **compound investment interest earned on retained cash** when financing (`NPV @ investmentReturnPct`, 25-year terminal wealth delta, and exact break-even investment return exposing hidden dealer fees), and **P10–P50–P90 sensitivity bands** rendered on Step 06's 25-Year Cumulative Cashflow chart and persisted in browser storage & PDF reports.

## [1.7.0] - 2026-12-21

### Added
- **EV Fleet & Charging Manager (`EvManagerModal`):** Replaced static EV charging offsets with per-vehicle EV modeling and a dedicated **Manage EVs** modal in Step 01 ([EvManagerModal.tsx](file:///home/evan/workspace/free-the-sun/src/components/EvManagerModal.tsx), [HouseholdQuestionnaire.tsx](file:///home/evan/workspace/free-the-sun/src/components/HouseholdQuestionnaire.tsx)) where users can add, edit, or remove up to 6 vehicles—configuring normal commute round-trip distance, commute days/week, extra errands/weekend miles, vehicle class & efficiency (`mi/kWh`), home charging share (`%`), charging & standby overhead (`%`), charger power (`1.4–19.2 kW`), and exact start hour—while keeping a zero-friction commuter SUV default for quick estimates.
- **Physical Hourly EV Charging & Demand Accuracy:** Upgraded [loadProfile.ts](file:///home/evan/workspace/free-the-sun/src/engine/loadProfile.ts) and [simulation.ts](file:///home/evan/workspace/free-the-sun/src/engine/simulation.ts) so each EV draws its exact physical charger kW starting at its configured hour for the exact duration needed (including temperature-driven winter efficiency penalties), excludes deterministic EVSE draw from stochastic household demand-spike multiplication, persists per-EV fleets in browser storage & JSON exports, and reflects EV fleet totals in the Step 01 load curve and printed PDF report.

## [1.6.1] - 2026-12-21

### Fixed
- **2026 Colorado Utility Tariff Audit & Verification:** Audited and updated 19 Colorado IOU, municipal, and rural electric cooperative tariffs in [colorado.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/colorado.ts) against official 2025–2026 schedules—fixing Xcel Energy CO's `$7.10/mo` base charge and aligning `RE-TOU` bill riders consistently with `R-OO`, updating Colorado Springs Utilities to seasonal `Rate ETR` (`$20.78/mo`), Fort Collins 2026 TOD rates, Longmont's Jul–Oct summer season, Loveland's `$20.97/mo` base, CORE (`$20.00/mo`), United Power (`$22.00/mo`), PVREA (`Schedule A`/`ATOU` with 24/7 `$1/kW` demand), MVEA (`Rate 16.01`/`16.02` with M–F 1-hr demand), DMEA (removing discontinued TOU), Grand Valley Power (mandatory `GS-TOU/D`), Mountain Parks, SMPA, GCEA, Empire Electric, SLVREC, San Isabel, and SDCEA—and bumped utility catalog storage to `v4`.
- **Tariff Builder & Demand Window Accuracy:** Added `isDefault`, `demandDays`, `demandIntervalMinutes`, and shared `formatDemandWindowLabel` in [planBuilders.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/planBuilders.ts) so TOU-default utilities never emit duplicate default plans and weekday/Mon–Sat demand windows display accurately across UI and insights.
- **Physics Cache Collision Fix:** Included per-plane hourly matrix identity, tilt, azimuth, and shade loss in `buildPhysicsCacheKey` ([recommender.ts](file:///home/evan/workspace/free-the-sun/src/engine/recommender.ts)) so symmetric East/West roof planes in parametric mode never collide in the LRU cache.
- **State, Weather & Import Validation Hardening:** Cleared stale `siteWeather` immediately on location changes, cleared stale `overrideRatePlanId` on provider changes/resets/plan removals, eliminated a React StrictMode state-updater side effect in `handleDeletePlane` ([App.tsx](file:///home/evan/workspace/free-the-sun/src/App.tsx)), and added full schema validation + file-input reset for utility JSON catalog imports ([registry.ts](file:///home/evan/workspace/free-the-sun/src/data/utilities/registry.ts), [RatePlanManagerModal.tsx](file:///home/evan/workspace/free-the-sun/src/components/RatePlanManagerModal.tsx)).

## [1.6.0] - 2026-12-21

### Added
- **8,760-Hour Historical TMY Weather Simulation:** Upgraded Open-Meteo integration ([climate.ts](file:///home/evan/workspace/free-the-sun/src/data/climate.ts)) to synthesize a 365-day (8,760-hour) Typical Meteorological Year (TMY) from 3 years of hourly `GHI`, `DNI`, `DHI`, ambient temperature, 10m wind speed, snowfall, and snow depth—properly shifting preceding-hour radiation and applying exact political DST transitions. Captures real diurnal cloud asymmetry (e.g. afternoon monsoon clouds vs. morning marine layers) and real multi-day storm streaks.
- **Tilt-Dependent Rooftop Snow-Cover Shedding:** Added a Marion/Townsend physical roof snow accumulation, glass-interface sliding, and thermal melt model across all 8,760 hours ([solar.ts](file:///home/evan/workspace/free-the-sun/src/engine/solar.ts)), plus snow-depth-aware ground albedo (`0.55` on snowpack) and annual snow-loss reporting in Step 06 & PDF summaries.
- **Wind-Cooled Faiman PV Cell Temperature Model:** Replaced fixed `NOCT = 45°C` with the IEC 61853 / Faiman wind-cooled flush-roof thermal model driven by site wind speed.
- **Exact Political Timezone & Hemisphere-Aware DST:** Replaced the `round(lng / 15)` meridian approximation with exact per-day IANA timezone UTC offsets via `Intl.DateTimeFormat` (plus Southern Hemisphere DST fallback) so solar curves align cleanly to local utility TOU clock windows worldwide.
- **Continuous 365-Day Weather-Coupled Battery & Billing Simulation:** Upgraded `evaluateRatePlan` ([simulation.ts](file:///home/evan/workspace/free-the-sun/src/engine/simulation.ts)) to chain battery SoC continuously across all 365 real weather days with energy-conserving temperature-coupled daily HVAC load scaling and real historical worst-storm-day charts.

### Fixed
- **State-Constrained Address Search:** Hardened [geocoding.ts](file:///home/evan/workspace/free-the-sun/src/utils/geocoding.ts) with structured US/international query parsing, ZIP-first locality resolution for USPS-vs-OSM unincorporated suburbs, strict `bounded=1` / Photon `bbox` spatial filtering, and cross-state / wrong-street rejection.

## [1.5.0] - 2026-12-16

### Added
- **Whole-House Humidifier & Dehumidifier Profiles:** Added **Whole-house humidifier** (`Evap / fan` vs. `Electric steam`) and **Whole-house dehumidifier** options in Step 01's **Additional household loads & habits**, modeling winter dry-air steam boiling / fan operation, warm-season compressor dehumidification, overnight/evening hourly load weighting, monthly peak-demand coincidence, Step 04 specialty breakdown, and local/JSON session persistence.
- **Step 02 Roof Plane Gate & Location Reset Behavior:** Resetting or choosing a new map location now clears prior roof planes cleanly, and Step 02 locks Steps 03–06 and PDF generation until at least one roof plane is drawn.

## [1.4.1] - 2026-12-16

### Fixed
- **Distinct Off-Grid Option A vs. Option B Sizing:** Computed **Option B (High-Autonomy Off-Grid, recommended default)** first so it continues sizing panels and batteries to eliminate standard-day unmet load and cover multi-day storms, then sized **Option A (Generator-Assisted Off-Grid)** from strictly leaner battery banks (`< Option B`'s module count whenever Option B uses `>= 2` modules) so the side-by-side comparison always highlights the real upfront-cost vs. backup-generator trade-off.

## [1.4.0] - 2026-12-16

### Added
- **Off-Grid Cloudy Storm Day Chart View:** Added a **Typical Day / Cloudy Storm Day** toggle pill in Step 06's Simulated Day chart when Off-Grid mode is selected so users can inspect Day-2 multi-day storm battery drawdown and hourly backup generator runtime.
- **Stacked 12-Month Curtailment Bars:** Stacked **Curtailed Solar (kWh)** in warm amber atop **Delivered Solar (kWh)** on the 12-Month Production chart whenever curtailment occurs in Zero-Export or Off-Grid modes, keeping true seasonal PV potential visible alongside self-consumed energy.
- **Custom Monthly Cloud Cover Persistence:** Persisted Step 04 monthly cloud slider adjustments (`customClimate`) in browser `localStorage` and `.json` project exports, with a one-click **Reset weather** action.

### Fixed
- **Closed Cyclic Off-Grid Storm Energy Conservation (`OG-1`):** Replaced disconnected single-shot storm passes with a closed cyclic 8-day Clear/Storm sequence (`SoC_start === SoC_end`) so storm battery discharges must be genuinely recharged by clear-day solar surplus.
- **High-Cloud 2-Regime Energy Conservation (`SIM-1`):** Scaled clear-day frequency smoothly with monthly cloud cover and capped clear-day irradiance multipliers so weighted monthly solar and load kWh are conserved identically (`1.000×`) from `0%` to `100%` cloud cover.
- **Independent Option A & Option B Sizing (`UI-1`) & Off-Grid Hardware Check (`REC-1`):** Decoupled Option A (Solar-Only) and Option B (Solar + Battery) panel optimization so Zero-Export Solar-Only right-sizes to daytime self-consumption instead of inheriting Option B's larger battery-paired array; updated Off-Grid hardware architecture advice to check the winter off-grid target array against single-inverter DC limits.
- **Chart, Input & Report Polish (`INP-1`, `CHART-1`, `PERSIST-1`, `REPORT-1`):** Fixed `<NumericInput>` synchronous `Escape`-blur revert, dynamic suffix padding, and remaining bespoke numeric inputs; extended Simulated Day X-axis domain to `[0, 24]` so `11 PM – 12 AM` rate bands and right-justified battery bars align cleanly; added bounds sanitization on imported hardware specs; updated Sun Path shade horizon to smooth cosine lobes with N/S hemisphere formatting; and deducted VPP credits in the printed PDF 12-Month table `Annual Total`.

## [1.3.0] - 2026-12-16

### Added
- **Grid Interconnection Modes (Grid-Tied, Zero-Export, Off-Grid):** Added an industry-standard interconnection mode selector in Step 03 and a live quick-switcher in Step 06 supporting:
  - **Grid-Tied (Net Metering):** Standard utility interconnection with net-metering export credit rollover and annual true-up.
  - **Zero-Export (Non-Export):** Grid-connected for imports, TOU pre-charging, and demand shaving, while the inverter curtails surplus PV (`0 kWh` exported, `$0` rollover credits) and reports hourly/annual curtailed solar kWh so users can see how battery storage recaptures midday surplus and unlocks TOU savings.
  - **Off-Grid (Standalone):** Disconnected from the electric utility (`$0/yr` utility bill, `0 kWh` import/export) with expanded battery bank sizing (up to `6×` modules), sequential 2-day cloudy winter storm modeling, Option A (**Generator-Assisted Off-Grid**) vs. Option B (**High-Autonomy Off-Grid**) comparison, monthly autonomy & backup generator runtime breakdown, and adapted PDF report output.
- **Session Persistence for Grid Mode:** Local browser auto-save and JSON project export/import now preserve the selected `gridConnectionMode`.

## [1.2.0] - 2026-12-15

### Added
- **Dual-Fuel HVAC Option:** Added `Dual-fuel (heat pump + gas furnace)` space heating in Step 01, modeling balance-point switchover where the heat pump handles mild/shoulder heating at high COP while the gas furnace covers deep-winter freezing nights.
- **Steam Shower Load Option:** Added a **Steam shower** appliance profile checkbox in Step 01 modeling 7.5–12 kW morning/evening steam generator draw and monthly peak-demand coincidence.
- **Virtual Power Plant (VPP) Annual Battery Credit:** Added **Annual VPP credit (\$/yr)** per battery module in Step 05 Incentives to model recurring utility grid-dispatch / demand-response payouts (offsetting annual utility bills and scaling conservatively across 25-year battery cashflows without assuming utility-rate inflation).
- **Bottom Project & PDF Report Section:** Added a dedicated **Save, Export, or Print Your Assessment** section above the footer alongside the header Project modal.

### Improved
- **Real-Telemetry Physics & Dispatch Calibration:** Calibrated seasonal directional tree shading (smooth cosine directional lobes + horizon-elevation altitude curves so high summer sun clears southern obstructions while Oct–Mar low sun is accurately attenuated), building thermal-lag evening AC load shape, overnight base standby weights, and an energy-preserving 2-regime (Clear vs. Cloudy/High-Load) monthly simulation mixture capturing real-world monsoon/winter import and clear-day export variance.

## [1.1.0] - 2026-12-15

### Added
- **Local Browser Session Persistence & JSON Export/Import:** Automatically saves your roof planes, household habits, equipment specs, incentives, utility escalation, and simulation overrides in browser `localStorage`, plus a **Project** modal in the header to export/import `.json` backups or reset all inputs cleanly.
- **Print / Save PDF Summary Report:** Added a **Print / Save PDF Summary** button in Step 06 powered by a dedicated print-formatted engineering report (site metadata, verdict, net cost breakdown, Option A vs. Option B comparison, 25-year financial roundup, roof planes table, 12-month production/bill schedule, and preliminary layout disclaimer).
- **Editable Utility Rate Escalation Assumption:** Added a `0%–8%/yr` slider and quick presets (`0%`, `2.5%`, `4%`, `6%`) in the Step 06 Financial Roundup card, propagating live through Option A/B comparisons, 25-year net profit, breakeven timeline, IRR, and ROI.
- **Vendor Bundle Code-Splitting:** Configured Vite `manualChunks` to split Leaflet, Recharts, React, and Lucide icon bundles cleanly under 500 kB for faster caching and initial page loads.

## [1.0.1] - 2026-12-15

### Fixed
- **TOU & 24/7-Demand Battery Dispatch:** Replaced fixed pre-charge windows with an exact backward peak-energy planner across every contiguous On-Peak / Mid-Peak / Demand window so batteries pre-charge just early enough right before peak starts to prevent peak grid imports, avoid unnecessary overnight charging, respect 24/7 demand caps (e.g., United Power Schedule RTD1), and discharge surplus solar cleanly down to the minimum backup reserve % during off-peak hours.
- **Recommended Option Highlighting:** Option A and Option B comparison cards now verify that the active simulated rate plan matches the option's recommended rate plan, deselecting the highlighted card when the user switches rate plans manually in Step 06.
- **Equipment Attribute Input Alignment:** Aligned all solar panel, home battery module, and incentive input boxes along consistent horizontal baselines even when labels wrap onto two lines.

## [1.0.0] - 2026-12-15

### Added
- 6-step client-side solar & battery sizing workflow running 100% locally in the browser with zero tracking.
- Astronomical True Solar Time engine (Spencer declination + Equation of Time + Daylight Saving Time + longitude offset), `atan2` solar azimuth, ASHRAE angle-dependent glass IAM, and elevation-corrected Kasten–Young air mass.
- Open-Meteo 3-year historical daily radiation & High/Low/Mean temperature calibration deriving effective daytime solar cloud cover and seasonal HDD/CDD HVAC loads.
- Satellite roof mapping with weather/solar site pin + lot halo, rural county-aware address geocoding fallback, distant-roof relocation prompt, concave-polygon panel packing, and shade-aware panel placement ordering.
- Rate-aware cyclic battery dispatch supporting DC expansion vs. stacked-inverter architectures, 3-day-type (Mon–Fri / Sat / Sun) tariff weighting, 24/7 and windowed demand water-filling, and accurate net-metering rollover (`single-bank`, `dollar-bank`, `separate-tou-banks`, `avoided-cost-instant`) with full end-of-term cash true-up redemption.
- Separate incentives card with percentage tax credits and flat solar/battery utility rebates, live Estimated Net Cost breakdown, 25-year Financial Roundup (exact breakeven even beyond 25 years, IRR, ROI, LCOE, PV degradation, and battery lifecycle replacement), and creator Tip Jar.
