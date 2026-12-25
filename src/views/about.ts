import { h } from '../dom';
import { openSheet } from '../sheet';
import { installSteps, type Platform } from './install';

const link = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

export function openAbout(platform: Platform, installed: boolean): void {
  openSheet('About The Weather', [
    h('div', { cls: 'notice' }, h('b', null, 'This app cannot alert you when it is closed.'), h('p', null, 'Keep government emergency alerts turned on in your phone settings, and do not rely on this app alone for tornado or flood warnings.')),
    installed ? null : installSteps(platform),
    h('h3', null, 'About the radar'),
    h('p', null, 'Observed frames are real radar. Forecast frames come from the HRRR weather model, which is updated hourly. They show the general pattern, not the exact place or minute a storm will arrive, and they get less certain further ahead.'),
    h('p', null, 'Faint echoes are hidden because they are mostly birds, insects and ground clutter. Both kinds of frame use the same colors, so snow is not colored differently from rain.'),
    h('h3', null, 'Your privacy'),
    h('p', null, 'No account, no tracking, and the app never asks for your location. Your cities are saved only on this phone. To get a forecast, the coordinates of a saved city are sent to the weather services below.'),
    h('h3', null, 'Data sources'),
    h('ul', { cls: 'credits' },
      h('li', null, link('https://mesonet.agron.iastate.edu/', 'Iowa Environmental Mesonet'), ', Iowa State University: radar and HRRR images, recolored here'),
      h('li', null, link('https://www.weather.gov/', 'National Weather Service'), ' and NOAA: forecasts, conditions, warnings, and the HRRR model'),
      h('li', null, link('https://open-meteo.com/', 'Open-Meteo'), ' (CC BY 4.0): city search and air quality. Air data from CAMS; city names from GeoNames'),
      h('li', null, link('https://openfreemap.org/', 'OpenFreeMap'), ', © ', link('https://www.openmaptiles.org/', 'OpenMapTiles'), ', data from ', link('https://www.openstreetmap.org/copyright', 'OpenStreetMap'), ': base map, recolored here'),
    ),
    h('p', { cls: 'fine' }, 'A personal project. Not affiliated with or endorsed by any of these organizations, or by any weather company.'),
  ].filter((x): x is NonNullable<typeof x> => x !== null));
}
