// Verificación antes de publicar. Uso: node scripts/verificar.mjs  (sale con error si algo falla)
// Revisa, sin conexión a internet:
//  - páginas: el JavaScript de cada <script> y el JSON-LD de los datos estructurados
//  - archivos: la sintaxis de js/, api/ y scripts/
//  - enlaces internos rotos (href y src) y que cada dirección del sitemap exista y no tenga noindex
//  - funciones de Vercel: como máximo 12 (plan Hobby)
//  - mapa: 24 provincias con su trazo y las Islas Malvinas, sin "Falkland"
//  - palabras que no van (Monitor Argy, Falkland, marcadores {{...}} sin reemplazar, el dominio viejo)
//  - secretos escritos en archivos del repo (claves, tokens) y las cabeceras de seguridad de vercel.json
//  - las cuentas del visor de bonos (corre scripts/verificar-bonos.mjs: flujos, TIR y BondMath._test())
// Vive en scripts/, que no se publica (.vercelignore). Reemplaza a la verificación que estaba fuera del repo y se borró.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = p => path.relative(RAIZ, p).split(path.sep).join('/');
const leer = p => fs.readFileSync(p, 'utf8');
const NO_SITIO = new Set(['node_modules', '.git', '.claude', '.vercel', 'scripts', '.vscode', '.claude-memory']);
const errores = [], avisos = [];
const error = (tipo, donde, que) => errores.push({ tipo, donde, que });

// ---- Archivos del sitio
function recorrer(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (NO_SITIO.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) recorrer(p, out); else out.push(p);
  }
  return out;
}
const archivos = recorrer(RAIZ), htmls = archivos.filter(p => p.endsWith('.html'));

// ---- 1. Scripts dentro de las páginas y JSON-LD
let scriptsRevisados = 0, ldRevisados = 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verificar-'));
for (const f of htmls) {
  const html = leer(f);
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1], code = m[2];
    if (/\bsrc\s*=/.test(attrs) || !code.trim()) continue;
    const tipo = (attrs.match(/type\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || 'text/javascript';
    if (tipo === 'application/ld+json') {
      ldRevisados++;
      try { JSON.parse(code); } catch (e) { error('JSON-LD', rel(f), e.message); }
    } else if (tipo === 'module') {
      scriptsRevisados++;
      const t = path.join(tmp, 'm' + scriptsRevisados + '.mjs'); fs.writeFileSync(t, code);
      const r = spawnSync(process.execPath, ['--check', t], { encoding: 'utf8' });
      if (r.status !== 0) error('JavaScript en la página', rel(f), (r.stderr || '').split('\n').find(l => /Error/.test(l)) || 'error de sintaxis');
    } else if (/javascript|ecmascript/i.test(tipo)) {
      scriptsRevisados++;
      try { new vm.Script(code, { filename: rel(f) }); } catch (e) { error('JavaScript en la página', rel(f), e.message); }
    }
  }
}
fs.rmSync(tmp, { recursive: true, force: true });

// ---- 2. Sintaxis de los archivos JavaScript
const js = [...['js', 'api'].flatMap(d => fs.existsSync(path.join(RAIZ, d)) ? fs.readdirSync(path.join(RAIZ, d)).filter(n => /\.(m?js)$/.test(n)).map(n => path.join(RAIZ, d, n)) : []),
  ...fs.readdirSync(path.join(RAIZ, 'scripts')).filter(n => /\.m?js$/.test(n)).map(n => path.join(RAIZ, 'scripts', n)), path.join(RAIZ, 'build.mjs')];
for (const f of js) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) error('Sintaxis', rel(f), (r.stderr || '').split('\n').find(l => /Error/.test(l)) || 'error de sintaxis');
}

