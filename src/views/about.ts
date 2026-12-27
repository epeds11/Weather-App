import { h } from '../dom';
import { openSheet } from '../sheet';
import { installSteps, type Platform } from './install';

const link = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

export function openAbout(platform: Platform, installed: boolean): void {
  openSheet('About The Weather', [
    h('div', { cls: 'notice' }, h('b', null, 'This app cannot alert you when it is closed.'), h('p', null, 'Keep government emergency alerts turned on in your phone settings, and do not rely on this app alone for tornado or flood warnings.')),
    installed ? null : installSteps(platform),
    h('h3', null, 'About the radar'),
    h('p', null, 'Observed frames are real radar, one every 5 minutes. While playing, neighboring scans are blended so storms move smoothly, and when paused you see the scan itself. If the usual radar source is down, NOAA’s own radar takes over for about two hours each way. The forecast starts by moving that radar the way it is going, then gradually hands over to the HRRR weather model, which is updated hourly and takes over fully about four hours ahead. It shows the general pattern, not the exact place or minute a storm will arrive, and it gets less certain further ahead.'),
    h('p', null, 'Faint echoes are hidden because they are mostly birds, insects and ground clutter.'),
    h('p', null, 'Colors show the type: green to red for rain, blue for snow, purple for sleet, pink for ice (freezing rain). For the past two hours, rain and snow come from the NOAA observed precipitation type map. Sleet, ice, and anything earlier are worked out with help from the HRRR model, so the exact line between rain and snow is an estimate.'),
    h('p', null, 'The Layers button switches the map to clouds, temperature or wind, each with 6 past hours and 12 forecast hours. It also has switches for alert areas, hurricanes and the color key. Tap Radar at the bottom to go back to the radar. Past clouds come from satellite, and past temperature and wind from airport stations. The forecasts come from NOAA\'s National Blend of Models, which combines many forecasts. Forecast clouds show how much of the sky will be covered, so they look softer than the satellite. Your alerts always stay on the Today tab.'),
    h('h3', null, 'Hurricanes'),
    h('p', null, 'Active hurricanes and tropical storms in the Atlantic and the eastern and central Pacific come from the National Hurricane Center. The map shows only a small symbol where each one is. Tap it for its name, wind speed, cone and forecast path, or find it under Layers. The cone shows where the center will probably go, not how large the storm is, and dangerous weather often reaches far outside it. Follow local officials and official advisories for decisions.'),
    h('p', null, 'Alert areas on the map cover the state of your saved place and the states around it.'),
    h('h3', null, 'The moving sky'),
    h('p', null, 'The sky behind the current weather follows the latest conditions: sun or moon, clouds, rain, snow, fog, wind and storms. The sky turns orange and pink around sunrise and sunset, and the moon shows its real phase. To keep the sky still, turn on Reduce Motion (iPhone) or Remove animations (Android) in your phone settings.'),
    h('h3', null, 'Rain timing'),
    h('p', null, 'A box appears at the top of Today when rain or snow is coming, and stays away when none is expected. It follows the radar echoes for the first two hours, then uses the HRRR model. When tested on past storms, rain from organized storms started within 15 minutes of the time shown about half the time. Storms that pop up suddenly, as on summer afternoons, usually give no notice, so an empty spot is never a promise that it will stay dry.'),
    h('h3', null, 'Storm totals and severe storms'),
    h('p', null, 'Storm totals are the National Weather Service forecast of snow, ice and rain, and appear when a storm worth planning for is within about four days. The severe storm outlook comes from NOAA\'s Storm Prediction Center and appears when there is a risk in the next three days. It covers a wide area and is not a warning.'),
    h('h3', null, 'Who makes the forecast'),
    h('p', null, 'Daily and hourly forecasts come from the National Weather Service office responsible for each place you save. The app finds that office by itself. Its forecasters also write notes about what they expect and how sure they are, which you can open from the Today, Daily and Hourly tabs.'),
    h('p', null, 'That forecast covers about 7 days. Days 8 to 14 on the Daily tab average about 100 computer forecasts from the European weather center, half of them made with AI. Checked against a year of past forecasts, no other source tried did better. It is still a rough guide: temperatures that far out miss by about 5 degrees on average.'),
    h('p', null, 'Each low is for the night that follows the day, even though the coldest hour is usually early the next morning.'),
    h('h3', null, 'Warnings'),
    h('p', null, 'The Today tab lists every active alert for your saved place, then any others in the same county, marked with how far away they are.'),
    h('h3', null, 'Past weather'),
    h('p', null, 'The History tab covers the past 30 days and the year so far. Rain is measured at a reliable rain gauge when there is one within 3 miles. Otherwise it is estimated from radar and gauges, which is usually closer to the truth than a gauge farther away. Snow is measured by hand by an observer when there is a reliable one within 10 miles, and otherwise comes from the NOAA snowfall estimate. Ice comes from airport sensors. The figures are early ones and can be corrected later. "This year" uses the same rules, and compares rain with the usual amount. Snowfall is new snow measured before it melts.'),
    h('h3', null, 'Cities and zip codes'),
    h('p', null, 'The National Weather Service forecasts in squares about 1.5 miles wide. A zip code picks the square nearest that zip, which helps most in big cities, hills and near the coast. Current conditions still come from the nearest weather station, and air quality covers a much wider area.'),
    h('h3', null, 'Your privacy'),
    h('p', null, 'No account, no tracking, and the app never asks for your location. Your cities are saved only on this phone. To get a forecast, the coordinates of a saved city are sent to the weather services below.'),
    h('h3', null, 'Data sources'),
    h('ul', { cls: 'credits' },
      h('li', null, link('https://mesonet.agron.iastate.edu/', 'Iowa Environmental Mesonet'), ', Iowa State University: radar and HRRR images, recolored here, station readings, storm outlooks and daily weather records'),
      h('li', null, link('https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals', 'NOAA U.S. Climate Normals'), ', 1991 to 2020: usual snowfall'),
      h('li', null, link('https://www.weather.gov/', 'National Weather Service'), ' and NOAA: forecasts, conditions, warnings, storm outlooks, observed precipitation type (MRMS), GOES satellite pictures, the National Blend of Models, and the HRRR model'),
      h('li', null, link('https://www.nhc.noaa.gov/', 'National Hurricane Center'), ' and Central Pacific Hurricane Center: storm tracks, cones, watches and warnings'),
      h('li', null, link('https://www.cocorahs.org/', 'CoCoRaHS'), ' volunteers: daily snow and rain measurements'),
      h('li', null, link('https://open-meteo.com/', 'Open-Meteo'), ' (CC BY 4.0): city search, air quality, UV and days 8 to 14, using forecasts from ECMWF. Air data from CAMS'),
      h('li', null, link('https://www.geonames.org/', 'GeoNames'), ' (CC BY 4.0) and the US Census Bureau: city names and zip code locations'),
      h('li', null, link('https://openfreemap.org/', 'OpenFreeMap'), ', © ', link('https://www.openmaptiles.org/', 'OpenMapTiles'), ', data from ', link('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), ': base map, recolored here'),
    ),
    h('p', { cls: 'fine' }, 'A personal project. Not affiliated with or endorsed by any of these organizations, or by any weather company.'),
  ].filter((x): x is NonNullable<typeof x> => x !== null));
}
