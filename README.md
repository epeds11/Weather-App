# The Weather

A radar and forecast app for US cities, made for phones. No account, no server, no tracking.

| Phone | Link |
|---|---|
| iPhone | https://epeds11.github.io/Weather-App/iphone/ |
| Android | https://epeds11.github.io/Weather-App/android/ |

Both links run the same app. Only the install steps differ. On iPhone, add your cities **after** adding the app to the Home Screen, because the installed app keeps its own list.

## What it does

- **History:** the past week or month, with daily rain, snow and ice in inches, from rain gauges, radar, observers and airports, and this year's rain compared with normal and snowfall by month, plus a graph of highs and lows next to what is usual
- **Local forecasters:** names the National Weather Service office behind each forecast and shows its written discussion
- **Places:** search by city or zip code
- **Today:** current conditions over a moving sky that matches the weather and turns orange and pink at sunrise and sunset, how today compares with yesterday, the next big change ahead, when rain or snow will start or stop over the next three hours, warnings, storm totals, the severe storm outlook, UV, a sun and moon card, the next 24 hours, and a radar preview
- **Daily:** 14-day forecast, with each day's high and the low of the night that follows. Days 1 to 7 are the National Weather Service forecast
- **Hourly:** about 6 days, hour by hour, with a 48-hour graph that switches between temperature, wind, and rain and snow amounts
- **Radar:** 6 hours of observed radar and 12 hours of forecast radar on one timeline (the forecast starts from the real radar's movement and hands over to the HRRR model), with warnings you can tap and rain, snow, sleet and ice colors, plus clouds, temperature and wind layers with past and forecast hours. In storm season it marks hurricanes and tropical storms with a small symbol. Tapping one brings up its cone, forecast path, winds, watches and warnings
- **Air Quality:** air quality now, the past week, and about 4 days ahead, with a link to official AirNow readings

## Days 8 to 14

The National Weather Service forecast stops at about 7 days. To pick a source for the rest, past forecasts were scored against what 24 airports around the US recorded. This is the average miss for highs and overnight lows, in degrees, over 22 start dates from May to November 2026. The first column covers days 8 to 11, where every source has a forecast:

| Source | Days 8 to 11 | Days 8 to 14 |
|---|---|---|
| **ECMWF ensemble and AI ensemble averaged, lined up with the official forecast (used)** | **4.1** | **4.4** |
| National Blend of Models (ends at day 11) | 4.2 | - |
| US ensemble average (GEFS) | 4.8 | 5.0 |
| Normal for the date | 5.3 | 5.6 |
| Single run of the US model (GFS) | 6.1 | 6.3 |

In this test the National Blend stood in for the official forecast when lining up. Over 37 start dates covering a full year, the ranking of the models was the same. Chances of rain are adjusted to match how often it really rained.

## Limits


- It cannot alert you when it is closed. Keep emergency alerts turned on in your phone settings.
- Forecast radar shows the general pattern, not exact storm positions.
- Rain timing follows radar echoes. It works best for organized storms and usually misses ones that pop up suddenly.
- Radar, rain timing and the severe storm outlook cover the lower 48 states.
- Air quality numbers are model estimates for a wide area and can miss local smoke.

Your cities are stored only on your phone. They are never in this repository.

## Publishing

One-time setup: in the repository's **Settings → Pages**, set **Source** to **GitHub Actions**. After that, every change merged to `main` is tested and published automatically.

## Working on it

```
npm install
npm run dev      # then open /android/ or /iphone/
npm test
npm run build
```

`tools/zips.mjs` rebuilds the zip code list. `tools/stations.mjs` rebuilds the list of snow observers and airports; run it about once a year, giving three recent winter dates. `tools/snow-normals.mjs` rebuilds the usual snowfall list, needed only when NOAA puts out new normals. `tools/icons.cjs` redraws the app icons from `tools/icon.svg`.

## Data

- [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/): radar mosaics, HRRR model images, station readings, storm outlooks and daily records
- [NOAA U.S. Climate Normals](https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals), 1991 to 2020: usual snowfall
- [National Weather Service](https://www.weather.gov/) / NOAA: forecasts, conditions, warnings, HRRR
- [Open-Meteo](https://open-meteo.com/) (CC BY 4.0, non-commercial use): city search, air quality and UV, using CAMS data, and days 8 to 14, using ECMWF ensemble forecasts
- [GeoNames](https://www.geonames.org/) (CC BY 4.0) and the US Census Bureau: city names and zip code locations
- [OpenFreeMap](https://openfreemap.org/), © [OpenMapTiles](https://www.openmaptiles.org/), data from [OpenStreetMap](https://www.openstreetmap.org/copyright)

A personal project, not affiliated with any of these organizations or any weather company.