// ---- 3. Enlaces internos
const vercel = JSON.parse(leer(path.join(RAIZ, 'vercel.json')));
const redirigidas = new Set((vercel.redirects || []).map(r => r.source).filter(s => !/[()*:\\]/.test(s)));
// Una dirección del sitio existe si hay archivo, archivo .html (direcciones sin extensión) o index.html en la carpeta
const existe = ruta => {
  const p = ruta.replace(/\/+$/, '');
  if (redirigidas.has('/' + p) || redirigidas.has('/' + p + '.html')) return true;
  const abs = path.join(RAIZ, p);
  return (p && fs.existsSync(abs) && fs.statSync(abs).isFile()) || fs.existsSync(abs + '.html') || fs.existsSync(path.join(abs, 'index.html'));
};
const rotos = [];
for (const f of htmls) {
  // Lo comentado en el HTML no se ve: no cuenta como enlace
  const html = leer(f).replace(/<!--[\s\S]*?-->/g, ''), dir = path.dirname(rel(f)) === '.' ? '' : path.dirname(rel(f));
  for (const m of html.matchAll(/\b(?:href|src)\s*=\s*"([^"]*)"/gi)) {
    const v = m[1].trim();
    // Externos, anclas, protocolos y valores armados con JavaScript dentro de la página
    if (!v || /^(https?:|\/\/|mailto:|tel:|data:|javascript:|#|\?|blob:)/i.test(v) || /['+`$]|\{\{|\$\{/.test(v)) continue;
    const limpio = decodeURI(v.split('#')[0].split('?')[0]);
    if (!limpio) continue;
    const ruta = limpio.startsWith('/') ? limpio.slice(1) : path.posix.normalize(path.posix.join(dir, limpio));
    if (ruta.startsWith('..')) { rotos.push(rel(f) + ' → ' + v); continue; }
    if (!existe(ruta)) rotos.push(rel(f) + ' → ' + v);
  }
}
for (const r of [...new Set(rotos)]) error('Enlace roto', r.split(' → ')[0], r.split(' → ')[1]);

// ---- 4. Sitemap: cada dirección existe y no tiene noindex
const sitemap = leer(path.join(RAIZ, 'sitemap.xml'));
const locs = [...sitemap.matchAll(/<loc>https:\/\/www\.bbfinanzas\.com\.ar\/?([^<]*)<\/loc>/g)].map(m => m[1]);
for (const p of locs) {
  if (!existe(p)) { error('Sitemap', p || '/', 'no existe la página'); continue; }
  const f = [path.join(RAIZ, p), path.join(RAIZ, p + '.html'), path.join(RAIZ, p, 'index.html')].find(x => fs.existsSync(x) && fs.statSync(x).isFile());
  if (f && /<meta name="robots" content="[^"]*noindex/i.test(leer(f))) error('Sitemap', p, 'tiene noindex: no debería estar en el sitemap');
}

// ---- 5. Funciones de Vercel (los archivos de api/ que no empiezan con _)
const funciones = fs.readdirSync(path.join(RAIZ, 'api')).filter(n => /\.(m?js|ts)$/.test(n) && !n.startsWith('_'));
if (funciones.length > 12) error('Vercel', 'api/', funciones.length + ' funciones: el plan Hobby permite 12');

// ---- 6. Mapa de la Argentina
const geo = JSON.parse(leer(path.join(RAIZ, 'data/provincias-ar.json')));
const provs = Array.isArray(geo.provincias) ? geo.provincias : Object.values(geo.provincias || {});
const vacias = provs.filter(p => !p.d || p.d.length < 20).length;
if (provs.length !== 24) error('Mapa', 'data/provincias-ar.json', provs.length + ' provincias (tienen que ser 24)');
if (vacias) error('Mapa', 'data/provincias-ar.json', vacias + ' provincias sin trazo');
if (!geo.malvinas) error('Mapa', 'data/provincias-ar.json', 'faltan las Islas Malvinas');

// ---- 7. Palabras que no van
const PROHIBIDAS = [[/Monitor\s*Argy/i, 'no se nombra a Monitor Argy'], [/Falkland/i, 'son las Islas Malvinas'],
  [/\{\{[A-Z_]+\}\}/, 'marcador del armado sin reemplazar'], [/bb-financial\.vercel\.app/i, 'dominio viejo']];
// El dominio viejo aparece a propósito donde se lo maneja: la redirección, la lista de orígenes permitidos,
// la migración de lo guardado en el navegador y la página de mudanza
const DOMINIO_VIEJO_OK = new Set(['vercel.json', 'mudanza.html', 'api/_security.js', 'js/main.js']);
const revisar = archivos.filter(p => /\.(html|js|json|txt|xml|css)$/.test(p));
const marcas = [];
for (const f of revisar) {
  const t = leer(f);
  for (const [re, porque] of PROHIBIDAS) {
    if (porque === 'dominio viejo' && DOMINIO_VIEJO_OK.has(rel(f))) continue;
    if (re.test(t)) marcas.push(rel(f) + ': ' + porque);
  }
}
for (const m of marcas) error('Palabra que no va', m.split(': ')[0], m.split(': ')[1]);
// Aviso, no error: el sitio nunca recomienda
for (const f of htmls) { const n = (leer(f).match(/te conviene/gi) || []).length; if (n) avisos.push(rel(f) + ': "te conviene" (' + n + ')'); }

