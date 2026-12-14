// Simplified outline of the Netherlands (Natural Earth 1:50m via world-atlas) for the demo map background.
const fs = require('node:fs'); const path = require('node:path');
const t = require('world-atlas/countries-50m.json'); const { feature } = require('topojson-client');
const nl = feature(t, t.objects.countries).features.find((f) => f.properties.name === 'Netherlands');
const g = nl.geometry; const polys = (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]).filter((p) => p[0][0][0] > 2 && p[0][0][1] > 50);
const r = (a) => a.map((c) => [+c[0].toFixed(3), +c[1].toFixed(3)]);
const out = { type: 'Feature', properties: { source: 'Natural Earth (public domain)' }, geometry: { type: 'MultiPolygon', coordinates: polys.map((p) => p.map(r)) } };
fs.writeFileSync(path.join(__dirname, 'out/nl.js'), `window.DEMO_NL=${JSON.stringify(out)};`);
