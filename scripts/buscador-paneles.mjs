// Índice del buscador de los paneles (js/buscador-paneles.js): un registro por panel y otro por cada
// gráfico o tabla (section.pa-graf con su h3), leídos de las páginas pages/panel-*.html.
// Uso: node scripts/buscador-paneles.mjs              → reescribe data/buscador-paneles.json
//      node scripts/buscador-paneles.mjs --comprobar  → falla si el índice no coincide con las páginas (lo corre verificar.mjs)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SALIDA = path.join(RAIZ, 'data', 'buscador-paneles.json');
const ENT = { nbsp: ' ', amp: '&', quot: '"', lt: '<', gt: '>', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ' };
const texto = h => (h || '').replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&([a-z]+);/g, (m, e) => ENT[e] ?? m).replace(/\s+/g, ' ').trim();
const primero = (s, re) => texto((s.match(re) || [])[1]);

// Siglas que la gente busca y no siempre están escritas en la página (página o página#sección)
const CLAVES = {
  'panel-precios': 'IPC', 'panel-actividad': 'EMAE PBI', 'panel-actividad#g-emae-t': 'EMAE', 'panel-actividad#g-icc-t': 'ICC',
  'panel-actividad#g-lider-t': 'IL UTDT Di Tella indicador adelantado', 'panel-actividad#g-icg-t': 'ICG UTDT Di Tella',
  'panel-sectores': 'patentamientos motos escrituras inmuebles CAMMESA demanda eléctrica leche tambo lechería',
  'panel-actividad#g-ice-t': 'ETN ICE tendencia de negocios confianza empresarial industria supermercados expectativas',
  'panel-fiscal#g-pres-t': 'presión tributaria carga impositiva impuestos PBI',
  'panel-comercio#g-farma-t': 'medicamentos farmacéutica laboratorios remedios importados',
  'panel-usa-precios': 'CPI PCE IPC', 'panel-usa-precios#g-meta-t': 'CPI PCE', 'panel-usa-actividad': 'GDP PBI',
  'panel-usa-empleo': 'nonfarm payrolls NFP', 'panel-expectativas': 'REM', 'panel-tasas': 'TAMAR BADLAR plazo fijo', 'panel-pymes': 'MAV echeq cheques pagarés FCE SGR aval descuento de cheques financiamiento pyme pymes',
  'panel-pobreza': 'CBT CBA EPH', 'panel-usa-tasas': 'Treasury bonos del Tesoro',
};
// Otras páginas con datos que también se buscan (no son paneles): van con su título y su descripción
const OTRAS = [['pizarra', 'ar', 'Mercado', 'Merval acciones CEDEAR'], ['visor-bonos-ar', 'ar', 'Bonos', 'Bonares Globales LECAP BONCAP renta fija'], ['visor-bonos', 'usa', 'Bonos', 'Treasuries Tesoro'], ['agenda-ar', 'ar', 'Agenda', 'licitaciones calendario']];

const items = [];
for (const [n, pais, panel, k] of OTRAS) {
  const s = fs.readFileSync(path.join(RAIZ, 'pages', n + '.html'), 'utf8');
  items.push({ pais, panel, u: '/pages/' + n, t: primero(s, /<h1[^>]*>([\s\S]*?)<\/h1>/), k, d: primero(s, /<meta name="description" content="([^"]*)"/) });
}
for (const n of fs.readdirSync(path.join(RAIZ, 'pages')).filter(x => /^panel-.*\.html$/.test(x)).sort()) {
  const s = fs.readFileSync(path.join(RAIZ, 'pages', n), 'utf8'), u = '/pages/' + n.replace(/\.html$/, '');
  const ceja = primero(s, /<p class="pa-eyebrow"[^>]*>([\s\S]*?)<\/p>/);
  const pais = /Estados Unidos/.test(ceja) ? 'usa' : 'ar', panel = ceja.includes('·') ? ceja.split('·').pop().trim() : 'Resumen';
  const sub = primero(s, /<section class="container pa-hero">[\s\S]*?<p class="sub">([\s\S]*?)<\/p>/);
  const kpis = [...s.matchAll(/<p class="que">([\s\S]*?)<\/p>/g)].map(m => texto(m[1]));
  const titulo = primero(s, /<title>([\s\S]*?)<\/title>/).replace(/\s*[—|-]\s*BB Finanzas.*$/, '');
  const base = n.replace(/\.html$/, ''), clave = x => (CLAVES[x] ? { k: CLAVES[x] } : {});
  items.push({ pais, panel, u, t: primero(s, /<h1[^>]*>([\s\S]*?)<\/h1>/), ...clave(base), d: [titulo, sub, ...kpis].filter(Boolean).join(' · ') });
  for (const m of s.matchAll(/<section class="pa-graf"[^>]*aria-labelledby="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)) {
    const t = primero(m[2], /<h[23][^>]*>([\s\S]*?)<\/h[23]>/);
    const extra = texto((m[2].match(/data-titulo="([^"]*)"/) || [])[1]);   // el título que lleva la imagen al bajarla
    const d = [extra, primero(m[2], /<p class="ayuda">([\s\S]*?)<\/p>/).replace(/^Qué ves:\s*/, '')].filter(Boolean).join(' · ');
    if (t) items.push({ pais, panel, u, a: m[1], t, ...clave(base + '#' + m[1]), d: d.length > 400 ? d.slice(0, 400).replace(/\s\S*$/, '') : d });
  }
}

const json = JSON.stringify(items, null, 0).replace(/\},\{/g, '},\n{') + '\n';
if (process.argv.includes('--comprobar')) {
  const actual = fs.existsSync(SALIDA) ? fs.readFileSync(SALIDA, 'utf8').replace(/\r\n/g, '\n') : '';   // git en Windows puede dejarlo con CRLF
  if (actual !== json) { console.log('data/buscador-paneles.json está desactualizado: correr node scripts/buscador-paneles.mjs'); process.exit(1); }
  console.log(`Índice del buscador al día (${items.length} registros).`);
} else {
  fs.writeFileSync(SALIDA, json);
  console.log(`data/buscador-paneles.json: ${items.length} registros.`);
}
