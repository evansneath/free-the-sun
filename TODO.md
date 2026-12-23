# Free The Sun — TODO

## Future Features
* **Shade, Layout & Inverter Topology**
  * Add 3D obstruction / interactive horizon shading (place trees/buildings with height + deciduous/evergreen toggle on the satellite map, or draw skyline directly on the Sun Path diagram)
  * Add ground mount options for users for whom ground mount is a better choice
  * Add roof keep-out zones (chimneys, skylights, vents) and separate fire-code ridge/pathway vs. eave setbacks
  * Add inverter topology selector (String Inverter, Multi-MPPT Hybrid, Microinverters) with DC/AC ratio clipping and partial-shade string mismatch modeling
* **Load Telemetry & Battery Realism**
  * Add client-side Green Button (CSV/XML) and inverter/battery telemetry CSV import for true historical hourly load curves and 15-minute demand peaks
  * Add Home Envelope / Insulation efficiency selector and Open-Meteo relative-humidity-driven HVAC/humidifier/dehumidifier scaling
  * Add battery standby/parasitic inverter draw (40–100 W idle load), indoor vs. outdoor cold-weather battery thermal derating, and Grid Outage Survival analysis (whole-home vs. critical loads + motor surge check)