# Free The Sun

An open-source, 100% client-side **home solar & battery sizing, tariff simulation, and financial analysis** web application built for homeowners and energy engineers.

**Live App:** https://evansneath.github.io/free-the-sun/  
**Docs:** [Changelog](./CHANGELOG.md) · [Roadmap / TODO](./TODO.md) · [License (AGPL-3.0)](./LICENSE) · [Attribution Notice](./NOTICE)

![Free The Sun simulated 24-hour solar generation, household load, utility tariff window, and battery charge/discharge chart](./docs/screenshots/simulated-day.png)

---

## Overview

Free The Sun runs entirely in the browser with no backend server and no mandatory API keys. Users can either **import actual smart-meter / battery interval data** (Green Button XML or CSV) or model their household habits, thermal envelope, and EV fleet, draw roof planes on satellite imagery, select any utility across all 50 US states + DC (or define custom tariffs), and evaluate Solar-Only vs. Solar + Battery economics across 8,760 hourly weather timesteps.

### Core Capabilities
- **Client-Side Green Button & Interval Data Import (`.xml` / `.csv`):** Drag-and-drop or multi-file import for **Green Button ESPI Atom XML**, utility interval CSVs (auto-detecting major US schemas with an inline fallback column mapper), and **Tesla Powerwall / Enphase gross Home Load CSVs**—processed 100% locally in the browser. Full 12-month imports replay directly across all 8,760 hours (preserving real calendar weekday/weekend TOU alignment and measured 15-min/30-min peak demand burst ratios) while streamlining Step 01 and locking Step 04 monthly totals; partial-year imports (1–11 months) automatically calibrate and extrapolate missing months from Step 01 habits. Detects net-metered solar exports on utility files and warns users when gross inverter telemetry is preferable.
- **8,760-Hour Physics & Weather Simulation:** Uses 3-year historical Open-Meteo ERA5/IFS hourly archive data (aligned to local IANA timezone & DST) to model Plane-of-Array (POA) irradiance, Hay-Davies diffuse sky, ASHRAE glass reflection, Faiman wind-cooled cell temperature, tilt-dependent rooftop snow shedding, and **relative-humidity-driven psychrometric HVAC & humidity loads**.
- **Home Envelope, Household Habits, EV Fleet & Outage Backup Modeling:** Derives 24-hour weekday/weekend load curves from home size, a **4-tier Home Envelope & Insulation efficiency selector** (Older/drafty → High-performance/ERV), HVAC (including dual-fuel heat pumps and humid-climate latent cooling / frost defrost), appliances, humidity-aware whole-house humidifiers/dehumidifiers, and up to 6 configurable EVs (commute distance, efficiency, overhead, charger kW, winter range loss, and start-hour staggering), paired with breakeven-first sizing and optional load-shed **backup runtime (hours)** or **fixed-kWh** battery reserve targets.
- **Battery Realism, Cold-Weather Thermal Derating & Grid Outage Survival:** Models continuous 24/7 inverter/BMS **standby parasitic idle draw** (default `60 W`, scaling accurately across DC-expansion packs vs. stacked inverters), **Conditioned Indoor vs. Unconditioned Garage vs. Outdoor Wall** LFP cold-weather capacity derating, charge-rate throttling, and active internal cell heating below 5°C, plus a 7-day (168-hr) **Grid Outage Survival & Motor Starting Surge (LRA) Analyzer** comparing load-shed Critical Circuits vs. Whole-Home backup across seasons, weather regimes, Storm Watch SoC, and AC/heat-pump soft starters.
- **Satellite Roof Mapping & Panel Packing:** Free high-resolution Esri World Imagery + Leaflet polygon drawing (with optional Google Maps JS API support), concave-safe physical panel packing, setback enforcement, and directional shade-aware placement.
- **Nationwide Utility & Tariff Engine (All 50 US States + DC):** Includes **153 pre-configured US utility providers** (227 rate plans, including 122 seasonal Summer/Winter schedules) plus a Custom Utility template covering flat, seasonal, 2- and 3-period Time-of-Use (TOU) with Super Off-Peak windows, inclining/declining block tiers, seasonal peak demand charges & split windows, 6-holiday US TOU exemptions, 1:1 net metering, dollar credit banks, **Net Billing (NEM 3.0 + Non-Bypassable Charges)**, **Zero-Export**, and **Standalone Off-Grid** multi-day winter storm autonomy—plus an interactive Rate Plan Manager with season-month/demand editing and JSON import/export.
- **25-Year Financial, Opportunity-Cost & Built-In Glossary UX:** Models panel degradation, battery fade & mid-life pack swaps, utility inflation, tax credits, flat rebates, Virtual Power Plant (VPP) credits, **Cash vs. Solar Loan** amortization (including dealer fee gross-up & Month-18 incentive re-amortization), retained-cash compound investment returns (**NPV** & break-even return), and **P10–P90** sensitivity bands—with inline interactive glossary definitions (`TMY`, `Azimuth`, `P10–P90`, `NPV`, `NEM`, `NBC`, `VPP`, and more) throughout the app.
- **Portable Projects:** Toggleable browser session caching (persisting compact imported load telemetry), JSON project export/import, and formatted print-to-PDF assessment reports.

---

## Tech Stack

- **UI:** React 19, TypeScript 5.8 (strict), Tailwind CSS v4, Lucide Icons
- **Mapping & Charts:** Leaflet 1.9, Recharts 2.15
- **Build & Test:** Vite 7, Vitest 5 (106 automated unit, physics-invariant, tariff, telemetry, and adversarial tests)
- **External Free APIs (client-side):** Open-Meteo Archive API (weather), Esri World Imagery (satellite tiles), OpenStreetMap Nominatim & Photon (geocoding)

---

