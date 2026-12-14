'use strict';
const crypto = require('node:crypto');
// Fallback coordinates of Dutch cities (used when the PDOK geocoder is unavailable).
const CITIES = {
  Amsterdam: [52.3676, 4.9041], Rotterdam: [51.9244, 4.4777], 'Den Haag': [52.0705, 4.3007], Utrecht: [52.0907, 5.1214],
  Eindhoven: [51.4416, 5.4697], Groningen: [53.2194, 6.5665], Tilburg: [51.5555, 5.0913], Almere: [52.3508, 5.2647],
  Breda: [51.5719, 4.7683], Nijmegen: [51.8126, 5.8372], Apeldoorn: [52.2112, 5.9699], Haarlem: [52.3874, 4.6462],
  Arnhem: [51.9851, 5.8987], Enschede: [52.2215, 6.8937], Amersfoort: [52.1561, 5.3878], Zaanstad: [52.4559, 4.8187],
  "'s-Hertogenbosch": [51.6978, 5.3037], Zwolle: [52.5168, 6.083], Leiden: [52.1601, 4.497], Maastricht: [50.8514, 5.691],
  Dordrecht: [51.8133, 4.6901], Zoetermeer: [52.0607, 4.494], Leeuwarden: [53.2012, 5.7999], Alkmaar: [52.6324, 4.7534],
  Delft: [52.0116, 4.3571], Deventer: [52.2661, 6.1552], Hilversum: [52.2292, 5.1669], Venlo: [51.3704, 6.1724],
  Middelburg: [51.4988, 3.6136], Assen: [52.9925, 6.5649], Lelystad: [52.5185, 5.4714], Helmond: [51.4793, 5.6570],
  Gouda: [52.0115, 4.7104], Ede: [52.0402, 5.6649], Emmen: [52.7792, 6.9069], Roermond: [51.1942, 5.9870],
};
const inNL = (lat, lng) => lat > 50.7 && lat < 53.7 && lng > 3.2 && lng < 7.3;
function cityPoint(name) {
  const key = Object.keys(CITIES).find((k) => k.toLowerCase() === String(name || '').trim().toLowerCase());
  return key ? { lat: CITIES[key][0], lng: CITIES[key][1], city: key } : null;
}
/** Public, approximate point (~1 km) derived deterministically from the job id. */
function approximate(lat, lng, seed) {
  const h = crypto.createHash('sha256').update(String(seed)).digest();
  const dLat = ((h[0] / 255) - 0.5) * 0.016, dLng = ((h[1] / 255) - 0.5) * 0.024;
  return { lat: Math.round((lat + dLat) * 1000) / 1000, lng: Math.round((lng + dLng) * 1000) / 1000 };
}
function distanceKm(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
// SQL expression for the distance in km between columns and parameters ($lat, $lng).
const sqlDistance = (latCol, lngCol, pLat, pLng) =>
  `(6371 * 2 * asin(sqrt(power(sin(radians(${latCol} - ${pLat}) / 2), 2) + cos(radians(${pLat})) * cos(radians(${latCol})) * power(sin(radians(${lngCol} - ${pLng}) / 2), 2))))`;
module.exports = { CITIES, inNL, cityPoint, approximate, distanceKm, sqlDistance };
