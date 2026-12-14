'use strict';
// Weather forecast for exterior work (Open-Meteo; commercial use requires their paid plan).
const config = require('../config');
const { call } = require('./http');
const enabled = () => config.weather.enabled;
async function forecast(lat, lng, start, end) {
  const url = `${config.weather.url}?latitude=${lat}&longitude=${lng}&daily=precipitation_sum,temperature_2m_min,wind_speed_10m_max&timezone=Europe%2FAmsterdam&start_date=${start}&end_date=${end}`;
  const r = await call(url, {}, { code: 'weather.unavailable', timeout: 6000 });
  const d = r.daily || {};
  return (d.time || []).map((day, i) => {
    const rain = d.precipitation_sum?.[i] ?? 0, tmin = d.temperature_2m_min?.[i] ?? 10, wind = d.wind_speed_10m_max?.[i] ?? 0;
    const risks = [];
    if (rain >= 2) risks.push('rain');
    if (tmin < 5) risks.push('cold');
    if (wind >= 50) risks.push('wind');
    return { day, rain, tmin, wind, risks };
  });
}
module.exports = { enabled, forecast };