## Project Structure

```text
├── .github/
│   ├── dependabot.yml         # Automated weekly npm & GitHub Actions dependency updates
│   └── workflows/
│       ├── ci-deploy.yml      # GitHub Actions CI (CVE audit, dependency review, typecheck, Vitest, build) & Pages CD
│       └── codeql.yml         # Native GitHub CodeQL SAST & quality analysis (TS/JS + Actions)
├── src/
│   ├── components/            # Step 01–06 UI, Green Button import card, map studio, EV/Rate modals & PDF report
│   ├── config/                # Single-source APP_VERSION, physical/financial constants & optional URLs
│   ├── data/
│   │   ├── climate.ts         # Open-Meteo 8,760-hour TMY fetcher (irradiance, RH, wind, snow)
│   │   ├── equipment.ts       # Solar panel & home battery hardware presets
│   │   ├── glossary.ts        # Interactive solar, tariff & financial glossary definitions
│   │   └── utilities/         # 50-state + DC regional catalogs, geo-matcher, tariff builders
│   ├── engine/
│   │   ├── geometry.ts        # Roof area, azimuth inference, concave-safe panel packing
│   │   ├── loadProfile.ts     # Envelope, psychrometric RH, EV fleet, backup reserve & telemetry load resolution
│   │   ├── outageSurvival.ts  # 168-hr islanded grid outage survival & 240V LRA motor-surge analyzer
│   │   ├── recommender.ts     # System sizing, Cash vs. Loan NPV & P10–P90 financial engine
│   │   ├── simulation.ts      # 24-hr & 365-day (8,760-hr) battery dispatch, standby/thermal & billing engine
│   │   ├── solar.ts           # Solar position, POA irradiance, Faiman thermal & snow shedding models
│   │   └── __tests__/         # Unit, invariant, tariff, telemetry & adversarial test suites (Vitest)
│   ├── types/                 # Shared TypeScript domain models
│   └── utils/                 # Green Button XML/CSV parser, address geocoding & JSON session persistence
├── CHANGELOG.md               # Release history (SemVer)
├── TODO.md                    # Planned features & engineering roadmap
├── LICENSE                    # GNU AGPL-3.0-only license text
└── NOTICE                     # Attribution & Section 7 additional terms
```

---

## Sources & Citations

Free The Sun is built on transparent, peer-reviewed solar engineering models, public weather/building-energy datasets, published battery manufacturer specifications, and official US utility tariff schedules. Below are the exact references used across the codebase.

### Solar Physics, Weather & Geodesy
Implemented in [`src/engine/solar.ts`](./src/engine/solar.ts), [`src/engine/geometry.ts`](./src/engine/geometry.ts), and [`src/data/climate.ts`](./src/data/climate.ts):

