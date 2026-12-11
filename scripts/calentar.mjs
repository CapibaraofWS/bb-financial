// Después de publicar, la caché de Vercel arranca vacía y el primer visitante de cada panel espera a las fuentes
// (INDEC, datos.gob.ar, BCRA…). Este script pide una vez cada dato de los paneles para que ya queden guardados
// (y de paso deja al día la copia de respaldo en Redis de api/indec.js).
// Uso: node scripts/calentar.mjs  (después de vercel --prod)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITIO = 'https://www.bbfinanzas.com.ar';
const textos = [path.join(RAIZ, 'js', 'panel.js'), ...fs.readdirSync(path.join(RAIZ, 'pages')).filter(n => /^panel-.*\.html$/.test(n)).map(n => path.join(RAIZ, 'pages', n))]
  .map(f => fs.readFileSync(f, 'utf8')).join('\n');
const urls = new Set();
for (const m of textos.matchAll(/['"`](\/api\/[a-z-]+(?:\?[^'"`\s]*)?)['"`]/g)) if (!/[=&/]$/.test(m[1]) && !m[1].includes('${')) urls.add(m[1]);
for (const m of textos.matchAll(/usa\('([a-z-]+)'/g)) urls.add('/api/fred?usa=' + m[1]);
const lista = [...urls].sort();

const pedir = async u => {
  const t0 = Date.now();
  try {
    const r = await fetch(SITIO + u, { headers: { Origin: SITIO, Referer: SITIO + '/pages/panel-argentina' }, signal: AbortSignal.timeout(40000) });
    await r.arrayBuffer();
    return { u, cod: r.status, cache: r.headers.get('x-vercel-cache') || '', copia: r.headers.get('x-respaldo') ? ' (copia de respaldo)' : '', s: ((Date.now() - t0) / 1000).toFixed(1) };
  } catch (e) { return { u, cod: 'error', cache: '', copia: '', s: ((Date.now() - t0) / 1000).toFixed(1) }; }
};
// De a 5 por vez, para no chocar con el límite de pedidos por minuto
const res = [];
for (let i = 0; i < lista.length; i += 5) res.push(...await Promise.all(lista.slice(i, i + 5).map(pedir)));
for (const r of res) console.log(`${String(r.cod).padEnd(5)} ${r.s.padStart(5)} s  ${r.cache.padEnd(6)} ${r.u}${r.copia}`);
const mal = res.filter(r => r.cod !== 200);
console.log(mal.length ? `\n${mal.length} de ${res.length} no respondieron bien (se reintentan solos cuando alguien entra).` : `\nListo: ${res.length} datos en caché.`);
