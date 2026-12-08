// Actueel weer en verwachting voor Namibië via Open-Meteo (gratis, zonder account of sleutel).
// Privacy: er worden alleen vaste plaatsen en (afgerond op ca. 1 km) de stops uit je reisplan opgevraagd –
// nooit je eigen locatie, naam of andere gegevens. Resultaten worden bewaard zodat ze ook offline zichtbaar zijn.
import { db } from './db.js';

export const WEATHER_PLACES = [
  { id: 'windhoek', name: 'Windhoek', lat: -22.56, lng: 17.08 },
  { id: 'swakopmund', name: 'Swakopmund', lat: -22.68, lng: 14.53 },
  { id: 'sossusvlei', name: 'Sossusvlei', lat: -24.49, lng: 15.80 },
  { id: 'etosha', name: 'Etosha (Okaukuejo)', lat: -19.18, lng: 15.92 },
  { id: 'damaraland', name: 'Damaraland (Twyfelfontein)', lat: -20.59, lng: 14.37 },
  { id: 'luderitz', name: 'Lüderitz', lat: -26.65, lng: 15.15 },
  { id: 'fishriver', name: 'Fish River Canyon', lat: -27.62, lng: 17.72 },
  { id: 'keetmanshoop', name: 'Keetmanshoop', lat: -26.58, lng: 18.13 },
  { id: 'opuwo', name: 'Opuwo (Kaokoland)', lat: -18.06, lng: 13.84 },
  { id: 'rundu', name: 'Rundu', lat: -17.92, lng: 19.77 },
  { id: 'katima', name: 'Katima Mulilo (Zambezi)', lat: -17.50, lng: 24.27 },
];

// WMO-weercodes → emoji + omschrijving
const CODES = {
  0: ['☀️', 'Onbewolkt'], 1: ['🌤️', 'Vrijwel onbewolkt'], 2: ['⛅', 'Half bewolkt'], 3: ['☁️', 'Bewolkt'],
  45: ['🌫️', 'Mist'], 48: ['🌫️', 'Rijpmist'],
  51: ['🌦️', 'Lichte motregen'], 53: ['🌦️', 'Motregen'], 55: ['🌧️', 'Zware motregen'], 56: ['🌧️', 'IJzel'], 57: ['🌧️', 'IJzel'],
  61: ['🌦️', 'Lichte regen'], 63: ['🌧️', 'Regen'], 65: ['🌧️', 'Zware regen'], 66: ['🌧️', 'IJskoude regen'], 67: ['🌧️', 'IJskoude regen'],
  71: ['🌨️', 'Lichte sneeuw'], 73: ['🌨️', 'Sneeuw'], 75: ['❄️', 'Zware sneeuw'], 77: ['🌨️', 'Korrelsneeuw'],
  80: ['🌦️', 'Lichte buien'], 81: ['🌧️', 'Buien'], 82: ['⛈️', 'Zware buien'], 85: ['🌨️', 'Sneeuwbuien'], 86: ['🌨️', 'Sneeuwbuien'],
  95: ['⛈️', 'Onweer'], 96: ['⛈️', 'Onweer met hagel'], 99: ['⛈️', 'Zwaar onweer met hagel'],
};
export const describe = code => CODES[code] || ['🌡️', 'Onbekend'];
export const API = 'https://api.open-meteo.com/v1/forecast';
const MAX_AGE = 30 * 60000;
const round2 = v => Math.round(Number(v) * 100) / 100;
const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);

// Alleen de velden die we gebruiken, gecontroleerd op type (externe gegevens).
function clean(r) {
  const c = r?.current || {}, d = r?.daily || {};
  const arr = (a, f) => (Array.isArray(a) ? a.slice(0, 16).map(f) : []);
  return {
    current: { temp: num(c.temperature_2m), feels: num(c.apparent_temperature), hum: num(c.relative_humidity_2m), wind: num(c.wind_speed_10m), code: num(c.weather_code), day: c.is_day !== 0 },
    daily: arr(d.time, (t, i) => ({
      date: /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : '', code: num(d.weather_code?.[i]), max: num(d.temperature_2m_max?.[i]), min: num(d.temperature_2m_min?.[i]),
      rain: num(d.precipitation_probability_max?.[i]), uv: num(d.uv_index_max?.[i]), wind: num(d.wind_speed_10m_max?.[i]),
    })).filter(x => x.date),
  };
}

// points: [{ key, lat, lng }] – max. 25 per aanvraag. Geeft { at, data: { key: {current, daily} } }.
export async function fetchWeather(points, { force = false } = {}) {
  const cached = await db.getKV('weather', null);
  const keys = points.map(p => p.key).join('|');
  if (!force && cached?.keys === keys && Date.now() - cached.at < MAX_AGE) return cached;
  if (!navigator.onLine) return cached ? { ...cached, offline: true } : null;
  const pts = points.slice(0, 25);
  const q = new URLSearchParams({
    latitude: pts.map(p => round2(p.lat)).join(','), longitude: pts.map(p => round2(p.lng)).join(','),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,wind_speed_10m_max',
    timezone: 'Africa/Windhoek', forecast_days: '14', wind_speed_unit: 'kmh',
  });
  try {
    const res = await fetch(`${API}?${q}`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (!res.ok) throw new Error(`Weer ophalen mislukt (${res.status})`);
    let json = await res.json();
    if (!Array.isArray(json)) json = [json];
    const data = {};
    pts.forEach((p, i) => { data[p.key] = clean(json[i]); });
    const out = { at: Date.now(), keys, data };
    await db.setKV('weather', out);
    return out;
  } catch (e) {
    if (cached) return { ...cached, offline: true, error: e.message };
    throw e;
  }
}