- **Solar Position & Equation of Time:** J. W. Spencer (1971), *"Fourier series representation of the position of the sun,"* *Search*, 2(5), 172 (solar declination & Equation of Time) paired with singularity-free two-argument `atan2` spherical solar azimuth equations.
- **Representative Monthly Days-of-Year:** S. A. Klein (1977), *"Calculation of monthly average insolation on tilted surfaces,"* *Solar Energy*, 19(4), 325–329.
- **Optical Air Mass & Elevation Pressure Correction:** F. Kasten & A. T. Young (1989), *"Revised optical air mass tables and approximation formula,"* *Applied Optics*, 28(22), 4735–4738, with standard exponential barometric scale height (`8,434 m`).
- **Clear-Sky Irradiance & Cloud Transmittance (Parametric Fallback):** A. B. Meinel & M. P. Meinel (1976), *Applied Solar Energy: An Introduction* (Addison-Wesley); F. Kasten & G. Czeplak (1980), *"Solar and terrestrial radiation dependent on the amount and type of cloud,"* *Solar Energy*, 24(2), 177–189; ASHRAE Clear-Sky Diffuse model calibrated against [NREL TMY3](https://www.nrel.gov/grid/solar-resource/tmy.html) and [NASA POWER](https://power.larc.nasa.gov/).
- **Plane-of-Array (POA) Diffuse Sky Transposition:** J. E. Hay & J. A. Davies (1980), *"Calculation of the solar radiation incident on an inclined surface,"* *Proceedings of the First Canadian Solar Radiation Data Workshop*, 59–72 (anisotropic circumsolar + isotropic sky diffuse + snow-aware ground albedo).
- **Glass Incidence Angle Modifier (IAM):** J. A. Duffie & W. A. Beckman (2013), *Solar Engineering of Thermal Processes* (4th ed., Wiley) & ASHRAE Standard 93-2003 Fresnel reflection approximation (`b_0 = 0.05`).
- **Wind-Cooled PV Cell Temperature:** D. Faiman (2008), *"Assessing the outdoor operating temperature of photovoltaic modules,"* *Progress in Photovoltaics*, 16(4), 307–315, and IEC 61853-2 (`U_0`, `U_1` convective cooling coefficients for flush-mounted rooftop modules).
- **Tilt-Dependent Rooftop Snow Shedding:** B. Marion, R. Schaefer, H. Caine & G. Sanchez (2013), *"Measured and modeled photovoltaic system energy losses from snow for Colorado and Wisconsin locations,"* *Solar Energy*, 97, 112–121; T. Townsend & L. Powers (2011), *"Photovoltaics and snow: An update from two winters of measurements in the SIERRA,"* *37th IEEE Photovoltaic Specialists Conference (PVSC)*.
- **DC System Derating & Panel Degradation:** A. P. Dobos (2014), [*PVWatts Version 5 Manual*](https://www.nrel.gov/docs/fy14osti/62641.pdf) (NREL/TP-6A20-62641) for baseline soiling, mismatch, wiring, LID, and availability losses; D. C. Jordan & S. R. Kurtz (2013), *"Photovoltaic Degradation Rates — An Analytical Review,"* *Progress in Photovoltaics*, 21(1), 12–29 (`~0.5%/yr` crystalline silicon degradation).
- **Hourly Historical Weather & Timezones:** [Open-Meteo Historical Weather API](https://open-meteo.com/en/docs/historical-weather-api) (ECMWF ERA5 / IFS reanalysis: hourly GHI, DNI, DHI, 2m temperature, 2m relative humidity, 10m wind speed, snowfall, snow depth), [NOAA 30-Year U.S. Climate Normals](https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals) (offline regional baseline), and the [IANA Time Zone Database](https://www.iana.org/time-zones) via `Intl.DateTimeFormat`.
- **Geodesy, Mapping & Geocoding:** WGS-84 Reference Ellipsoid ([NGA.STND.0036](https://earth-info.nga.mil/)), Haversine great-circle distance, local tangent-plane Shoelace area/centroid projection; [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) rendered via [Leaflet](https://leafletjs.com/), and geocoding via [OpenStreetMap Nominatim](https://nominatim.org/) & [Komoot Photon](https://photon.komoot.io/).

### Household Load, Thermal Envelope, Psychrometrics, EV & Telemetry
Implemented in [`src/engine/loadProfile.ts`](./src/engine/loadProfile.ts) and [`src/utils/intervalDataParser.ts`](./src/utils/intervalDataParser.ts):

- **Residential Load & Degree-Day Scaling:** [U.S. EIA Residential Energy Consumption Survey (RECS)](https://www.eia.gov/consumption/residential/) and *ASHRAE Handbook — Fundamentals* (heating/cooling degree-day load models, base-temperature curves, and seasonal water-heating groundwater temperature effects).
- **Home Envelope & Air-Sealing Tiers:** [U.S. DOE Building Energy Codes Program (IECC)](https://www.energycodes.gov/) and ASHRAE Standards 90.2 / 62.2 (thermal conduction and air-exchange infiltration multipliers from pre-1980 uninsulated construction to Passive House / ERV tight envelopes).
- **Psychrometric Humidity & Dew-Point Scaling:** O. A. Alduchov & R. E. Eskridge (1996), *"Improved Magnus form approximation of saturation vapor pressure,"* *Journal of Applied Meteorology*, 35(4), 601–609 (used for outdoor dew point, AC latent cooling load above 14°C / 57°F dew point, heated winter indoor RH moisture deficit for whole-house humidifiers, whole-house dehumidifier drive, and damp cold-weather heat pump coil defrost overhead).
- **Electric Vehicle Consumption & Cold-Weather Penalties:** [U.S. DOE / EPA FuelEconomy.gov](https://www.fueleconomy.gov/) vehicle class efficiencies, SAE J1772 Level 1 / Level 2 EVSE ratings, and cold-weather EV range/conditioning benchmarks from [AAA Electric Vehicle Range Testing](https://newsroom.aaa.com/) and [Geotab EV Temperature Studies](https://www.geotab.com/blog/ev-range/).
- **Smart-Meter & Interval Telemetry Standards:** [Green Button / NAESB REQ.21 ESPI (Energy Services Provider Interface)](https://www.greenbuttondata.org/) Atom XML specification (`IntervalBlock`, `IntervalReading`, `ReadingType`, `LocalTimeParameters`), plus standard residential interval CSV schemas exported by US utilities, Tesla Powerwall, and Enphase Enlighten.

### Home Battery Storage, Thermal Physics, Outage Survival & Financial Modeling
Implemented in [`src/data/equipment.ts`](./src/data/equipment.ts), [`src/engine/simulation.ts`](./src/engine/simulation.ts), [`src/engine/outageSurvival.ts`](./src/engine/outageSurvival.ts), and [`src/engine/recommender.ts`](./src/engine/recommender.ts):

- **Residential Battery Hardware Benchmarks:** Default `13.5 kWh` LFP hybrid battery specifications (`11.5 kW` continuous AC inverter, `185 A` 240V LRA motor starting surge, `60 W` continuous standby idle draw, `5 kW` / `8 kW` DC-expanded charge limits, `89%` round-trip efficiency, `97.5%` solar-to-grid inverter efficiency, `20 kW` DC PV / 6 MPPT inputs) and **DC-Expansion vs. Stacked Full Inverters** architecture modeling are benchmarked against publicly published datasheets for modern residential LFP systems:
  - [Tesla Powerwall 3 & Expansion Datasheet](https://www.tesla.com/powerwall)
  - [Enphase IQ Battery 5P Datasheet](https://enphase.com/store/storage/gen3/iq-battery-5p)
  - [FranklinWH aPower Specifications](https://www.franklinwh.com/products/apower-home-battery-backup/)
- **Cold-Weather LFP Thermal Derating & Standby Parasitic Loss:** Sub-10°C LFP usable capacity derating (`0.75–1.00`), sub-freezing charge-rate throttling (`0.35–1.00` to avoid lithium plating), active internal pack heating below 5°C, and 24/7 inverter/gateway standby idle consumption follow residential LFP datasheet operating envelopes (Tesla Powerwall 3 / Enphase IQ 5P) and LiFePO4 low-temperature electrochemistry literature (S. S. Zhang, K. Xu & T. R. Jow, *"Low temperature performance of graphite electrode in Li-ion cells,"* *Electrochimica Acta*, 2002; J. Jaguemont, L. Boulon & Y. Dubé, *"A comprehensive review of lithium-ion batteries used in hybrid and electric vehicles at cold temperatures,"* *Applied Energy*, 164, 99–114, 2016).
- **Grid Outage Islanding, Motor Surge (LRA) & Soft-Starter Reduction:** Solar-only outage shutdown follows **IEEE Standard 1547-2018** (*Standard for Interconnection and Interoperability of Distributed Energy Resources with Associated Electric Power Systems Interfaces*, anti-islanding protection). Single-phase 240V compressor/well-pump Locked Rotor Amps (LRA) sizing and ~65% inrush reduction via residential HVAC soft starters follow **NEC Article 440 / 430** motor-circuit benchmarks and published HVAC soft-starter engineering test data (Micro-Air EasyStart / Hyper Engineering Sure-Start).
- **Battery Degradation, Lifespan & Replacement Economics:** [NREL Annual Technology Baseline (ATB) — Residential Battery Storage](https://atb.nrel.gov/electricity/2024/residential_battery_storage) and W. Cole & A. Karmakar (2023), [*Cost Projections for Utility-Scale Battery Storage: 2023 Update*](https://www.nrel.gov/docs/fy23osti/85332.pdf) (NREL/TP-6A40-85332) (`1.0%/yr` conservative LFP capacity fade, `15-yr` expected pack lifespan, mid-life pack replacement reserve).
- **Dispatch & Financial Methodology:** Deterministic lookahead TOU arbitrage & demand-window peak shaving (grid pre-charging gated by `R_peak × RTE > R_offpeak`, strict hourly AC/DC power balance, closed-loop cyclic storm energy conservation in Standalone Off-Grid mode), standard discounted cash flow (**NPV**), levelized cost of energy (**LCOE**), fixed-rate solar loan amortization with dealer-fee gross-up and Month-18 incentive re-amortization, and [U.S. EIA Electric Power Monthly](https://www.eia.gov/electricity/monthly/) historical electricity escalation context.

### Utility Tariffs & Rate Plans (All 50 US States + DC)
Implemented in [`src/data/utilities/`](./src/data/utilities/):

Free The Sun runs offline-first without requiring a paid rate API—all **153 US utilities (227 rate plans)** are stored as an audited static TypeScript catalog in `src/data/utilities/{west,south,midwest,northeast}.ts`. Rate structures (base charges, seasonal months, 2-/3-period TOU windows, inclining/declining block tiers, seasonal demand charges, holiday off-peak exemptions, net metering, and Net Billing export rates) were compiled and verified for 2025–2026 from each utility's **official published tariff schedules**, state Public Utility Commission (PUC) filings, and cross-referenced against public national utility rate databases:

- **[NREL / OpenEI U.S. Utility Rate Database (URDB)](https://openei.org/wiki/Utility_Rate_Database)** — National open-data repository of US electric utility tariff structures
- **[DSIRE (Database of State Incentives for Renewables & Efficiency)](https://www.dsireusa.org/)** — NC Clean Energy Technology Center database of state net metering, Net Billing, and solar export policies
- **[U.S. EIA Form 861](https://www.eia.gov/electricity/data/eia861/)** — Utility service territory coverage and residential rate benchmarks
- **[CPUC Net Billing Tariff (NEM 3.0 / Decision D.22-12-056)](https://www.cpuc.ca.gov/nemrevisit)** — California investor-owned utility Net Billing export credit & non-bypassable charge structure
- **[Power to Choose (PUCT / ERCOT)](https://www.powertochoose.org/)** — Texas ERCOT Retail Electric Provider (REP) solar buyback & Free Nights plan structures

> **Note:** Utility tariffs, fuel cost adjustments, and riders change periodically. Always confirm exact current rates on your utility bill—every built-in plan can be edited or supplemented directly in Step 03's **Manage / Edit Rate Plans** modal.

<details>
<summary><strong>West (AK, AZ, CA, CO, HI, ID, MT, NM, NV, OR, UT, WA, WY) — 69 utilities</strong></summary>

| State | Utility Provider | Modeled Rate Plans | Official Source |
| --- | --- | --- | --- |
| AK | Chugach Electric Association | Schedule R | [www.chugachelectric.com](https://www.chugachelectric.com) |
| AK | Golden Valley Electric Association (GVEA) | Schedule R | [www.gvea.com](https://www.gvea.com) |
| AK | Alaska Electric Light & Power (AEL&P) | Schedule 11 | [www.aelp.com](https://www.aelp.com) |
| AZ | Arizona Public Service (APS) | TOU-E (4–7 PM), Rate R-3 (TOU + Demand) | [www.aps.com](https://www.aps.com) |
| AZ | Salt River Project (SRP) | Plan E-27, Plan E-26 | [www.srpnet.com](https://www.srpnet.com) |
| AZ | Tucson Electric Power (TEP) | Schedule R-TOU, Schedule R-01 | [www.tep.com](https://www.tep.com) |
| CA | Pacific Gas & Electric (PG&E) | Schedule E-ELEC, Schedule E-TOU-C | [www.pge.com](https://www.pge.com) |
| CA | Southern California Edison (SCE) | TOU-D-PRIME, TOU-D-4-9PM | [www.sce.com](https://www.sce.com) |
| CA | San Diego Gas & Electric (SDG&E) | Schedule EV-TOU-5, Schedule TOU-DR1 | [www.sdge.com](https://www.sdge.com) |
| CA | Los Angeles Dept. of Water & Power (LADWP) | Schedule R-1A, Schedule R-1B | [www.ladwp.com](https://www.ladwp.com) |
| CA | Sacramento Municipal Utility District (SMUD) | Rate R-TOD / SSR | [www.smud.org](https://www.smud.org) |
| CO | Xcel Energy (Public Service Co. of Colorado) | Rate RE-TOU, Rate R-OO | [co.my.xcelenergy.com](https://co.my.xcelenergy.com) |
| CO | Black Hills Energy (Colorado Electric) | Schedule RS-1, Schedule R-TOU | [www.blackhillsenergy.com](https://www.blackhillsenergy.com) |
| CO | Colorado Springs Utilities | Rate ETR, Rate E1R | [www.csu.org](https://www.csu.org) |
| CO | Fort Collins Utilities | Schedule R-TOD | [www.fcgov.com/utilities](https://www.fcgov.com/utilities) |
| CO | Longmont Power & Communications | Schedule R | [www.longmontcolorado.gov](https://www.longmontcolorado.gov) |
| CO | Loveland Water & Power | Schedule R | [www.lovelandwaterandpower.org](https://www.lovelandwaterandpower.org) |
| CO | Estes Park Power & Communications | Schedule R | [www.estes.org](https://www.estes.org) |
| CO | City of Fountain Utilities | Schedule R | [www.fountaincolorado.org](https://www.fountaincolorado.org) |
| CO | City of Glenwood Springs Electric | Schedule R | [www.cogs.us](https://www.cogs.us) |
| CO | City of Aspen Electric | Schedule R | [www.aspen.gov](https://www.aspen.gov) |
| CO | City of Gunnison Electric | Schedule R | [www.gunnisonco.gov](https://www.gunnisonco.gov) |
| CO | City of Delta Municipal Light & Power | Schedule R | [www.cityofdelta.net](https://www.cityofdelta.net) |
| CO | City of Fort Morgan Electric | Schedule R | [www.cityoffortmorgan.com](https://www.cityoffortmorgan.com) |
| CO | Lamar Light & Power | Schedule R | [www.lamarlightandpower.com](https://www.lamarlightandpower.com) |
| CO | City of La Junta Electric | Schedule R | [lajuntacolorado.org](https://lajuntacolorado.org) |
| CO | City of Trinidad Electric | Schedule R | [www.trinidad.co.gov](https://www.trinidad.co.gov) |
| CO | City of Burlington Municipal Electric | Schedule R | [www.burlingtoncolo.com](https://www.burlingtoncolo.com) |
| CO | CORE Electric Cooperative | Schedule R, Rate AT | [core.coop](https://core.coop) |
| CO | United Power | Schedule R-1, Schedule RTD1 | [www.unitedpower.com](https://www.unitedpower.com) |
| CO | Poudre Valley REA (PVREA) | Schedule A, Schedule ATOU | [pvrea.coop](https://pvrea.coop) |
| CO | Mountain View Electric Association (MVEA) | Rate 16.01, Rate 16.02 | [www.mvea.coop](https://www.mvea.coop) |
| CO | Holy Cross Energy | Schedule R, Schedule R-TOU | [www.holycross.com](https://www.holycross.com) |
| CO | La Plata Electric Association (LPEA) | Schedule A-10, Schedule RTOU-15 | [lpea.coop/rates](https://lpea.coop/rates) |
| CO | Delta-Montrose Electric Association (DMEA) | Rate RES10 | [www.dmea.com](https://www.dmea.com) |
| CO | Grand Valley Power | Rate GS-TOU/D | [gvp.org](https://gvp.org) |
| CO | Yampa Valley Electric Association (YVEA) | Schedule R, Schedule R-TOU | [www.yvea.com](https://www.yvea.com) |
| CO | Mountain Parks Electric (MPE) | Schedule R, Schedule R-TOU | [www.mpei.com](https://www.mpei.com) |
| CO | San Miguel Power Association (SMPA) | Schedule R-TOU, Schedule R-Demand | [www.smpa.com](https://www.smpa.com) |
| CO | Gunnison County Electric Association (GCEA) | Schedule R, Schedule R-TOU | [www.gcea.coop](https://www.gcea.coop) |
| CO | Empire Electric Association (EEA) | Schedule R, Schedule R-TOU | [eea.coop](https://eea.coop) |
| CO | San Luis Valley Rural Electric Cooperative (SLVREC) | Schedule A, Schedule A-TOD | [www.slvrec.com](https://www.slvrec.com) |
| CO | San Isabel Electric Association (SIEA) | Classic Rate, Time-of-Day | [siea.com](https://siea.com) |
| CO | Sangre de Cristo Electric Association (SDCEA) | Rate 1, Schedule R-TOU | [www.myelectric.coop](https://www.myelectric.coop) |
| CO | White River Electric Association (WREA) | Schedule R | [wrea.org](https://wrea.org) |
| CO | Morgan County REA (MCREA) | Schedule R, Schedule R-TOU | [www.mcrea.org](https://www.mcrea.org) |
| CO | Highline Electric Association | Schedule R | [www.hea.coop](https://www.hea.coop) |
| CO | Y-W Electric Association | Schedule R | [www.ywelectric.coop](https://www.ywelectric.coop) |
| CO | K.C. Electric Association | Schedule R | [kcelectric.coop](https://kcelectric.coop) |
| CO | Southeast Colorado Power Association (SECPA) | Schedule R | [secpa.com](https://secpa.com) |
| HI | Hawaiian Electric (HECO / MECO / HELCO) | Schedule ARD TOU-R, Schedule R | [www.hawaiianelectric.com](https://www.hawaiianelectric.com) |
| HI | Kauai Island Utility Cooperative (KIUC) | Schedule D | [www.kiuc.coop](https://www.kiuc.coop) |
| ID | Idaho Power | Schedule 1 / 84, Schedule 5 TOU | [www.idahopower.com](https://www.idahopower.com) |
| ID | Avista Utilities (Idaho) | Schedule 1 | [www.myavista.com](https://www.myavista.com) |
| MT | NorthWestern Energy (Montana) | Schedule REDS-1 | [www.northwesternenergy.com](https://www.northwesternenergy.com) |
| MT | Flathead Electric Cooperative | Schedule R-D | [www.flatheadelectric.com](https://www.flatheadelectric.com) |
| NM | PNM (Public Service Company of New Mexico) | Schedule 1A, Schedule 1B TOU | [www.pnm.com](https://www.pnm.com) |
| NM | El Paso Electric (New Mexico) | Rate 01 | [www.epelectric.com](https://www.epelectric.com) |
| NV | NV Energy (Southern Nevada) | Schedule RS (NMR-405), Schedule ORS-TOU | [www.nvenergy.com](https://www.nvenergy.com) |
| NV | NV Energy (Northern Nevada) | Schedule D-1 (NMR-405), Schedule OD-1-TOU | [www.nvenergy.com](https://www.nvenergy.com) |
| OR | Portland General Electric (PGE) | Schedule 7 Basic, Schedule 7 TOD | [portlandgeneral.com](https://portlandgeneral.com) |
| OR | Pacific Power (PacifiCorp Oregon) | Schedule 4, Schedule 4 TOU | [www.pacificpower.net](https://www.pacificpower.net) |
| UT | Rocky Mountain Power (Utah) | Schedule 1 / 137, Schedule 2E TOU | [www.rockymountainpower.net](https://www.rockymountainpower.net) |
| WA | Puget Sound Energy (PSE) | Schedule 7, Schedule 307 TOU | [www.pse.com](https://www.pse.com) |
| WA | Seattle City Light | Schedule RSC, Schedule RST TOU | [www.seattle.gov/city-light](https://www.seattle.gov/city-light) |
| WA | Avista Utilities (Washington) | Schedule 1 | [www.myavista.com](https://www.myavista.com) |
| WA | Clark Public Utilities | Schedule 11 | [www.clarkpublicutilities.com](https://www.clarkpublicutilities.com) |
| WY | Rocky Mountain Power (Wyoming) | Schedule 2 | [www.rockymountainpower.net](https://www.rockymountainpower.net) |
| WY | Black Hills Energy (Cheyenne Light) | Schedule R | [www.blackhillsenergy.com](https://www.blackhillsenergy.com) |

</details>

<details>
<summary><strong>South (AL, AR, DC, DE, FL, GA, KY, LA, MD, MS, NC, OK, SC, TN, TX, VA, WV) — 36 utilities</strong></summary>

| State | Utility Provider | Modeled Rate Plans | Official Source |
| --- | --- | --- | --- |
| AL | Alabama Power | Rate FD, Rate RTA TOU | [www.alabamapower.com](https://www.alabamapower.com) |
| AL | Huntsville Utilities (TVA) | Schedule RS (TVA) | [www.hsvutil.org](https://www.hsvutil.org) |
| AR | Entergy Arkansas | Schedule RS, Schedule RT TOU | [www.entergy-arkansas.com](https://www.entergy-arkansas.com) |
| AR | SWEPCO (Arkansas) | Schedule RS | [www.swepco.com](https://www.swepco.com) |
| DC | Pepco (District of Columbia) | Schedule R, Schedule R-TM TOU | [www.pepco.com](https://www.pepco.com) |
| DE | Delmarva Power (Delaware) | Schedule R, Schedule R-TOU | [www.delmarva.com](https://www.delmarva.com) |
| FL | Florida Power & Light (FPL) | Schedule RS-1, Schedule RTR-1 TOU | [www.fpl.com](https://www.fpl.com) |
| FL | Duke Energy Florida | Schedule RS-1, Schedule RST-1 TOU | [www.duke-energy.com](https://www.duke-energy.com) |
| FL | Tampa Electric (TECO) | Schedule RS | [www.tampaelectric.com](https://www.tampaelectric.com) |
| FL | JEA (Jacksonville Electric Authority) | Schedule RS | [www.jea.com](https://www.jea.com) |
| GA | Georgia Power | Schedule R-27, TOU-REO, TOU-RD (Smart Usage) | [www.georgiapower.com](https://www.georgiapower.com) |
| KY | LG&E / Kentucky Utilities (KU) | Schedule RS / NMS-2, Schedule RTOD-Energy | [lge-ku.com](https://lge-ku.com) |
| LA | Entergy Louisiana / New Orleans | Schedule RS | [www.entergy-louisiana.com](https://www.entergy-louisiana.com) |
| LA | SWEPCO (Louisiana) | Schedule RS | [www.swepco.com](https://www.swepco.com) |
| MD | Baltimore Gas & Electric (BGE) | Schedule R, Schedule RL TOU | [www.bge.com](https://www.bge.com) |
| MD | Pepco (Maryland) | Schedule R, Schedule R-TM TOU | [www.pepco.com](https://www.pepco.com) |
| MS | Entergy Mississippi | Schedule RS / NDG | [www.entergy-mississippi.com](https://www.entergy-mississippi.com) |
| MS | Mississippi Power | Schedule R-61 | [www.mississippipower.com](https://www.mississippipower.com) |
| NC | Duke Energy Carolinas (NC) | Schedule RSC (Solar Choice), Schedule RS (Bridge) | [www.duke-energy.com](https://www.duke-energy.com) |
| NC | Duke Energy Progress (NC) | Schedule RSC (Solar Choice), Schedule RES | [www.duke-energy.com](https://www.duke-energy.com) |
| OK | Oklahoma Gas & Electric (OG&E) | Schedule R-1, SmartHours R-TOU | [www.oge.com](https://www.oge.com) |
| OK | Public Service Company of Oklahoma (PSO) | Schedule RS | [www.psoklahoma.com](https://www.psoklahoma.com) |
| SC | Dominion Energy South Carolina | Rate 5 / Solar Choice, Rate 8 | [www.dominionenergy.com](https://www.dominionenergy.com) |
| SC | Duke Energy Carolinas (SC) | Schedule RSC (Solar Choice) | [www.duke-energy.com](https://www.duke-energy.com) |
| TN | Nashville Electric Service (NES / TVA) | Schedule RS (TVA) | [www.nespower.com](https://www.nespower.com) |
| TN | Memphis Light, Gas and Water (MLGW / TVA) | Schedule RS (TVA), Schedule RS-TOU (TVA) | [www.mlgw.com](https://www.mlgw.com) |
| TN | Knoxville Utilities Board (KUB / TVA) | Schedule RS (TVA) | [www.kub.org](https://www.kub.org) |
| TX | Oncor Electric Delivery (DFW ERCOT REPs) | ERCOT REP Buyback, ERCOT Free Nights, ERCOT 1:1 Credit Cap | [www.oncor.com](https://www.oncor.com) |
| TX | CenterPoint Energy (Houston ERCOT REPs) | ERCOT REP Buyback, ERCOT Free Nights | [www.centerpointenergy.com](https://www.centerpointenergy.com) |
| TX | Austin Energy | Residential + VoS | [austinenergy.com](https://austinenergy.com) |
| TX | CPS Energy | Schedule R | [www.cpsenergy.com](https://www.cpsenergy.com) |
| TX | El Paso Electric (Texas) | Rate 01 | [www.epelectric.com](https://www.epelectric.com) |
| VA | Dominion Energy Virginia | Schedule 1, Schedule 1G TOU | [www.dominionenergy.com](https://www.dominionenergy.com) |
| VA | Appalachian Power (Virginia) | Schedule RS, Schedule RS-TOU | [www.appalachianpower.com](https://www.appalachianpower.com) |
| WV | Appalachian Power (West Virginia) | Schedule RS | [www.appalachianpower.com](https://www.appalachianpower.com) |
| WV | Mon Power / Potomac Edison (FirstEnergy WV) | Schedule A | [www.firstenergycorp.com](https://www.firstenergycorp.com) |

</details>

<details>
<summary><strong>Midwest (IA, IL, IN, KS, MI, MN, MO, ND, NE, OH, SD, WI) — 27 utilities</strong></summary>

| State | Utility Provider | Modeled Rate Plans | Official Source |
| --- | --- | --- | --- |
| IA | MidAmerican Energy (Iowa) | Schedule RS, Schedule RST TOU | [www.midamericanenergy.com](https://www.midamericanenergy.com) |
| IA | Alliant Energy (Interstate Power & Light — IA) | Schedule RS | [www.alliantenergy.com](https://www.alliantenergy.com) |
| IL | Commonwealth Edison (ComEd) | Rate BES (Supply Credit), Rate BEST (Time-of-Day) | [www.comed.com](https://www.comed.com) |
| IL | Ameren Illinois | Rate DS-1 (Supply Credit) | [www.ameren.com/illinois](https://www.ameren.com/illinois) |
| IN | AES Indiana | Rate RS / Rider EDG | [www.aesindiana.com](https://www.aesindiana.com) |
| IN | Duke Energy Indiana | Rate RS / EDG | [www.duke-energy.com](https://www.duke-energy.com) |
| IN | NIPSCO (Northern Indiana) | Rate 611 / EDG | [www.nipsco.com](https://www.nipsco.com) |
| KS | Evergy (Kansas Central & Metro) | Schedule RS, Schedule RTOU | [www.evergy.com](https://www.evergy.com) |
| MI | DTE Electric | Rate D1.11 (Default TOU), Rate D1.2 (Enhanced TOU) | [www.dteenergy.com](https://www.dteenergy.com) |
| MI | Consumers Energy | Rate RSP (Summer Peak), Rate RD (Nighttime Savers) | [www.consumersenergy.com](https://www.consumersenergy.com) |
| MN | Xcel Energy (Northern States Power — MN) | Schedule A01, Schedule A02 TOU | [mn.my.xcelenergy.com](https://mn.my.xcelenergy.com) |
| MN | Minnesota Power | Schedule 20 | [www.mnpower.com](https://www.mnpower.com) |
| MO | Ameren Missouri | Rate 1(M) Basic, Evening/Morning Savers | [www.ameren.com/missouri](https://www.ameren.com/missouri) |
| MO | Evergy (Missouri Metro & West) | Default TOU (4–8 PM) | [www.evergy.com](https://www.evergy.com) |
| ND | Xcel Energy (North Dakota) | Schedule D01 | [nd.my.xcelenergy.com](https://nd.my.xcelenergy.com) |
| ND | Montana-Dakota Utilities (MDU — ND) | Rate 10 | [www.montana-dakota.com](https://www.montana-dakota.com) |
| NE | Omaha Public Power District (OPPD) | Rate 110 | [www.oppd.com](https://www.oppd.com) |
| NE | Lincoln Electric System (LES) | Schedule R | [www.les.com](https://www.les.com) |
| NE | Nebraska Public Power District (NPPD) | Schedule R | [www.nppd.com](https://www.nppd.com) |
| OH | AEP Ohio | Schedule RS (NEMS) | [www.aepohio.com](https://www.aepohio.com) |
| OH | FirstEnergy Ohio (Illuminating Co. / Ohio Edison / Toledo Edison) | Schedule RS (NEMS) | [www.firstenergycorp.com](https://www.firstenergycorp.com) |
| OH | Duke Energy Ohio | Rate RS (NEMS) | [www.duke-energy.com](https://www.duke-energy.com) |
| SD | Xcel Energy (South Dakota) | Schedule E01 | [sd.my.xcelenergy.com](https://sd.my.xcelenergy.com) |
| SD | Black Hills Energy (South Dakota) | Schedule RS | [www.blackhillsenergy.com](https://www.blackhillsenergy.com) |
| WI | We Energies | Schedule Rg-1, Schedule Rg-2 TOU | [www.we-energies.com](https://www.we-energies.com) |
| WI | Madison Gas and Electric (MGE) | Schedule Rg-1, Schedule Rg-2A TOU | [www.mge.com](https://www.mge.com) |
| WI | Alliant Energy (Wisconsin Power & Light) | Schedule Rg-1, Schedule Rg-5 TOU | [www.alliantenergy.com](https://www.alliantenergy.com) |

</details>

<details>
<summary><strong>Northeast (CT, MA, ME, NH, NJ, NY, PA, RI, VT) — 21 utilities</strong></summary>

| State | Utility Provider | Modeled Rate Plans | Official Source |
| --- | --- | --- | --- |
| CT | Eversource Connecticut (CL&P) | Rate 1 (RRES Netting), Rate 7 TOU | [www.eversource.com](https://www.eversource.com) |
| CT | United Illuminating (UI) | Rate R (RRES Netting) | [www.uinet.com](https://www.uinet.com) |
| MA | Eversource Massachusetts | Rate R-1 | [www.eversource.com](https://www.eversource.com) |
| MA | National Grid Massachusetts | Rate R-1 | [www.nationalgridus.com](https://www.nationalgridus.com) |
| ME | Central Maine Power (CMP) | Schedule A, Schedule A-TOU | [www.cmpco.com](https://www.cmpco.com) |
| ME | Versant Power (Maine) | Schedule A-1 | [www.versantpower.com](https://www.versantpower.com) |
| NH | Eversource New Hampshire | Rate R (NEM 2.0) | [www.eversource.com](https://www.eversource.com) |
| NH | Liberty Utilities / Unitil (New Hampshire) | Rate D (NEM 2.0) | [new-hampshire.libertyutilities.com](https://new-hampshire.libertyutilities.com) |
| NJ | PSE&G (Public Service Electric & Gas — NJ) | Schedule RS, Schedule RS-TOU-3P | [nj.pseg.com](https://nj.pseg.com) |
| NJ | Jersey Central Power & Light (JCP&L) | Schedule RS | [www.firstenergycorp.com](https://www.firstenergycorp.com) |
| NJ | Atlantic City Electric (ACE) | Schedule RS | [www.atlanticcityelectric.com](https://www.atlanticcityelectric.com) |
| NY | Consolidated Edison (ConEd) | Schedule SC-1, SC-1 Rate III TOU | [www.coned.com](https://www.coned.com) |
| NY | PSEG Long Island | Rate 180, Rate 194 TOU (Default) | [www.psegliny.com](https://www.psegliny.com) |
| NY | National Grid (Upstate New York) | Schedule SC-1 | [www.nationalgridus.com](https://www.nationalgridus.com) |
| NY | NYSEG / RG&E (Avangrid NY) | Schedule SC-1 | [www.nyseg.com](https://www.nyseg.com) |
| PA | PECO Energy | Rate R, Rate R-TOU | [www.peco.com](https://www.peco.com) |
| PA | PPL Electric Utilities | Rate RS, Rate RS-TOU | [www.pplelectric.com](https://www.pplelectric.com) |
| PA | Duquesne Light | Rate RS | [www.duquesnelight.com](https://www.duquesnelight.com) |
| PA | FirstEnergy PA (West Penn / Met-Ed / Penelec) | Rate RS | [www.firstenergycorp.com](https://www.firstenergycorp.com) |
| RI | Rhode Island Energy | Rate A-16 | [www.rienergy.com](https://www.rienergy.com) |
| VT | Green Mountain Power (GMP) | Rate 1, Rate 11 TOU | [greenmountainpower.com](https://greenmountainpower.com) |

</details>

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

### Continuous Integration, Security & GitHub Pages Deployment (Included)
This repository ships with native GitHub security & CI/CD workflows (zero extra npm dependencies):

1. **Pull Requests & Pushes to `main` ([`ci-deploy.yml`](./.github/workflows/ci-deploy.yml)):** Runs `test` (`npm ci`, `npm audit --omit=dev --audit-level=info`, `npm run typecheck`, `npm test`, and `npm run build`), `security` (full-tree `npm audit --package-lock-only --audit-level=info`), and on PRs `dependency-review` (`actions/dependency-review-action@v5` blocking new CVEs or AGPL-incompatible licenses).
2. **CodeQL SAST & Quality ([`codeql.yml`](./.github/workflows/codeql.yml)):** Runs native GitHub CodeQL (`security-extended,security-and-quality` for TypeScript/JavaScript + `security-extended` for GitHub Actions workflows) on pushes, PRs, and Mondays at `08:17 UTC`.
3. **Weekly CVE Scan & Dependabot ([`dependabot.yml`](./.github/dependabot.yml)):** Runs `security` every Monday at `08:00 UTC` and opens automated Dependabot PRs for npm packages and GitHub Actions updates.
4. **GitHub Pages Deployment:** Once `test` passes on `main` (or manual `workflow_dispatch`), `deploy` uses `actions/configure-pages` to automatically detect the site's base path (`/free-the-sun/` on default GitHub Pages, or `/` if a custom domain is later attached), builds `dist/` with `VITE_BASE_PATH`, adds `.nojekyll`, and deploys via `actions/deploy-pages`.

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
- **[TODO.md](./TODO.md)** — Planned future enhancements (3D horizon shading, ground mount, roof keep-out zones, and inverter topology modeling).

---

## License

Copyright © 2026 Evan Sneath.

Free The Sun is licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** with **Section 7 Additional Terms** requiring preservation of attribution and legal notices in deployed interfaces (no commercial white-labeling or rebranding).

- Full license text: [LICENSE](./LICENSE)
- Attribution & additional terms: [NOTICE](./NOTICE)
- Support development: [GitHub Sponsors](https://github.com/sponsors/evansneath)
