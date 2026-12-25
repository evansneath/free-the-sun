export interface GlossaryEntry {
  /** Full human-readable name shown at the top of the hover definition card */
  title: string
  /** Plain-English explanation tailored for homeowners */
  definition: string
}

export const GLOSSARY = {
  tmy: {
    title: 'TMY — Typical Meteorological Year',
    definition:
      'A 365-day (8,760-hour) weather profile stitched from multi-year local historical sunlight, temperature, wind, and snowfall data to represent a typical year at your exact coordinates.',
  },
  azimuth: {
    title: 'Azimuth (Compass Facing)',
    definition:
      'The compass direction a roof surface faces, measured clockwise from true North: 0° = North, 90° = East, 180° = South (best annual output in the Northern Hemisphere), and 270° = West.',
  },
  pitch: {
    title: 'Roof Pitch / Tilt',
    definition:
      'The steepness of your roof surface in degrees from flat (0°) or rise-over-12 (e.g., 6/12 = 26.6°). Steeper pitches favor low winter sun and shed snow faster; flatter roofs capture more midday summer sun.',
  },
  setback: {
    title: 'Fire-Code Edge Setback',
    definition:
      'Required clear walkway margin around roof edges, ridges, and eaves (typically 18"–36") for firefighter access. Solar panels cannot be placed inside setback zones.',
  },
  'specific-yield': {
    title: 'Specific Yield (kWh/kW·yr)',
    definition:
      'Annual electricity (kWh) produced per 1 kW of solar panels installed on that roof face. Typical US roofs produce ~1,100–1,800+ kWh/kW·yr depending on latitude, sun, tilt, azimuth, and shade.',
  },
  'sun-altitude': {
    title: 'Solar Altitude',
    definition:
      'How high the sun sits above the horizon in degrees (0° at sunrise/sunset, up to 90° directly overhead). Winter sun sits much lower, so southern trees or buildings cast longer shadows.',
  },
  tou: {
    title: 'TOU — Time-of-Use Rate',
    definition:
      'A utility rate plan where electricity prices change by hour of day—costing more during high-demand On-Peak windows (often 4–9 PM) and less during Off-Peak overnight or midday hours.',
  },
  nem: {
    title: 'Net Metering (1:1 NEM)',
    definition:
      'Utility billing where surplus solar exported to the grid earns 1:1 retail kWh or dollar credits that roll forward to offset electricity you draw later at night or in winter.',
  },
  'net-billing': {
    title: 'Net Billing (NEM 3.0 / Avoided Cost)',
    definition:
      'An export tariff (such as California NEM 3.0) where exported solar is credited immediately at low wholesale avoided-cost rates (~3–8¢/kWh) rather than full retail rates—making batteries much more valuable.',
  },
  nbc: {
    title: 'NBC — Non-Bypassable Charges',
    definition:
      'Small per-kWh utility grid and public-purpose fees charged on every kWh imported from the grid that solar export credits cannot offset.',
  },
  'zero-export': {
    title: 'Zero-Export (Non-Export)',
    definition:
      'Grid-connected operation where your inverter throttles ("curtails") excess solar so 0 kWh flows back to the utility grid—used when export is prohibited or pays $0.',
  },
  'off-grid': {
    title: 'Standalone Off-Grid',
    definition:
      'Fully disconnected from the electric utility ($0 monthly bill). Requires oversized winter solar, multi-day battery storage, and typically a backup generator for extended cloudy storms.',
  },
  'demand-charge': {
    title: 'Peak Demand Charge ($/kW)',
    definition:
      'A monthly utility fee based on your single highest-power hour (or 15–60 min peak) of grid draw during the billing window—even if that spike only happened once all month.',
  },
  'true-up': {
    title: 'Annual True-Up (Reconciliation)',
    definition:
      'The yearly date when your utility settles leftover banked solar credits—typically paying out net surplus at a lower wholesale avoided-cost rate or resetting the credit bank.',
  },
  vpp: {
    title: 'VPP — Virtual Power Plant',
    definition:
      'A utility program that pays you an annual credit or per-event bonus for letting the utility temporarily draw power from your home battery during peak regional grid emergencies.',
  },
  soc: {
    title: 'SoC — State of Charge',
    definition:
      'Your battery’s current stored energy level shown from 0% (empty) to 100% (full), just like a fuel gauge.',
  },
  curtailment: {
    title: 'Solar Curtailment',
    definition:
      'Potential solar power intentionally throttled away by the inverter because your home load is met, your battery is full, and grid export is disabled (Zero-Export or Off-Grid).',
  },
  'kw-vs-kwh': {
    title: 'kW vs. kWh',
    definition:
      'kW (kilowatt) measures instantaneous power flow (like mph), while kWh (kilowatt-hour) measures total energy used or stored over time (like miles driven). Running a 2 kW load for 3 hours uses 6 kWh.',
  },
  'p10-p90': {
    title: 'P10 / P50 / P90 Confidence Bands',
    definition:
      'Outcome range across weather and rate uncertainty: P50 is the expected median; P10 is a conservative floor (90% chance of beating it: -8% solar, slower rate inflation, higher wear); P90 is an optimistic upside case (+8% solar, faster rate inflation).',
  },
  npv: {
    title: 'NPV — Net Present Value',
    definition:
      'Translates 25 years of future utility savings and payments into today’s dollars after accounting for what your money could earn invested elsewhere. Positive (+$) means solar beats that alternative investment.',
  },
  irr: {
    title: 'IRR — Internal Rate of Return',
    definition:
      'The effective annualized, tax-free compound return rate (%) earned by your upfront solar investment over 25 years—comparable directly to stock market or bond yields.',
  },
  roi: {
    title: 'ROI — Return on Investment',
    definition:
      'Total 25-year net profit divided by total capital spent (net upfront cost plus any mid-life battery swap), expressed as a percentage.',
  },
  lcoe: {
    title: 'Effective Solar Cost (LCOE)',
    definition:
      'Levelized Cost of Energy: total 25-year system cost divided by total 25-year solar kWh produced, giving a true ¢/kWh price to compare directly against your utility rate.',
  },
  apr: {
    title: 'APR — Annual Percentage Rate',
    definition:
      'The yearly interest rate charged on your financed solar loan balance. Watch out for low-APR installer loans that bundle an upfront dealer fee into the loan principal.',
  },
  'dealer-fee': {
    title: 'Solar Loan Dealer Fee',
    definition:
      'An upfront origination markup (often 15%–30%) rolled directly into the loan principal by solar lenders in exchange for advertising a lower APR—raising your true cost of borrowing.',
  },
  degradation: {
    title: 'PV Degradation & Battery Fade',
    definition:
      'Gradual output wear over time: modern solar panels typically lose ~0.45%–0.5%/yr of power output, while LFP home batteries lose ~1%/yr of usable storage capacity.',
  },
  rte: {
    title: 'Round-Trip Efficiency (RTE)',
    definition:
      'Percentage of stored battery energy returned after charging and discharging conversion losses (e.g., 89% means storing 10 kWh delivers 8.9 kWh back to your home).',
  },
  'hybrid-inverter': {
    title: 'Hybrid Inverter & DC Expansion',
    definition:
      'A combined solar + battery inverter that lets lower-cost DC battery packs share one inverter’s AC output and PV input cap—versus stacking separate full inverter+battery units.',
  },
  autonomy: {
    title: 'Off-Grid Autonomy',
    definition:
      'Percentage of annual household electricity supplied solely by solar and batteries without backup generator runtime, plus how many consecutive winter days your battery bank covers.',
  },
  'load-shed': {
    title: 'Load-Shed Essential Home Load',
    definition:
      'Estimated average household power during a grid outage after turning off non-essential heavy loads (EV charging, hot tub, sauna, dryer) while keeping fridge, lights, internet, and critical heating/water running.',
  },
  'dual-fuel': {
    title: 'Dual-Fuel HVAC',
    definition:
      'An electric heat pump paired with a gas or propane furnace backup: the heat pump runs efficiently in mild shoulder weather while the furnace takes over on freezing winter nights.',
  },
  'degree-days': {
    title: 'Heating & Cooling Degree Days',
    definition:
      'A standard weather metric measuring how far outside temperatures fall below or rise above comfortable indoor temperatures (65°F / 18°C), used to estimate monthly heating and cooling energy.',
  },
  'w-dc': {
    title: 'Watts DC (W DC) & $/W',
    definition:
      'Rated direct-current (DC) power per solar panel under lab test conditions. Solar quotes are commonly compared by installed price per DC watt ($/W) before incentives.',
  },
  're-amortization': {
    title: 'Month-18 Solar Loan Re-Amortization',
    definition:
      'Most solar loans assume you pay down your principal with any upfront tax credits or rebates by Month 18 to keep the advertised lower monthly payment; otherwise the payment steps up.',
  },
  lra: {
    title: 'LRA — Locked Rotor Amps (Motor Surge)',
    definition:
      'The brief split-second starting current spike (at 240V) required to spin up a heavy AC compressor, heat pump, or submersible well pump from a standstill. Exceeding your inverter’s LRA rating trips backup power unless you add a soft starter or stacked inverters.',
  },
  'parasitic-draw': {
    title: 'Battery Standby / Parasitic Draw',
    definition:
      'Continuous 24/7 idle electricity (typically 40–100 W, or ~350–875 kWh/yr) consumed by a hybrid battery inverter, battery management system (BMS), and backup gateway simply to stay online.',
  },
  'thermal-derating': {
    title: 'Cold-Weather Battery Thermal Derating',
    definition:
      'Below ~50°F (10°C), LFP batteries experience higher internal resistance, lower charge acceptance, and active internal cell-heater power draw to protect cells from freezing damage—making indoor or garage placement significantly more efficient in cold climates.',
  },
} as const satisfies Record<string, GlossaryEntry>

export type GlossaryTermId = keyof typeof GLOSSARY