// ---- 8. Secretos en archivos del repo (incluye lo que no se publica: un secreto no va en git)
// Los de git y los nuevos que todavía no se agregaron (sin los que ignora .gitignore)
const enGit = (spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: RAIZ, encoding: 'utf8' }).stdout || '').split('\n').filter(Boolean)
  .filter(f => /\.(js|mjs|json|html|md|txt|yml|yaml|env|xml|css|sh|ps1)$/i.test(f) || /^\.env/.test(path.basename(f)));
const SECRETOS = [
  [/api[_-]?key=[0-9a-f]{32}\b/i, 'clave de API (32 caracteres) escrita en una dirección'],
  [/\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/, 'token JWT'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'clave de AWS'],
  [/\b(sk|rk)_(live|test)_[0-9a-zA-Z]{16,}/, 'clave de Stripe'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'clave privada'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'token de GitHub'],
  [/\b(UPSTASH_REDIS_REST_TOKEN|KV_REST_API_TOKEN|INDEC_API|FRED_API_KEY|BLS_API_KEY|BEA_API_KEY|CENSUS_API_KEY|FINNHUB_API_KEY)\s*[=:]\s*["']?[A-Za-z0-9_\-]{16,}/, 'variable de entorno con su valor'],
  [/Bearer\s+[A-Za-z0-9_\-.]{30,}/, 'token Bearer escrito'],
];
for (const f of enGit) {
  const abs = path.join(RAIZ, f);
  if (!fs.existsSync(abs) || fs.statSync(abs).size > 3e6) continue;
  const t = leer(abs);
  for (const [re, que] of SECRETOS) if (re.test(t)) error('Secreto', f, que);
}

// ---- 9. Cabeceras de seguridad en vercel.json
const cab = (vercel.headers || []).find(h => h.source === '/(.*)');
const valor = k => ((cab && cab.headers) || []).find(h => h.key.toLowerCase() === k.toLowerCase());
for (const k of ['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy']) if (!valor(k)) error('Seguridad', 'vercel.json', 'falta la cabecera ' + k);
const csp = valor('Content-Security-Policy');
if (csp && !/frame-ancestors/.test(csp.value)) error('Seguridad', 'vercel.json', 'la CSP no tiene frame-ancestors');
if (csp && /script-src[^;]*\*(?![.\w])/.test(csp.value)) error('Seguridad', 'vercel.json', 'la CSP permite scripts de cualquier origen');

// ---- 10. Cuentas del visor de bonos argentinos (con fecha y precios fijos, no depende del día)
const vb = spawnSync(process.execPath, [path.join(RAIZ, 'scripts/verificar-bonos.mjs')], { cwd: RAIZ, encoding: 'utf8' });
if (vb.status !== 0) error('Bonos', 'scripts/verificar-bonos.mjs', ((vb.stdout || '') + (vb.stderr || '')).trim().split('\n').filter(l => /Fallan|FALLA|Error/.test(l)).join(' · ') || 'no terminó bien');

// ---- 11. Índice del buscador de los paneles (data/buscador-paneles.json) al día con las páginas
const bp = spawnSync(process.execPath, [path.join(RAIZ, 'scripts/buscador-paneles.mjs'), '--comprobar'], { cwd: RAIZ, encoding: 'utf8' });
if (bp.status !== 0) error('Buscador', 'data/buscador-paneles.json', ((bp.stdout || '') + (bp.stderr || '')).trim() || 'no terminó bien');

// ---- Resumen
const resumen = {
  paginas: htmls.length, scripts: scriptsRevisados, jsonLd: ldRevisados, archivosJs: js.length, sitemap: locs.length,
  funciones: funciones.length, provincias: provs.length,
  errores: errores.length, avisos: avisos.length,
};
console.log(resumen);
const porTipo = {};
for (const e of errores) (porTipo[e.tipo] = porTipo[e.tipo] || []).push(e.donde + (e.que ? ' — ' + e.que : ''));
for (const [t, l] of Object.entries(porTipo)) { console.log('\n✗ ' + t + ' (' + l.length + ')'); l.slice(0, 40).forEach(x => console.log('  ' + x)); if (l.length > 40) console.log('  … y ' + (l.length - 40) + ' más'); }
if (avisos.length) { console.log('\n! Avisos'); avisos.forEach(a => console.log('  ' + a)); }
console.log(errores.length ? '\nHay errores: revisar antes de publicar.' : '\nTodo bien.');
process.exitCode = errores.length ? 1 : 0;
