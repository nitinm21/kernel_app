// Build src/data/usmap.json: one SVG path per state, from the pre-projected us-atlas Albers file (975 x 610).
import fs from 'node:fs';
import { feature, mesh } from 'topojson-client';
import { geoPath } from 'd3-geo';

const topo = JSON.parse(fs.readFileSync('node_modules/us-atlas/states-albers-10m.json', 'utf8'));
const FIPS = { '01':'AL','02':'AK','04':'AZ','05':'AR','06':'CA','08':'CO','09':'CT','10':'DE','12':'FL','13':'GA','15':'HI','16':'ID','17':'IL','18':'IN','19':'IA','20':'KS','21':'KY','22':'LA','23':'ME','24':'MD','25':'MA','26':'MI','27':'MN','28':'MS','29':'MO','30':'MT','31':'NE','32':'NV','33':'NH','34':'NJ','35':'NM','36':'NY','37':'NC','38':'ND','39':'OH','40':'OK','41':'OR','42':'PA','44':'RI','45':'SC','46':'SD','47':'TN','48':'TX','49':'UT','50':'VT','51':'VA','53':'WA','54':'WV','55':'WI','56':'WY' };
const path = geoPath();
const round = (d) => d.replace(/-?\d+\.\d+/g, (n) => (+n).toFixed(1));
const states = {};
for (const f of feature(topo, topo.objects.states).features) {
  const abbr = FIPS[f.id];
  if (!abbr) continue; // skips DC and territories
  const [cx, cy] = path.centroid(f);
  const [[x0, y0], [x1, y1]] = path.bounds(f);
  states[abbr] = { name: f.properties.name, d: round(path(f)), cx: +cx.toFixed(1), cy: +cy.toFixed(1), w: +(x1 - x0).toFixed(1), h: +(y1 - y0).toFixed(1), area: Math.round(path.area(f)) };
}
const borders = round(path(mesh(topo, topo.objects.states, (a, b) => a !== b)));
fs.writeFileSync('src/data/usmap.json', JSON.stringify({ width: 975, height: 610, states, borders }));
console.log(Object.keys(states).length, 'states;', (fs.statSync('src/data/usmap.json').size / 1024).toFixed(0), 'KB');
console.log('smallest:', Object.entries(states).sort((a, b) => a[1].area - b[1].area).slice(0, 10).map(([k, v]) => `${k}:${v.area}`).join(' '));
