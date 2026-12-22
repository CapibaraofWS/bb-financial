// Soporta ?series=id1,id2 para pedir series del portal de datos abiertos
import { denyExternalOrigin } from './_security.js';
import { denyRateLimited } from './_rateLimit.js';
import { leerXls, fechaExcel } from './_xls.js';
import { leerXlsx, archivos } from './_xlsx.js';

// ?canasta=1: canastas básicas (líneas de indigencia y pobreza) leídas del archivo del INDEC,
// que se actualiza el mismo día del informe. El portal de datos abiertos tarda semanas en cargarlas.
// Va dentro de esta función porque el plan de Vercel permite 12 funciones como máximo.
const URL_CANASTA = 'https://www.indec.gob.ar/ftp/cuadros/sociedad/serie_cba_cbt.xls';
async function canasta(req, res) {
  try {
    const r = await fetch(URL_CANASTA, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'Mozilla/5.0 (BB Finanzas)' } });
    if (!r.ok) return res.status(502).json({ error: 'INDEC no respondió' });
    const hojas = leerXls(Buffer.from(await r.arrayBuffer()));
    const hoja = n => hojas.find(h => h.nombre.toLowerCase().includes(n));

    const serie = (hoja('cba-cbt')?.filas || [])
      .filter(f => f && typeof f[0] === 'number' && f[0] > 40000 && Number.isFinite(f[1]) && Number.isFinite(f[3]))
      .map(f => ({ fecha: fechaExcel(f[0]).slice(0, 7), cba: f[1], cbt: f[3] }));

    const equivalencias = (hoja('adulto')?.filas || [])
      .filter(f => f && typeof f[0] === 'string' && Number.isFinite(f[1]) && Number.isFinite(f[2]))
      .map(f => ({ edad: f[0].replace(/(\d)a/, '$1 a').replace(/\s+/g, ' ').trim(), mujer: f[1], varon: f[2] }));

    // Controles mínimos antes de publicar: si el archivo cambió de formato, mejor fallar que mostrar basura
    if (serie.length < 24 || equivalencias.length < 20) return res.status(502).json({ error: 'Formato inesperado del archivo del INDEC' });
    const u = serie.at(-1);
    if (!(u.cba > 0 && u.cbt > u.cba && u.cbt / u.cba < 4)) return res.status(502).json({ error: 'Valores fuera de rango' });

    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({ fuente: 'INDEC, Valorización mensual de la CBA y la CBT (Gran Buenos Aires)', url: URL_CANASTA, serie, equivalencias });
  } catch {
    return res.status(502).json({ error: 'No se pudo leer el archivo del INDEC' });
  }
}

// ?pobreza=1: pobreza e indigencia oficiales (EPH, semestral) y la estimación mensual de la UTDT.
// El nombre del archivo del INDEC cambia con cada informe, así que se busca en su página del tema.
const INDEC = 'https://www.indec.gob.ar';
const UA = { 'User-Agent': 'Mozilla/5.0 (BB Finanzas)' };
const num = v => (Number.isFinite(v) ? v : null);
async function pobreza(req, res) {
  const out = { fuente: 'INDEC, Incidencia de la pobreza y la indigencia (EPH)' };
  try {
    const tema = await (await fetch(INDEC + '/Nivel4/Tema/4/46/152', { signal: AbortSignal.timeout(10000), headers: UA })).text();
    const ruta = (tema.match(/\/ftp\/cuadros\/sociedad\/cuadros_informe_pobreza_\d{2}_\d{2}\.xls/) || [])[0];
    const informe = (tema.match(/\/uploads\/informesdeprensa\/eph_pobreza_[A-Za-z0-9_]+\.pdf/) || [])[0];
    if (!ruta) throw new Error('sin archivo');
    const r = await fetch(INDEC + ruta, { signal: AbortSignal.timeout(15000), headers: UA });
    if (!r.ok) throw new Error('archivo');
    const hojas = leerXls(Buffer.from(await r.arrayBuffer()));
    const hoja = n => hojas.find(h => h.nombre.trim().toLowerCase() === n)?.filas || [];
    const txt = v => String(v ?? '').replace(/\s+/g, ' ').trim();

    // Cuadro 1: la serie desde el 2.º semestre de 2016
    const c1 = hoja('cuadro 1');
    const cab = c1.find(f => f && txt(f[0]) === 'Indicador') || [];
    const semestres = cab.slice(1).map(s => txt(s).replace(/\s*\(\d\)\s*$/, '').replace(/\./g, '').replace(/\s+/g, ' ')).filter(Boolean);
    let bloque = '';
    const filas = {};
    for (const f of c1) {
      if (!f) continue;
      const k = txt(f[0]);
      if (k === 'Pobreza' || k === 'Indigencia') { bloque = k.toLowerCase(); continue; }
      if (bloque && (k === 'Hogares' || k === 'Personas')) filas[bloque + k] = f.slice(1, 1 + semestres.length).map(num);
    }
    const serie = semestres.map((s, i) => ({
      semestre: s, pobrezaPersonas: filas.pobrezaPersonas?.[i] ?? null, pobrezaHogares: filas.pobrezaHogares?.[i] ?? null,
      indigenciaPersonas: filas.indigenciaPersonas?.[i] ?? null, indigenciaHogares: filas.indigenciaHogares?.[i] ?? null,
    })).filter(x => x.pobrezaPersonas !== null);

    // Cuadro 3.2: por grupos de edad (indigentes y total de pobres)
    // (la hoja trae debajo otra tabla con los mismos grupos: vale la primera)
    const edades = hoja('cuadro 3.2').filter(f => f && /^(\d+-\d+|65 y más)$/.test(txt(f[0])))
      .map(f => ({ grupo: txt(f[0]), indigencia: num(f[2]), pobreza: num(f[4]) }))
      .filter((x, i, a) => a.findIndex(y => y.grupo === x.grupo) === i);

    // Cuadro 4.1 y 4.2: regiones y aglomerados (incidencia en personas)
    const REGIONES = ['Gran Buenos Aires', 'Cuyo', 'Noreste', 'Noroeste', 'Pampeana', 'Patagonia'];
    const indig = Object.fromEntries(hoja('cuadro 4.2').filter(f => f && typeof f[0] === 'string').map(f => [txt(f[0]), num(f[6])]));
    let region = null;
    const areas = [];
    for (const f of hoja('cuadro 4.1')) {
      if (!f || typeof f[0] !== 'string' || !Number.isFinite(f[6])) continue;
      const n = txt(f[0]);
      if (/^Total|Aglomerados del Interior/.test(n)) continue;
      if (REGIONES.includes(n)) region = n;
      areas.push({ nombre: n, region, esRegion: REGIONES.includes(n), pobreza: num(f[6]), indigencia: indig[n] ?? null, cv: num(f[7]) });
    }

    // Anexo: canastas por región del semestre (para estimar la línea de cada región)
    const anexo = hoja('series canastas anexo');
    const bloqueAnexo = titulo => {
      const i = anexo.findIndex(f => f && txt(f[0]).toLowerCase().includes(titulo));
      if (i < 0) return null;
      const meses = (anexo.slice(i, i + 5).find(f => f && f[1] === 'Enero' || (f && /^[A-Z][a-z]+$/.test(txt(f[1])))) || []).slice(1).map(txt).filter(Boolean);
      const regs = anexo.slice(i + 1, i + 12).filter(f => f && REGIONES.includes(txt(f[0])));
      return { meses, valores: Object.fromEntries(regs.map(f => [txt(f[0]), f.slice(1, 1 + meses.length).map(num)])) };
    };
    const cbaReg = bloqueAnexo('canasta básica alimentaria'), cbtReg = bloqueAnexo('canasta básica total');
    const anioAnexo = (anexo.find(f => f && Number.isFinite(f[1]) && f[1] > 2000) || [])[1] || null;

    const u = serie.at(-1);
    if (!u || !(u.pobrezaPersonas > 0 && u.pobrezaPersonas < 100) || serie.length < 10) throw new Error('rango');
    Object.assign(out, {
      archivo: INDEC + ruta, informe: informe ? INDEC + informe : null, serie, edades, areas,
      canastasRegionales: cbaReg && cbtReg ? { anio: anioAnexo, meses: cbtReg.meses, cba: cbaReg.valores, cbt: cbtReg.valores } : null,
    });
  } catch {
    out.error = 'No se pudo leer el informe de pobreza del INDEC';
  }

  // Nowcast de la UTDT (González-Rozada): el dato está en el texto de su página
  try {
    const r = await fetch('https://www.utdt.edu/profesores/mrozada/pobreza', { signal: AbortSignal.timeout(8000), headers: UA });
    const t = new TextDecoder('latin1').decode(await r.arrayBuffer()).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const m = t.match(/tasa de pobreza de ([\d.]+)% para el semestre \S+ con un intervalo del 95% de confianza entre \[([\d.]+)%, ([\d.]+)%\]/);
    const p = t.match(/Tasa de Pobreza para el Semestre ([A-Za-zé]+ \d{4}) - ([A-Za-zé]+ \d{4})/);
    const v = m && +m[1];
    if (v > 0 && v < 100) out.utdt = { valor: v, desde: +m[2], hasta: +m[3], periodo: p ? p[1] + ' a ' + p[2] : null, url: 'https://www.utdt.edu/profesores/mrozada/pobreza' };
  } catch {}

  if (!out.serie && !out.utdt) return res.status(502).json({ error: out.error });
  res.setHeader('Cache-Control', 's-maxage=43200, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?calendario=1: publicaciones del INDEC del último mes y de los próximos dos (calendario oficial de difusión).
// La página trae datos de quien cargó cada evento: se devuelven solo fecha, título y enlace al informe.
async function calendario(req, res) {
  try {
    const r = await fetch(INDEC + '/Calendario/Fecha/0', { signal: AbortSignal.timeout(15000), headers: UA });
    if (!r.ok) throw new Error();
    const s = await r.text();
    const hoy = Date.now(), desde = new Date(hoy - 35 * 864e5).toISOString().slice(0, 10), hasta = new Date(hoy + 70 * 864e5).toISOString().slice(0, 10);
    const vistos = new Set();
    const eventos = [];
    for (const m of s.matchAll(/"fechaPublicacion":"(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})[^"]*","hora":"\d*","titulo_espaniol":"((?:[^"\\]|\\.){1,300})"[\s\S]{0,400}?"urlArchivo":"([^"]{0,200})"/g)) {
      const [, fecha, hora, tit, url] = m;
      if (fecha < desde || fecha > hasta) continue;
      let titulo; try { titulo = JSON.parse('"' + tit + '"'); } catch { continue; }
      if (/^Argentine|^INDEC Informa/.test(titulo)) continue;   // versiones en inglés y la revista mensual
      const k = fecha + titulo; if (vistos.has(k)) continue; vistos.add(k);
      const limpio = url.replace(/^\/+/, '');
      // El informe suele estar en uploads/informesdeprensa; algunos (productos industriales, productividad) en ftp/cuadros
      eventos.push({ fecha, hora, titulo, informe: /^(uploads\/informesdeprensa|ftp\/cuadros\/[a-z]+)\/[A-Za-z0-9_]+\.pdf$/.test(limpio) ? INDEC + '/' + limpio : null });
    }
    if (eventos.length < 5) throw new Error();
    eventos.sort((a, b) => (a.fecha + a.hora < b.fecha + b.hora ? -1 : 1));
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=172800');
    return res.status(200).json({ fuente: 'INDEC, Calendario de difusión', url: INDEC + '/indec/web/Calendario-Fecha-0', eventos });
  } catch {
    return res.status(502).json({ error: 'No se pudo leer el calendario del INDEC' });
  }
}

// ?ipc=1: inflación desde el CSV del INDEC (nivel general, categorías, bienes y servicios, rubros y regiones).
// Se actualiza el mismo día del informe; el portal de datos abiertos tarda semanas.
async function ipc(req, res) {
  try {
    const r = await fetch(INDEC + '/ftp/cuadros/economia/serie_ipc_divisiones.csv', { signal: AbortSignal.timeout(15000), headers: UA });
    if (!r.ok) throw new Error();
    const t = new TextDecoder('latin1').decode(await r.arrayBuffer());
    const n = v => { const x = parseFloat(String(v).replace(',', '.')); return Number.isFinite(x) ? x : null; };
    const general = [], cat = { 'Núcleo': [], Regulados: [], Estacional: [] }, bys = { Bienes: [], Servicios: [] }, div = {}, reg = {}, divReg = {};
    for (const linea of t.split(/\r?\n/)) {
      const c = linea.split(';');
      if (c.length < 8 || !/^\d{6}$/.test(c[3])) continue;
      const p = c[3].slice(0, 4) + '-' + c[3].slice(4), fila = { p, m: n(c[5]), a: n(c[6]) };
      const region = c[7].trim();
      if (region !== 'Nacional') {
        if (c[0] === '0') { if (!reg[region] || reg[region].p < p) reg[region] = Object.assign({ region }, fila); }
        else if (/^\d{2}$/.test(c[0]) && p >= ((divReg[region] || {})[c[0]]?.p || '')) (divReg[region] ||= {})[c[0]] = Object.assign({ codigo: c[0] }, fila);
        continue;
      }
      if (c[0] === '0') general.push(Object.assign({ i: n(c[4]) }, fila));
      else if (c[2] === 'Categorias') { const k = c[0] === 'Estacional' ? 'Estacional' : c[0] === 'Regulados' ? 'Regulados' : 'Núcleo'; cat[k].push(fila); }
      else if (c[2] === 'Bienes y servicios') (c[0] === 'B' ? bys.Bienes : bys.Servicios).push(fila);
      else if (/^\d{2}$/.test(c[0])) div[c[0]] = Object.assign({ codigo: c[0], nombre: c[1].trim() }, fila.p >= (div[c[0]]?.p || '') ? fila : div[c[0]]);
    }
    general.sort((a, b) => (a.p < b.p ? -1 : 1));
    const u = general.at(-1);
    if (!u || general.length < 60 || !(u.m > -5 && u.m < 50)) throw new Error('rango');
    const ult = arr => arr.sort((a, b) => (a.p < b.p ? -1 : 1)).slice(-37);
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({
      fuente: 'INDEC, Índice de precios al consumidor (cobertura nacional)', url: INDEC + '/ftp/cuadros/economia/serie_ipc_divisiones.csv',
      general: general.filter(x => x.p >= '2017-01'), categorias: Object.fromEntries(Object.entries(cat).map(([k, v]) => [k, ult(v)])),
      bienesServicios: Object.fromEntries(Object.entries(bys).map(([k, v]) => [k, ult(v)])),
      divisiones: Object.values(div).filter(d => d.p === u.p).sort((a, b) => (a.codigo < b.codigo ? -1 : 1)),
      regiones: Object.values(reg).filter(x => x.p === u.p),
      divisionesRegion: Object.fromEntries(Object.entries(divReg).map(([r, o]) => [r, Object.values(o).filter(d => d.p === u.p).sort((a, b) => (a.codigo < b.codigo ? -1 : 1))])),
    });
  } catch {
    // Si el CSV falla o cambia de formato, lo mismo sale de la API del INDEC (caché corto para volver pronto al CSV)
    try {
      const d = await ipcApi();
      res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
      return res.status(200).json(d);
    } catch {
      return res.status(502).json({ error: 'No se pudo leer el IPC del INDEC' });
    }
  }
}

// API del INDEC (api.indec.gob.ar, en beta desde noviembre de 2026): JSON que se actualiza minutos después de cada informe.
// El token va en la variable INDEC_API de Vercel y vence a los 6 meses: el actual, el 2 de mayo de 2027.
// Cada pedido devuelve hasta 1000 filas; si hay más, se piden por páginas.
async function apiIndec(ruta) {
  const token = (process.env.INDEC_API || '').trim().replace(/^["']|["']$/g, '').replace(/^Bearer\s+/i, '');
  if (!token) throw new Error('sin token');
  const filas = [];
  for (let desde = 0; desde < 5000; desde += 1000) {
    const r = await fetch('https://api.indec.gob.ar/v1/' + ruta + '&limit=1000&offset=' + desde, { signal: AbortSignal.timeout(12000), headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('API del INDEC ' + r.status);
    const parte = await r.json();
    if (!Array.isArray(parte)) throw new Error('formato');
    filas.push(...parte);
    if (parte.length < 1000) break;
  }
  return filas;
}

// El IPC desde la API, con la misma forma que el del CSV
async function ipcApi() {
  const Q = 'ipc_nacional?select=region,codigo,descripcion,periodo,tipo_de_indicador,valor&tipo_de_indicador=in.(Indice,v_m,v_ia)';
  const ym = p => p.slice(0, 4) + '-' + p.slice(4), n = v => (Number.isFinite(v) ? v : null);
  // Agrupa por período: { 'AAAA-MM': { p, i, m, a } }
  const porMes = filas => { const o = {}; for (const f of filas) { const x = (o[f.periodo] ||= { p: ym(f.periodo), i: null, m: null, a: null }); x[{ Indice: 'i', v_m: 'm', v_ia: 'a' }[f.tipo_de_indicador]] = n(f.valor); } return Object.values(o).sort((a, b) => (a.p < b.p ? -1 : 1)); };
  const general = porMes(await apiIndec(Q + '&region=eq.Nacional&codigo=eq.0&periodo=gte.201701&order=periodo'));
  const u = general.at(-1);
  if (!u || general.length < 60 || !(u.m > -5 && u.m < 50)) throw new Error('rango');
  const [y, m] = u.p.split('-').map(Number), t = y * 12 + m - 1 - 36, desde = Math.floor(t / 12) + String(t % 12 + 1).padStart(2, '0');
  const [cats, ult] = await Promise.all([
    apiIndec(Q + '&region=eq.Nacional&codigo=in.(N,R,E,B,S)&periodo=gte.' + desde + '&order=codigo,periodo'),
    apiIndec(Q + '&periodo=eq.' + u.p.replace('-', '') + '&or=(nivel.eq.División,codigo.eq.0)&order=region,codigo'),
  ]);
  const de = cod => porMes(cats.filter(f => f.codigo === cod)).map(({ p, m, a }) => ({ p, m, a }));
  const divs = r => { const o = {}; for (const f of ult) if (f.region === r && /^\d{2}$/.test(f.codigo) && f.tipo_de_indicador !== 'Indice') Object.assign((o[f.codigo] ||= { codigo: f.codigo, nombre: f.descripcion.trim(), p: u.p }), { [f.tipo_de_indicador === 'v_m' ? 'm' : 'a']: n(f.valor) }); return Object.values(o).sort((a, b) => (a.codigo < b.codigo ? -1 : 1)); };
  const regiones = [...new Set(ult.map(f => f.region))].filter(r => r !== 'Nacional');
  const divisiones = divs('Nacional');
  if (divisiones.length !== 12) throw new Error('formato');
  return {
    fuente: 'INDEC, Índice de precios al consumidor (cobertura nacional)', url: 'https://www.indec.gob.ar/indec/web/Nivel4-Tema-3-5-31',
    general, categorias: { 'Núcleo': de('N'), Regulados: de('R'), Estacional: de('E') }, bienesServicios: { Bienes: de('B'), Servicios: de('S') }, divisiones,
    regiones: regiones.map(r => Object.assign({ region: r, p: u.p }, ...ult.filter(f => f.region === r && f.codigo === '0' && f.tipo_de_indicador !== 'Indice').map(f => ({ [f.tipo_de_indicador === 'v_m' ? 'm' : 'a']: n(f.valor) })))),
    divisionesRegion: Object.fromEntries(regiones.map(r => [r, divs(r).map(({ codigo, p, m, a }) => ({ codigo, p, m, a }))])),
  };
}

// Lo que sale solo de la API del INDEC: si la API falla (por ejemplo, porque venció el token), sigue la última copia guardada en Redis
async function conRespaldo(res, clave, armar) {
  let out = null;
  try {
    out = await armar();
    await redis(['SET', clave, JSON.stringify(out)]);
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json(out);
  } catch {
    try { out = JSON.parse(await redis(['GET', clave]) || 'null'); } catch {}
    if (!out) return res.status(502).json({ error: 'No se pudieron leer los datos del INDEC' });
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json(out);
  }
}

// ?alquileres=1: el índice de "Alquiler de la vivienda" del IPC en Gran Buenos Aires. Es la referencia de cuánto subieron
// los alquileres que releva el INDEC; no es un índice de ajuste de contratos.
function alquileres(req, res) {
  return conRespaldo(res, 'alquileres:ultimo', async () => {
    const f = await apiIndec('ipc_nacional?select=periodo,valor&region=eq.GBA&codigo=eq.04.1.1&tipo_de_indicador=eq.Indice&periodo=gte.201912&order=periodo');
    const serie = f.filter(x => /^\d{6}$/.test(x.periodo) && x.valor > 0).map(x => [x.periodo.slice(0, 4) + '-' + x.periodo.slice(4), x.valor]);
    if (serie.length < 24) throw new Error('formato');
    return { fuente: 'INDEC, Índice de precios al consumidor: alquiler de la vivienda (Gran Buenos Aires)', url: 'https://www.indec.gob.ar/indec/web/Nivel4-Tema-3-5-31', serie };
  });
}

// ?precios=1: precio promedio de los productos que releva el IPC (59 en Gran Buenos Aires y 14 en cada región), de la API del INDEC
const unidad = t => String(t || '').replace(/^Valor por\s*/i, '').replace(/^Env\.\s*/i, 'envase de ').replace(/^Bot\.\s*/i, 'botella de ').replace(/^Lata\s+/i, 'lata de ')
  .replace(/\bu$/, 'unidades').replace(/^(Litro|Docena)$/i, x => x.toLowerCase()).trim();
function precios(req, res) {
  return conRespaldo(res, 'precios:ultimo', async () => {
    const d = new Date(); d.setUTCMonth(d.getUTCMonth() - 16);
    const filas = await apiIndec('ipc_nacional?select=region,codigo,descripcion,tipo_de_indicador_descripcion,periodo,valor&tipo_de_indicador=eq.Precio%20promedio&periodo=gte.' + d.toISOString().slice(0, 7).replace('-', '') + '&order=region,codigo,periodo');
    const S = {};
    for (const f of filas) if (f.valor > 0 && /^\d{6}$/.test(f.periodo) && f.region && f.codigo)
      (S[f.region + '|' + f.codigo] ||= { region: f.region, c: f.codigo, n: String(f.descripcion || '').trim(), u: unidad(f.tipo_de_indicador_descripcion), s: {} }).s[f.periodo.slice(0, 4) + '-' + f.periodo.slice(4)] = f.valor;
    const L = Object.values(S), p = L.flatMap(x => Object.keys(x.s)).sort().at(-1);
    if (!p) throw new Error('vacío');
    const antes = k => { const [y, m] = p.split('-').map(Number), t = y * 12 + m - 1 - k; return Math.floor(t / 12) + '-' + String(t % 12 + 1).padStart(2, '0'); };
    const pm = antes(1), pa = antes(12), v1 = (a, b) => (a && b ? Math.round((a / b - 1) * 1000) / 10 : null);
    const regiones = {};
    for (const x of L) if (x.s[p]) (regiones[x.region] ||= []).push({ c: x.c, n: x.n, u: x.u, v: x.s[p], m: v1(x.s[p], x.s[pm]), a: v1(x.s[p], x.s[pa]) });
    for (const r of Object.values(regiones)) r.sort((a, b) => (a.c < b.c ? -1 : 1));
    if (!(regiones.GBA && regiones.GBA.length >= 40) || Object.keys(regiones).length < 6 || Object.values(regiones).some(r => r.length < 10)) throw new Error('formato');
    return { fuente: 'INDEC, Índice de precios al consumidor: precios promedio', url: 'https://www.indec.gob.ar/indec/web/Nivel4-Tema-3-5-31', p, regiones };
  });
}

// ?emae=1: estimador mensual de actividad desde el archivo del INDEC (el portal de datos abiertos a veces lo devuelve vacío)
async function emae(req, res) {
  try {
    const r = await fetch(INDEC + '/ftp/cuadros/economia/sh_emae_mensual_base2004.xls', { signal: AbortSignal.timeout(15000), headers: UA });
    if (!r.ok) throw new Error();
    const filas = leerXls(Buffer.from(await r.arrayBuffer()))[0]?.filas || [];
    const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const serie = [];
    let anio = null;
    for (const f of filas) {
      if (!f) continue;
      if (Number.isFinite(f[0]) && f[0] > 2000) anio = f[0];
      const m = MESES.indexOf(String(f[1] || '').trim().toLowerCase());
      if (!anio || m < 0 || !Number.isFinite(f[2])) continue;
      serie.push({ fecha: anio + '-' + String(m + 1).padStart(2, '0'), original: f[2], ia: num(f[3]), desest: num(f[4]), mm: num(f[5]) });
    }
    const u = serie.at(-1);
    if (serie.length < 100 || !u || !(u.desest > 50 && u.desest < 400)) throw new Error('rango');
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({ fuente: 'INDEC, Estimador mensual de actividad económica (base 2004)', url: INDEC + '/ftp/cuadros/economia/sh_emae_mensual_base2004.xls', serie: serie.slice(-60) });
  } catch {
    return res.status(502).json({ error: 'No se pudo leer el EMAE del INDEC' });
  }
}

// CSV del portal de datos abiertos → filas [fecha 'YYYY-MM', ...números]
const GOB = 'https://infra.datos.gob.ar/catalog/sspm/dataset/';
async function csvGob(ruta) {
  const r = await fetch(GOB + ruta, { signal: AbortSignal.timeout(12000), headers: UA });
  if (!r.ok) throw new Error();
  const lineas = (await r.text()).trim().split(/\r?\n/);
  return { cab: lineas[0].split(','), filas: lineas.slice(1).map(l => l.split(',')).filter(c => /^\d{4}-\d{2}-01$/.test(c[0]))
    .map(c => [c[0].slice(0, 7), ...c.slice(1).map(v => (v === '' ? null : num(+v)))]) };
}
const MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// ?salarios=1: índice de salarios del INDEC, RIPTE y salario mínimo.
// El RIPTE sale de la página de la Secretaría de Seguridad Social, que lo publica antes que el portal de datos abiertos
// (el portal se usa para la serie larga; donde los dos tienen el mes, vale la página oficial).
async function salarios(req, res) {
  const [rIs, rRip, rOf, rMin] = await Promise.allSettled([
    fetch(INDEC + '/ftp/cuadros/sociedad/indice_salarios.csv', { signal: AbortSignal.timeout(12000), headers: UA }).then(r => { if (!r.ok) throw new Error(); return r.arrayBuffer(); }),
    csvGob('158/distribution/158.1/download/remuneracion-imponible-promedio-trabajadores-estables-ripte-total-pais-pesos-serie-mensual.csv'),
    fetch('https://www.argentina.gob.ar/trabajo/seguridadsocial/ripte', { signal: AbortSignal.timeout(10000), headers: UA }).then(r => { if (!r.ok) throw new Error(); return r.text(); }),
    fetch('https://apis.datos.gob.ar/series/api/series/?ids=57.1_SMVMM_0_M_34&format=json&limit=150&sort=desc', { signal: AbortSignal.timeout(8000) }).then(r => { if (!r.ok) throw new Error(); return r.json(); }),
  ]);
  const out = { fuente: 'INDEC (índice de salarios), Secretaría de Seguridad Social (RIPTE) y Consejo del Salario (salario mínimo)' };

  // Índice de salarios (base octubre 2016 = 100): privado registrado, público, total registrado, no registrado, total
  if (rIs.status === 'fulfilled') {
    const n = v => { const x = parseFloat(String(v).replace(',', '.')); return Number.isFinite(x) ? x : null; };
    const indice = [];
    for (const l of new TextDecoder('latin1').decode(rIs.value).split(/\r?\n/)) {
      const c = l.split(';'), f = (c[0] || '').match(/^\d{1,2}\/(\d{1,2})\/(\d{4})$/);
      if (!f || c.length < 6) continue;
      indice.push({ p: f[2] + '-' + f[1].padStart(2, '0'), privado: n(c[1]), publico: n(c[2]), registrado: n(c[3]), noRegistrado: n(c[4]), total: n(c[5]) });
    }
    const u = indice.at(-1);
    if (indice.length > 60 && u && u.registrado > 100) out.indice = indice;
  }

  // RIPTE en pesos: serie larga del portal + los meses de la página oficial
  const ripte = {};
  if (rRip.status === 'fulfilled') for (const [p, v] of rRip.value.filas) if (v > 0 && p >= '2016-01') ripte[p] = v;
  // El portal a veces repite el valor de un mes anterior en el último mes: si pasa, ese mes no se usa
  const ks = Object.keys(ripte).sort();
  if (ks.length > 2 && ripte[ks.at(-1)] === ripte[ks.at(-3)]) delete ripte[ks.at(-1)];
  if (rOf.status === 'fulfilled') {
    const t = rOf.value.replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    for (const m of t.matchAll(/\b(Enero|Febrero|Marzo|Abril|Mayo|Junio|Julio|Agosto|Septiembre|Setiembre|Octubre|Noviembre|Diciembre)\s*\/?\s*(20\d{2})\s*\|\s*\$\s*([\d.]+(?:,\d{1,2})?)\s*\|/gi)) {
      const mes = MESES_ES.indexOf(m[1].toLowerCase().replace('setiembre', 'septiembre'));
      const v = parseFloat(m[3].replace(/\./g, '').replace(',', '.'));
      if (mes >= 0 && v > 1e5 && v < 1e9) ripte[m[2] + '-' + String(mes + 1).padStart(2, '0')] = v;
    }
  }
  const serieRipte = Object.keys(ripte).sort().map(p => ({ p, v: ripte[p] }));
  if (serieRipte.length > 24) out.ripte = serieRipte;

  // Salario mínimo, vital y móvil (mensual): trae también los aumentos ya fijados para los próximos meses
  if (rMin.status === 'fulfilled') {
    const s = ((rMin.value && rMin.value.data) || []).filter(f => f[1] > 0).map(f => ({ p: f[0].slice(0, 7), v: f[1] })).reverse();
    if (s.length > 12) out.minimo = s;
  }
  if (!out.indice && !out.ripte) return res.status(502).json({ error: 'No se pudieron leer los salarios' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?empleo=1: trabajo registrado (SIPA, Secretaría de Trabajo), asalariados privados por provincia y tasas de la EPH (INDEC)
// Códigos de provincia del INDEC (los mismos del mapa del IGN)
const PROVINCIAS = { buenos_aires: '06', caba: '02', catamarca: '10', chaco: '22', chubut: '26', cordoba: '14', corrientes: '18', entre_rios: '30', formosa: '34', jujuy: '38', la_pampa: '42', la_rioja: '46', mendoza: '50', misiones: '54', neuquen: '58', rio_negro: '62', salta: '66', san_juan: '70', san_luis: '74', santa_cruz: '78', santa_fe: '82', santiago_estero: '86', tierra_fuego: '94', tucuman: '90' };
async function empleo(req, res) {
  const [rSipa, rProv, rEph] = await Promise.allSettled([
    csvGob('151/distribution/151.1/download/trabajadores-registrados-modalidad-ocupacional-principal-mensual-total-pais-miles-base-2012.csv'),
    csvGob('154/distribution/154.2/download/asalariados-registrados-sector-privado-segun-provincia-datos-sin-estacionalidad.csv'),
    csvGob('42/distribution/42.3/download/evolucion-principales-variables-ocupacionales-eph-continua-valores-trimestrales.csv'),
  ]);
  const out = { fuente: 'Secretaría de Trabajo (SIPA) e INDEC (EPH), vía datos.gob.ar' };
  const col = (d, nombre) => d.cab.indexOf(nombre);

  // Trabajadores registrados por modalidad, sin estacionalidad (miles)
  if (rSipa.status === 'fulfilled') {
    const d = rSipa.value, K = { privados: 'asalariados_priv_sin_estac', publicos: 'asalariados_pub_sin_estac', casas: 'asalariados_casas_particulares_sin_estac', autonomos: 'independientes_autonomos_sin_estac', monotributo: 'independientes_monotributo_sin_estac', monoSocial: 'independientes_monotributo_social_sin_estac', total: 'total_sin_estac' };
    const idx = Object.fromEntries(Object.entries(K).map(([k, c]) => [k, col(d, c)]));
    if (Object.values(idx).every(i => i > 0)) {
      const s = d.filas.filter(f => f[0] >= '2017-01' && f[idx.total] > 0).map(f => Object.assign({ p: f[0] }, Object.fromEntries(Object.entries(idx).map(([k, i]) => [k, f[i] == null ? null : Math.round(f[i] * 10) / 10]))));
      if (s.length > 24 && s.at(-1).total > 5000) out.sipa = s;
    }
  }
  // Asalariados privados por provincia (miles, sin estacionalidad): los últimos 37 meses
  if (rProv.status === 'fulfilled') {
    const d = rProv.value, f = d.filas.slice(-37), valores = {};
    for (const [k, cod] of Object.entries(PROVINCIAS)) {
      const i = col(d, 'asalariados_priv_sin_estac_' + k);
      if (i > 0) valores[cod] = f.map(x => x[i]);
    }
    if (Object.keys(valores).length === 24 && f.length === 37) out.provincias = { fechas: f.map(x => x[0]), valores };
  }
  // EPH: actividad, empleo, desocupación y subocupación (trimestral, en %)
  if (rEph.status === 'fulfilled') {
    const d = rEph.value, K = { actividad: 'eph_continua_actividad_total', empleo: 'eph_continua_empleo_total', desocupacion: 'eph_continua_desocupacion_total', subocupacion: 'eph_continua_subocupacion_total' };
    const idx = Object.fromEntries(Object.entries(K).map(([k, c]) => [k, col(d, c)]));
    if (Object.values(idx).every(i => i > 0)) {
      const s = d.filas.filter(f => f[0] >= '2016-04' && f[idx.desocupacion] > 0).map(f => Object.assign({ p: f[0] }, Object.fromEntries(Object.entries(idx).map(([k, i]) => [k, f[i] == null ? null : Math.round(f[i] * 1000) / 10]))));
      if (s.length > 8 && s.at(-1).desocupacion < 40) out.eph = s;
    }
  }
  if (!out.sipa && !out.provincias && !out.eph) return res.status(502).json({ error: 'No se pudieron leer los datos de empleo' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?comercio=1: intercambio comercial argentino del INDEC (balanza mensual, exportaciones por rubro,
// importaciones por uso y socios). Los nombres de tres archivos cambian con el año: se buscan en la página del tema.
const MES_RE = /^(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)/i;
async function comercio(req, res) {
  const tema = await fetch(INDEC + '/Nivel4/Tema/3/2/40', { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : '')).catch(() => '');
  const ruta = re => (tema.match(re) || [])[0];
  const xls = async r => {
    if (!r) throw new Error('sin archivo');
    const x = await fetch(INDEC + r, { signal: AbortSignal.timeout(15000), headers: UA });
    if (!x.ok) throw new Error('archivo');
    return leerXls(Buffer.from(await x.arrayBuffer()))[0]?.filas || [];
  };
  const [rBal, rRub, rUso, rPai] = await Promise.allSettled([
    xls('/ftp/cuadros/economia/balanmensual.xls'),
    xls(ruta(/\/ftp\/cuadros\/economia\/expo_grandes_rubros_\d{4}_\d{4}\.xls/)),
    xls(ruta(/\/ftp\/cuadros\/economia\/impo_uso_economico_\d{4}_\d{4}\.xls/)),
    xls(ruta(/\/ftp\/cuadros\/economia\/balan_continentes_paises_\d{4}_\d{4}\.xls/)),
  ]);
  const txt = v => String(v ?? '').replace(/\s+/g, ' ').trim();
  const informe = ruta(/\/uploads\/informesdeprensa\/ica_\d{2}_\d{2}[A-Za-z0-9]*\.pdf/);
  const out = { fuente: 'INDEC, Intercambio comercial argentino', url: INDEC + '/Nivel4/Tema/3/2/40', informe: informe ? INDEC + informe : null };

  // Balanza mensual desde 1990 (millones de dólares): el año figura solo en enero
  if (rBal.status === 'fulfilled') {
    const f = rBal.value, cab = f.find(r => r && r.some(v => txt(v) === 'Exportaciones') && r.some(v => txt(v) === 'Saldo')) || [];
    const ce = cab.findIndex(v => txt(v) === 'Exportaciones'), ci = cab.findIndex(v => txt(v) === 'Importaciones'), cs = cab.findIndex(v => txt(v) === 'Saldo');
    const serie = [];
    let anio = null;
    for (const r of f) {
      if (!r || ce < 0) continue;
      const a = txt(r[0]).match(/^(\d{4})/); if (a) anio = +a[1];
      const m = txt(r[1]).match(MES_RE);
      if (!anio || !m || !Number.isFinite(r[ce]) || !Number.isFinite(r[ci])) continue;
      const mes = MESES_ES.indexOf(m[1].toLowerCase().replace('setiembre', 'septiembre')) + 1;
      serie.push({ p: anio + '-' + String(mes).padStart(2, '0'), expo: r[ce], impo: r[ci], saldo: Number.isFinite(r[cs]) ? r[cs] : r[ce] - r[ci] });
    }
    const u = serie.at(-1);
    if (serie.length > 200 && u && u.expo > 1000 && u.expo < 50000) out.mensual = serie.filter(x => x.p >= '2016-01');
  }

  // Acumulado del año por categoría: exportaciones por grandes rubros e importaciones por uso económico
  const porCategoria = f => {
    const cab = f.find(r => r && r.some(v => txt(v) === 'Total') && r.filter(v => typeof v === 'string' && /\(|Resto/.test(v)).length >= 3);
    const acum = f.find(r => r && r.some(v => /^Total acumulado/i.test(txt(v))));
    const anios = f.find(r => r && r.some(v => /^Año \d{4}/.test(txt(v))));
    if (!cab || !acum || !anios) return null;
    const categorias = cab.map((v, i) => [i, txt(v)]).filter(([, v]) => v.length > 3 && !/^Per[ií]odo/.test(v))
      .map(([i, nombre]) => ({ nombre, actual: num(acum[i]), anterior: num(acum[i + 1]) })).filter(c => c.actual != null && c.anterior != null);
    const hasta = (txt(acum.find(v => /^Total acumulado/i.test(txt(v)))).match(/(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)/i) || [])[1];
    const anio = +(txt(anios.find(v => /^Año \d{4}/.test(txt(v)))).match(/\d{4}/) || [])[0];
    return categorias.length >= 4 && hasta && anio ? { anio, hasta: hasta.toLowerCase(), categorias } : null;
  };
  if (rRub.status === 'fulfilled') out.rubros = porCategoria(rRub.value);
  if (rUso.status === 'fulfilled') out.usos = porCategoria(rUso.value);

  // Socios comerciales: acumulado del año por país (miles de dólares → millones)
  if (rPai.status === 'fulfilled') {
    const f = rPai.value, cab = f.find(r => r && r.some(v => txt(v) === 'Exportaciones') && r.some(v => txt(v) === 'Importaciones'));
    if (cab) {
      // La columna de los nombres: desde octubre de 2026 la primera viene vacía
      const ce = cab.findIndex(v => txt(v) === 'Exportaciones'), ci = cab.findIndex(v => txt(v) === 'Importaciones'), cn = Math.max(0, cab.findIndex(v => /pa[ií]ses/i.test(txt(v))));
      const periodo = txt((f[f.indexOf(cab) + 1] || [])[ce]).replace(/[e*]+$/, '');
      const mill = v => (Number.isFinite(v) ? Math.round(v / 100) / 10 : 0);
      const filas = f.filter(r => r && typeof r[cn] === 'string' && txt(r[cn]) && (Number.isFinite(r[ce]) || Number.isFinite(r[ci])));
      const fila = r => ({ nombre: txt(r[cn]).replace(/^Total de /, ''), expo: mill(r[ce]), expoAnt: mill(r[ce + 1]), impo: mill(r[ci]), impoAnt: mill(r[ci + 1]) });
      // Las filas con sangría son aperturas de la fila de arriba (por ejemplo, China sin Hong Kong ni Macao)
      const paises = filas.filter(r => !/^\s/.test(r[cn]) && !/^Total|^Los demás|^Resto/i.test(txt(r[cn]))).map(fila).sort((a, b) => b.expo + b.impo - a.expo - a.impo).slice(0, 12);
      const continentes = filas.filter(r => /^Total de /.test(txt(r[cn]))).map(fila);
      if (paises.length >= 8) out.socios = { periodo, paises, continentes };
    }
  }
  if (!out.mensual) return res.status(502).json({ error: 'No se pudo leer el intercambio comercial del INDEC' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?fiscal=1: ingresos, gastos y resultado del Sector Público Nacional no financiero (base caja, Secretaría de Hacienda)
// y la recaudación tributaria. La serie sale del IMIG del portal de datos abiertos; si Hacienda ya publicó un mes más
// nuevo en su planilla oficial (el comunicado mensual), se suma ese mes con los totales de la planilla.
const ARG = 'https://www.argentina.gob.ar';
async function planillaHacienda() {
  const pag = await fetch(ARG + '/economia/sechacienda', { signal: AbortSignal.timeout(8000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const notas = [...new Set([...pag.matchAll(/href="(\/noticias\/en-(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)-el-sector-publico-nacional[a-z0-9-]{0,160})"/g)].map(m => m[1]))].slice(0, 3);
  const planillas = (await Promise.all(notas.map(n => fetch(ARG + n, { signal: AbortSignal.timeout(8000), headers: UA }).then(r => (r.ok ? r.text() : '')).catch(() => ''))))
    .flatMap(t => [...t.matchAll(/https:\/\/www\.argentina\.gob\.ar\/sites\/default\/files\/(\d{4})\/(\d{2})\/([a-z]+)_(\d{2})(?:_\d)?\.xlsx/g)])
    .map(m => ({ url: m[0], mes: MESES_ES.indexOf(m[3]) + 1, anio: 2000 + +m[4] })).filter(x => x.mes > 0)
    .sort((a, b) => b.anio * 12 + b.mes - (a.anio * 12 + a.mes));
  if (!planillas.length) return null;
  const r = await fetch(planillas[0].url, { signal: AbortSignal.timeout(10000), headers: UA });
  if (!r.ok || +(r.headers.get('content-length') || 0) > 5e6) return null;
  const filas = leerXlsx(Buffer.from(await r.arrayBuffer()))[0]?.filas || [];
  const t = v => String(v ?? '').replace(/\s+/g, ' ').trim();
  const titulo = filas.flat().find(v => typeof v === 'string' && /BASE CAJA - /.test(v)) || '';
  const tm = titulo.match(/BASE CAJA - ([A-ZÁÉÍÓÚ]+) (\d{4})/);
  const p = { anio: planillas[0].anio, mes: planillas[0].mes };
  if (!tm || MESES_ES.indexOf(tm[1].toLowerCase()) + 1 !== p.mes || +tm[2] !== p.anio) return null;   // la planilla tiene que ser del mes que dice el nombre
  const cab = filas.find(f => f && f.some(v => /^T\s*O\s*T\s*A\s*L$/.test(t(v))));
  const col = cab ? cab.findLastIndex(v => /^T\s*O\s*T\s*A\s*L$/.test(t(v))) : -1;
  const fila = re => { const f = filas.find(x => x && re.test(t(x[1]))); return f && Number.isFinite(f[col]) ? f[col] : null; };
  const ingresos = fila(/^INGRESOS ANTES DE FIGURAT/), primario = fila(/^RESULTADO PRIMARIO/), financiero = fila(/^RESULTADO FINANCIERO/), intereses = fila(/^\. Intereses Netos/);
  if ([ingresos, primario, financiero, intereses].some(v => v == null) || Math.abs(primario - intereses - financiero) > 5) return null;
  return { p: p.anio + '-' + String(p.mes).padStart(2, '0'), ingresos, gastos: ingresos - primario, primario, intereses, financiero, planilla: planillas[0].url };
}
// Columnas del IMIG agrupadas para leerlas más fácil
const IMIG_ING = { iva: ['iva_neto_reintegros'], ganancias: ['ganancias'], segSocial: ['aportes_contribuciones_seguridad_social'], cheque: ['debitos_creditos'], exportaciones: ['derechos_exportacion'], importaciones: ['derechos_importacion'],
  otrosImpuestos: ['bienes_personales', 'impuestos_internos', 'combustibles', 'resto_tributarios'], rentas: ['fgs_cobradas_sector_privado_sector_publico_financiero', 'resto_rentas_propiedad'], otros: ['ingresos_no_tributarios', 'transferencias_corrientes', 'resto_ingresos_corrientes', 'ingresos_capital'] };
const IMIG_GAS = { jubilaciones: ['jubilaciones_pensiones_contributivas'], asignaciones: ['asignacion_familiares_hijo'], pensionesNC: ['pensiones_no_contributivas'], pami: ['prestaciones_inssjp'], otrosProgramas: ['otros_programas'],
  energia: ['energia'], transporte: ['transporte'], otrosSubsidios: ['otras_funciones'], salarios: ['salarios'], funcionamiento: ['otros_gastos_funcionamiento'],
  provincias: ['transferencias_corrientes_provincias_educacion', 'transferencias_corrientes_provincias_seguridad_social', 'transferencias_corrientes_provincias_desarrollo_social', 'transferencias_corrientes_provincias_salud', 'transferencias_corrientes_provincias_otras'],
  universidades: ['otros_corrientes_transferencias_universidades'], empresas: ['otros_corrientes_deficit_operativo_empresas_publicas'], otrosCorrientes: ['otros_corrientes_resto'], capital: ['capital_', 'fondo_federal_solidario'] };
// Oferta y demanda globales del INDEC. El nombre del archivo cambia con cada informe.
async function ofertaDemanda() {
  const tema = await fetch(INDEC + '/Nivel4/Tema/3/9/47', { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const ruta = (tema.match(/\/ftp\/cuadros\/economia\/sh_oferta_demanda_\d{2}_\d{2}\.xls/) || [])[0];
  if (!ruta) throw new Error('sin archivo');
  const x = await fetch(INDEC + ruta, { signal: AbortSignal.timeout(15000), headers: UA });
  if (!x.ok) throw new Error('archivo');
  return leerXls(Buffer.from(await x.arrayBuffer()));
}
// PBI a precios corrientes del INDEC (millones de pesos, trimestral, en valores anualizados)
async function pibCorriente() {
  const s = ((await ofertaDemanda()).find(h => /^cuadro 8$/i.test(h.nombre.trim())) || {}).filas || [];
  const fila = s.find(r => r && String(r[1] || '').trim() === 'Producto Interno Bruto'), anios = s[3] || [], trims = s[4] || [];
  if (!fila) throw new Error('sin PBI');
  let anio = null; const out = [];
  for (let c = 2; c < fila.length; c++) {
    const a = parseInt(String(anios[c] ?? ''), 10); if (a > 2000) anio = a;
    const q = String(trims[c] ?? '').match(/^(\d)º trimestre/);
    if (anio && q && Number.isFinite(fila[c])) out.push([anio + 'Q' + q[1], Math.round(fila[c])]);
  }
  return out;
}
// Deuda bruta de la Administración Central (Secretaría de Finanzas, boletín mensual, millones de dólares).
// Las fechas vienen como número de Excel o como "jul-26 (*)" (datos preliminares).
const DEUDA_MONEDA = { pesos: 'Pesos no ajustable por CER', cer: 'Pesos ajustable por CER', dolares: 'Dólares', fmi: 'DEG', euros: 'Euros', yenes: 'Yenes', otras: 'Otras monedas' };
async function deudaTesoro() {
  const pag = await fetch('https://www.argentina.gob.ar/economia/finanzas/datos-mensuales', { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const ruta = (pag.match(/\/sites\/default\/files\/boletin_mensual_\d{2}_\d{2}_\d{4}[\w-]*\.xlsx/) || [])[0];
  if (!ruta) throw new Error('sin archivo');
  const x = await fetch('https://www.argentina.gob.ar' + ruta, { signal: AbortSignal.timeout(20000), headers: UA });
  if (!x.ok) throw new Error('archivo');
  const H = Object.fromEntries(leerXlsx(Buffer.from(await x.arrayBuffer())).map(h => [h.nombre.trim(), h.filas]));
  const fecha = v => { if (typeof v === 'number' && v > 40000) return fechaExcel(v).slice(0, 7); const m = String(v || '').match(/^([a-z]{3})[a-z]*-(\d{2})/i); const i = m ? MES_CORTO.indexOf(m[1].toLowerCase()) : -1; return i < 0 ? null : '20' + m[2] + '-' + String(i + 1).padStart(2, '0'); };
  const leer = hoja => { const f = H[hoja] || [], cab = f.find(r => r && r.filter(v => typeof v === 'number' && v > 40000).length > 20) || [];
    const cols = cab.map((v, i) => [i, fecha(v)]).filter(c => c[1]);
    return { fechas: cols.map(c => c[1]), fila: t => { const r = f.find(r => r && String(r[1] || '').trim().startsWith(t)); return r ? cols.map(([i]) => (Number.isFinite(r[i]) ? Math.round(r[i]) : null)) : null; } }; };
  const a1 = leer('A.1'), a3 = leer('A.3'), total = a1.fila('A- DEUDA BRUTA');
  const mon = Object.fromEntries(Object.entries(DEUDA_MONEDA).map(([k, t]) => [k, a3.fila(t)]));
  if (!total || Object.values(mon).some(v => !v) || a1.fechas.join() !== a3.fechas.join() || a1.fechas.length < 24) throw new Error('formato');
  // "Otras" junta euros, yenes, otras monedas y la deuda en pago diferido o pendiente de reestructuración (lo que falta para el total)
  const otras = total.map((t, i) => t - mon.pesos[i] - mon.cer[i] - mon.dolares[i] - mon.fmi[i]);
  return { fechas: a1.fechas, total, pesos: mon.pesos, cer: mon.cer, dolares: mon.dolares, fmi: mon.fmi, otras };
}
async function fiscal(req, res) {
  const [rImig, rRec, rOf, rPib, rDeu] = await Promise.allSettled([
    csvGob('452/distribution/452.3/download/imig-mensual.csv'),
    csvGob('172/distribution/172.3/download/recaudacion-tributaria-datos-mensuales.csv'),
    planillaHacienda(),
    pibCorriente(),
    deudaTesoro(),
  ]);
  const out = { fuente: 'Secretaría de Hacienda (base caja del Sector Público Nacional no financiero y recaudación tributaria)' };
  if (rImig.status === 'fulfilled') {
    const d = rImig.value, idx = c => d.cab.indexOf(c);
    const suma = (f, grupo) => Object.fromEntries(Object.entries(grupo).map(([k, cols]) => [k, Math.round(d.cab.reduce((a, c, i) => a + (cols.some(x => (x.endsWith('_') ? c.startsWith(x) : c === x)) && Number.isFinite(f[i]) ? f[i] : 0), 0))]));
    const [iRP, iInt, iRF] = [idx('resultado_primario'), idx('intereses_netos'), idx('resultado_financiero')];
    if (iRP > 0 && iInt > 0 && iRF > 0) {
      const serie = d.filas.filter(f => f[0] >= '2017-01' && Number.isFinite(f[iRP])).map(f => {
        const ing = suma(f, IMIG_ING), gas = suma(f, IMIG_GAS), ingresos = Object.values(ing).reduce((a, b) => a + b, 0);
        return { p: f[0], ingresos, gastos: Object.values(gas).reduce((a, b) => a + b, 0), primario: Math.round(f[iRP]), intereses: Math.round(f[iInt]), financiero: Math.round(f[iRF]), ing, gas };
      });
      // Control: ingresos menos gastos tiene que dar el resultado primario publicado
      if (serie.length > 24 && serie.every(x => Math.abs(x.ingresos - x.gastos - x.primario) < 50)) out.mensual = serie;
    }
  }
  if (rOf.status === 'fulfilled' && rOf.value && out.mensual) {
    const o = rOf.value, u = out.mensual.at(-1);
    if (o.p > u.p) out.mensual.push({ p: o.p, ingresos: Math.round(o.ingresos), gastos: Math.round(o.gastos), primario: Math.round(o.primario), intereses: Math.round(o.intereses), financiero: Math.round(o.financiero), planilla: true });
    out.planilla = o.planilla;
  }
  if (rRec.status === 'fulfilled') {
    const d = rRec.value, K = { total: 'total_recaudacion', dgi: 'subtotal_dgi', aduana: 'subtotal_dga', segSocial: 'seguridad_social' };
    const idx = Object.fromEntries(Object.entries(K).map(([k, c]) => [k, d.cab.indexOf(c)]));
    if (Object.values(idx).every(i => i > 0)) {
      const s = d.filas.filter(f => f[0] >= '2016-01' && f[idx.total] > 0).map(f => Object.assign({ p: f[0] }, Object.fromEntries(Object.entries(idx).map(([k, i]) => [k, Math.round(f[i])]))));
      if (s.length > 24) out.recaudacion = s;
    }
  }
  if (rPib.status === 'fulfilled' && rPib.value.length > 40) out.pib = rPib.value;
  if (rDeu.status === 'fulfilled') out.deuda = rDeu.value;
  if (!out.mensual && !out.recaudacion) return res.status(502).json({ error: 'No se pudieron leer las cuentas fiscales' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?sectores=1: indicadores de actividad de cada sector, del portal de datos abiertos (INDEC, Ministerio de Economía,
// BCRA, cámaras). Los montos en pesos se pasan a pesos del último mes con el IPC del INDEC.
const SECTORES = {
  ipi: '453.1_SERIE_ORIGNAL_0_0_14_46', vehiculos: '453.2_VEHICULOS_RES_0_0_21_54', acero: '359.3_ACERO_CRUDUDO__11',
  capacidad: '31.3_UNG_2004_M_18', molienda: '453.2_MOLIENDA_OSAS_0_0_20_8', isac: '33.2_ISAC_NIVELRAL_0_M_18_63',
  cemento: '38.3_CEM_1994_M_7', super: '455.1_VENTAS_PRENAL_0_M_34_10', mayoristas: '456.1_VENTAS_PRENAL_0_M_34_85',
  shoppings: '458.1_VENTAS_TOTNAL_0_M_42_19', autosA: '330.3_VENTAS_MERLES__34', autosU: '330.3_VENTAS_MERIOS__34',
  confianza: '380.3_ICC_NACIONNAL_0_T_12', electricidad: '302.3_ELEC_GAS_AGWH_0_S_35', gas: '41.3_GN_0_A_11',
  peajes: '302.3_PEAJES_RUTC_U_0_S_18', servicios: '302.3_S_ORIGINALRAL_0_S_21', agro: '349.2_ACUM_MENSUAL__13',
  faena: '40.3_VC_0_M_15', iva: '142.3_IVA_D_2001_M_7', cheque: '142.3_CREDI_2001_M_24', ivaAduana: '142.3_IVA_DA_2001_M_7',
  prestConsumo: '91.1_DETALLE_PREND_0_0_33', prestComerciales: '91.1_PRESTAMOS_LES_0_0_37', prestHipotecarios: '91.1_DETALLE_PRPOT_0_0_53',
  ipcPortal: '148.3_INIVELNAL_DICI_M_26',
};
const EN_PESOS = ['iva', 'cheque', 'ivaAduana', 'prestConsumo', 'prestComerciales', 'prestHipotecarios'];
// Supermercados, autoservicios mayoristas, centros de compras y capacidad instalada salen semanas antes en los archivos del INDEC
// que en el portal: se leen de ahí (los nombres de dos archivos cambian con cada informe y se buscan en la página del tema).
const planillaIndec = async (ruta, tema) => {
  if (!ruta) {
    const pag = await fetch(INDEC + tema.pagina, { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : ''));
    ruta = (pag.match(tema.re) || [])[0];
    if (!ruta) throw new Error('sin archivo');
  }
  const x = await fetch(INDEC + ruta, { signal: AbortSignal.timeout(15000), headers: UA });
  if (!x.ok) throw new Error('archivo');
  const buf = Buffer.from(await x.arrayBuffer());
  return buf[0] === 0x50 ? leerXlsx(buf) : leerXls(buf);   // "PK": .xlsx; si no, .xls
};
// Cuadro 1 de las encuestas de comercio: fecha de Excel y el índice de ventas a precios constantes, serie original
const ventasIndec = H => {
  const f = (H.find(h => /cuadro\s*(web_)?1\.?$/i.test(h.nombre.trim())) || {}).filas || [];
  if (!f.some(r => r && /precios constantes/i.test(String(r[0] || ''))) || !f.some(r => r && /Serie original/i.test(String(r[1] || '')))) throw new Error('formato');
  return f.filter(r => r && typeof r[0] === 'number' && r[0] > 40000 && Number.isFinite(r[1])).map(r => [fechaExcel(r[0]).slice(0, 7), r[1]]);
};
// Capacidad instalada: filas "Año 2026" y después un mes por fila, con el nivel general en la segunda columna
const capacidadIndec = H => {
  let anio = null; const out = [];
  for (const r of (H[0] && H[0].filas) || []) {
    if (!r) continue;
    const a = String(r[0] ?? '').match(/^Año (\d{4})/); if (a) { anio = a[1]; continue; }
    const m = MESES_ES.indexOf(String(r[0] ?? '').replace(/[^a-záéíóú]/gi, '').toLowerCase());
    if (anio && m >= 0 && Number.isFinite(r[1])) out.push([anio + '-' + String(m + 1).padStart(2, '0'), r[1]]);
  }
  if (out.length < 24) throw new Error('formato');
  return out;
};
// Cuadro 1 del IPI manufacturero y del ISAC: el año (a veces "2026*") y el mes en las primeras columnas, y a continuación
// el índice de la serie original. El nombre del archivo lleva el año (sh_isac_2026.xls) y se busca en la página del tema.
const IPI_INDEC = { pagina: '/Nivel4/Tema/3/6/14', re: /\/ftp\/cuadros\/economia\/sh_ipi_manufacturero_\d{4}\.xls/ };
const ISAC_INDEC = { pagina: '/Nivel4/Tema/3/3/42', re: /\/ftp\/cuadros\/economia\/sh_isac_\d{4}\.xls/ };
const cuadro1Indec = H => {
  let anio = null; const out = [];
  for (const r of (H.find(h => /^cuadro\s*1$/i.test(h.nombre.trim())) || {}).filas || []) {
    if (!r) continue;
    for (let i = 0; i < 3; i++) { const a = String(r[i] ?? '').trim().match(/^(\d{4})\*?$/); if (a) anio = a[1]; }
    const i = r.findIndex((c, k) => k < 4 && MESES_ES.includes(String(c ?? '').trim().toLowerCase()));
    if (!anio || i < 0 || !Number.isFinite(r[i + 1])) continue;
    out.push([anio + '-' + String(MESES_ES.indexOf(String(r[i]).trim().toLowerCase()) + 1).padStart(2, '0'), r[i + 1]]);
  }
  if (out.length < 60) throw new Error('formato');
  return out;
};
async function ultimosIndec() {
  const [sup, may, cc, uc, ipi, isac] = await Promise.allSettled([
    planillaIndec('/ftp/cuadros/economia/serie_supermercados.xlsx').then(ventasIndec),
    planillaIndec('/ftp/cuadros/economia/serie_autoservicios_mayoristas.xlsx').then(ventasIndec),
    planillaIndec(null, { pagina: '/Nivel4/Tema/3/1/36', re: /\/ftp\/cuadros\/economia\/sh_compras_\d{2}_\d{2}\.xls/ }).then(ventasIndec),
    planillaIndec(null, { pagina: '/Nivel4/Tema/3/6/15', re: /\/ftp\/cuadros\/economia\/sh_capacidad_\d{2}_\d{2}\.xls/ }).then(capacidadIndec),
    planillaIndec(null, IPI_INDEC).then(cuadro1Indec),
    planillaIndec(null, ISAC_INDEC).then(cuadro1Indec),
  ]);
  const ok = r => (r.status === 'fulfilled' ? r.value : []);
  return { super: ok(sup), mayoristas: ok(may), shoppings: ok(cc), capacidad: ok(uc), ipi: ok(ipi), isac: ok(isac) };
}
// ?industria=1: IPI manufacturero e ISAC para el panel de actividad. El portal de datos abiertos tarda días o semanas en
// cargar el último mes (el 12/11/2026 seguía en agosto, con septiembre publicado el 6/11): encima van los archivos del INDEC.
async function industria(req, res) {
  const [rp, ri, rc] = await Promise.allSettled([
    fetch('https://apis.datos.gob.ar/series/api/series/?format=json&limit=1000&start_date=2017-01-01&ids=' + SECTORES.ipi + ',' + SECTORES.isac, { signal: AbortSignal.timeout(15000) })
      .then(r => { if (!r.ok) throw new Error(); return r.json(); }),
    planillaIndec(null, IPI_INDEC).then(cuadro1Indec),
    planillaIndec(null, ISAC_INDEC).then(cuadro1Indec),
  ]);
  const portal = k => (rp.status === 'fulfilled' ? rp.value.data.filter(f => Number.isFinite(f[k])).map(f => [f[0].slice(0, 7), f[k]]) : []);
  const unir = (base, r) => { const m = Object.fromEntries(base); if (r.status === 'fulfilled') for (const [p, v] of r.value) if (p >= '2017-01') m[p] = v; return Object.entries(m).sort((a, b) => (a[0] < b[0] ? -1 : 1)); };
  const ipi = unir(portal(1), ri), isac = unir(portal(2), rc);
  if (ipi.length < 24 && isac.length < 24) return res.status(502).json({ error: 'No se pudieron leer la industria y la construcción' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json({ fuente: 'INDEC (IPI manufacturero e ISAC, serie original) y portal de datos abiertos', ipi, isac });
}
async function sectores(req, res) {
  try {
    const ids = Object.values(SECTORES), grupos = [];
    for (let i = 0; i < ids.length; i += 10) grupos.push(ids.slice(i, i + 10));
    const [rCsv, rInd, ...rs] = await Promise.allSettled([
      fetch(INDEC + '/ftp/cuadros/economia/serie_ipc_divisiones.csv', { signal: AbortSignal.timeout(15000), headers: UA }).then(r => { if (!r.ok) throw new Error(); return r.arrayBuffer(); }),
      ultimosIndec(),
      ...grupos.map(g => fetch('https://apis.datos.gob.ar/series/api/series/?format=json&limit=1000&start_date=2017-01-01&ids=' + g.join(','), { signal: AbortSignal.timeout(15000) })
        .then(r => { if (!r.ok) throw new Error(); return r.json(); })),
    ]);
    const col = {};
    rs.forEach((r, n) => { if (r.status === 'fulfilled') grupos[n].forEach((id, k) => { col[id] = r.value.data.filter(f => Number.isFinite(f[k + 1])).map(f => [f[0].slice(0, 7), f[k + 1]]); }); });
    const s = Object.fromEntries(Object.entries(SECTORES).map(([k, id]) => [k, col[id] || []]));
    // Encima del portal, lo que ya publicó el INDEC en sus archivos (mismos valores y los meses que al portal le faltan)
    if (rInd.status === 'fulfilled') for (const [k, filas] of Object.entries(rInd.value)) {
      if (!filas.length) continue;
      const m = Object.fromEntries(s[k]); for (const [p, v] of filas) if (p >= '2017-01') m[p] = v;
      s[k] = Object.entries(m).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    }
    // IPC: el portal y, encima, el archivo del INDEC (que trae el último mes antes que el portal)
    const ipc = Object.fromEntries(s.ipcPortal);
    if (rCsv.status === 'fulfilled') for (const linea of new TextDecoder('latin1').decode(rCsv.value).split(/\r?\n/)) {
      const c = linea.split(';');
      if (c[0] === '0' && /^\d{6}$/.test(c[3]) && c[7] && c[7].trim() === 'Nacional') { const v = parseFloat(String(c[4]).replace(',', '.')); if (Number.isFinite(v)) ipc[c[3].slice(0, 4) + '-' + c[3].slice(4)] = v; }
    }
    const ipcHasta = Object.keys(ipc).sort().at(-1);
    for (const k of EN_PESOS) s[k] = s[k].filter(([p]) => ipc[p]).map(([p, v]) => [p, v * ipc[ipcHasta] / ipc[p]]);
    // Autos: automóviles más utilitarios, solo los meses con los dos datos
    const u = Object.fromEntries(s.autosU);
    s.autos = s.autosA.filter(([p]) => u[p] != null).map(([p, v]) => [p, v + u[p]]);
    delete s.autosA; delete s.autosU; delete s.ipcPortal;
    const r4 = v => Number(v.toPrecision(5));
    const series = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.map(([p, x]) => [p, r4(x)])]));
    // Si el portal no contesta, lo que falta sale de la última copia buena (los montos en pesos, llevados al último IPC);
    // si no hay copia, van solo los datos que salen de los archivos del INDEC, y se vuelve a probar en 10 minutos
    const llenas = () => Object.values(series).filter(v => v.length > 24).length, completo = llenas() >= 15;
    if (!completo) {
      let c = null; try { c = JSON.parse(await redis(['GET', 'indec:copia:sectores']) || 'null'); } catch {}
      const f = c && c.ipcHasta && ipc[c.ipcHasta] && ipc[ipcHasta] ? ipc[ipcHasta] / ipc[c.ipcHasta] : null;
      for (const [k, v] of Object.entries((c && c.series) || {})) {
        if ((series[k] || []).length > 24 || !Array.isArray(v)) continue;
        if (!EN_PESOS.includes(k)) series[k] = v; else if (f) series[k] = v.map(([p, x]) => [p, r4(x * f)]);
      }
      if (llenas() < 5) throw new Error('pocas series');
    }
    // Los identificadores van para el enlace de descarga de cada serie
    const { autosA, autosU, ipcPortal, ...idsSerie } = SECTORES;
    idsSerie.autos = autosA + ',' + autosU;
    res.setHeader('Cache-Control', completo ? 's-maxage=21600, stale-while-revalidate=604800' : 's-maxage=600, stale-while-revalidate=86400');
    return res.status(200).json({ actualizado: new Date().toISOString(), ipcHasta, ids: idsSerie, series, ...(completo ? {} : { parcial: true }) });
  } catch {
    return res.status(502).json({ error: 'No se pudieron leer los indicadores sectoriales' });
  }
}

// ?presupuesto=1: el presupuesto de la Administración Nacional del año y cuánto se gastó, de Presupuesto Abierto.
// El archivo anual se actualiza todos los días; en enero, hasta que aparece el del año nuevo, se usa el anterior.
const PRESU = a => 'https://dgsiaf-repo.mecon.gob.ar/repository/pa/datasets/' + a + '/credito-anual-' + a + '.zip';
// CSV del crédito anual → totales por finalidad, función, jurisdicción e inciso: [presupuestado, vigente, devengado] en millones
export function agregarPresupuesto(texto) {
  const L = texto.replace(/^﻿/, '').split(/\r?\n/), cab = L[0].split(',');
  const K = ['finalidad_desc', 'funcion_desc', 'jurisdiccion_desc', 'inciso_desc', 'credito_presupuestado', 'credito_vigente', 'credito_devengado', 'ultima_actualizacion_fecha'].map(n => cab.indexOf(n));
  if (K.some(i => i < 0)) throw new Error('columnas');
  // Los montos vienen entre comillas y con coma decimal: "112314,62"
  const campos = l => { if (!l.includes('"')) return l.split(','); const o = []; let c = '', q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"') { if (l[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; } else if (ch === '"') q = true; else if (ch === ',') { o.push(c); c = ''; } else c += ch; }
    o.push(c); return o; };
  const n = x => parseFloat(String(x).replace(',', '.')) || 0;
  const out = { total: [0, 0, 0], fin: {}, fun: {}, jur: {}, inc: {} }, sumar = (o, k, v) => { const a = o[k] = o[k] || [0, 0, 0]; v.forEach((x, i) => (a[i] += x)); };
  let fecha = '';
  for (let i = 1; i < L.length; i++) {
    if (!L[i]) continue;
    const c = campos(L[i]), v = [n(c[K[4]]), n(c[K[5]]), n(c[K[6]])];
    sumar(out, 'total', v); sumar(out.fin, c[K[0]], v); sumar(out.fun, c[K[0]] + '|' + c[K[1]], v); sumar(out.jur, c[K[2]], v); sumar(out.inc, c[K[3]], v);
    fecha = c[K[7]] || fecha;
  }
  const r = a => a.map(x => Math.round(x));
  out.total = r(out.total); for (const g of ['fin', 'fun', 'jur', 'inc']) for (const k in out[g]) out[g][k] = r(out[g][k]);
  out.fecha = (fecha.match(/(\d{1,2} \w+ \d{4})/) || [])[1] || '';
  return out;
}
async function presupuesto(req, res) {
  try {
    let anio = new Date().getUTCFullYear(), r = await fetch(PRESU(anio), { signal: AbortSignal.timeout(20000), headers: UA });
    if (r.status === 404) { anio--; r = await fetch(PRESU(anio), { signal: AbortSignal.timeout(20000), headers: UA }); }
    if (!r.ok) throw new Error();
    const zip = archivos(Buffer.from(await r.arrayBuffer()), 400e6), nombre = Object.keys(zip).find(x => /\.csv$/i.test(x));
    const d = agregarPresupuesto(zip[nombre]().toString('utf8'));
    if (!(d.total[1] > 0)) throw new Error('vacío');
    res.setHeader('Cache-Control', 's-maxage=43200, stale-while-revalidate=604800');
    return res.status(200).json({ anio, ...d });
  } catch {
    return res.status(502).json({ error: 'No se pudo leer el presupuesto' });
  }
}

// ?energia=1: petróleo y gas (convencional y no convencional), litio, oro y plata del IPI minero del INDEC,
// (el comercio exterior de energía sale de ?comercio=1).
async function energia(req, res) {
  try {
    const r0 = await fetch(INDEC + '/ftp/cuadros/economia/serie_ipi_minero.xlsx', { signal: AbortSignal.timeout(15000), headers: UA });
    if (!r0.ok) throw new Error();
    const rx = await r0.arrayBuffer();
    const H = Object.fromEntries(leerXlsx(Buffer.from(rx)).map(h => [h.nombre, h.filas]));
    // Filas [n, año (solo en enero, a veces con asterisco), mes, valores...]
    const filas = (hoja, cols) => { let anio = null; const out = [];
      for (const f of H[hoja] || []) {
        if (!f || typeof f[2] !== 'string') continue;
        const a = parseInt(String(f[1] ?? ''), 10); if (a > 2000) anio = a;
        const m = MESES_ES.indexOf(f[2].replace(/[^a-záéíóú]/gi, '').toLowerCase());
        if (!anio || m < 0) continue;
        const v = cols.map(c => num(typeof f[c] === 'number' ? f[c] : NaN));
        if (v.every(x => x == null)) continue;
        out.push([anio + '-' + String(m + 1).padStart(2, '0'), ...v.map(x => (x == null ? null : Number(x.toPrecision(6))))]);
      }
      return out; };
    const petroleo = filas('Cuadro 5', [3, 4, 5]), gas = filas('Cuadro 6', [3, 4, 5]);
    if (petroleo.length < 60 || gas.length < 60) throw new Error('pocos datos');
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({ fuente: 'INDEC, Índice de producción industrial minero', url: INDEC + '/ftp/cuadros/economia/serie_ipi_minero.xlsx',
      petroleo, gas, litio: filas('Cuadro 7', [3]), ipi: filas('Cuadro 1', [3, 7]), oroPlata: filas('Cuadro 2', [9]) });
  } catch {
    return res.status(502).json({ error: 'No se pudieron leer los datos de energía y minería' });
  }
}

// ?cambiario=1: balance cambiario del BCRA (dólares que entran y salen por el mercado de cambios).
// Fuente: la API Indicadores Cambiarios del BCRA (salió en dic-2026 y trae un mes más que el portal). Sin codigoConcepto devuelve
// todo en cero, así que cada mes se pide por cuenta: corriente (1013), financiera (3014) y capital (2003). Los meses publicados
// quedan en Redis (hash cambios:mes) y los 3 últimos se vuelven a pedir por si el BCRA los corrige. Lo que todavía no esté en Redis
// sale del portal datos.gob.ar, con los mismos datos salvo dos cosas: su cuenta financiera ya incluye la cuenta capital (acá se
// suman las dos) y en jul-2024, ene-2025, jul-2025 y oct-2025 cuenta en la financiera intereses que la API pone en la corriente.
// Comparados los 117 meses de ene-2017 a ago-2026: el resto coincide al centavo.
const CAMBIARIO = {
  bienes: ['182.1_CUENTA_CORNES_0_M_39', 1014], servicios: ['182.1_CUENTA_CORIOS_0_M_42', 1017], intereses: ['182.1_CUENTA_CORSES_0_M_59', 1021],
  utilidades: ['182.1_C_CORR_INGTAS_0_M_57', 1024], secundario: ['182.1_CUENTA_CORRIO_0_M_51', 1027], cuentaCorriente: ['182.1_TOTAL_CUENRIA_0_M_32', 1013],
  fae: ['182.1_C_K_FINC_CINC_0_M_56', 3030], deuda: ['182.1_C_K_FINC_CRED_0_M_52', 3021], directa: ['182.1_C_K_FINANCTES_0_M_51', 3015], cartera: ['182.1_C_K_FINC_CTES_0_M_50', 3018],
  organismos: ['182.1_C_K_FINC_CLAT_0_M_55', 3027], fmiIn: ['182.1_C_CAP_FINAFMI_0_M_50', 3025], fmiOut: ['182.1_C_CAP_FINAFMI_0_M_49', 3026], financiera: ['182.1_TOTAL_CUENRIA_0_M_41', 3014, 2003],
};
const DESDE_CAMBIOS = '201701';
async function mesCambios(p) {
  const m = {};
  await Promise.all([1013, 3014, 2003].map(async c => {
    const r = await fetch('https://api.bcra.gob.ar/indicadorescambiarios/v1/balance?periodo=' + p + '&codigoConcepto=' + c, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('BCRA ' + r.status);
    const rec = ns => (ns || []).forEach(n => { m[n.codigo] = n.monto; rec(n.hijos); });
    rec((await r.json()).rubros);
  }));
  if (!(m[1015] > 0)) return null;   // un mes que todavía no se publicó viene en cero (los cobros de exportaciones nunca son cero)
  return Object.fromEntries(Object.values(CAMBIARIO).flatMap(([, ...c]) => c).map(c => [c, Number((m[c] ?? 0).toFixed(4))]));
}
async function portalCambios() {
  const ids = Object.values(CAMBIARIO).map(x => x[0]), grupos = [], col = {};
  for (let i = 0; i < ids.length; i += 10) grupos.push(ids.slice(i, i + 10));
  const rs = await Promise.all(grupos.map(g => fetch('https://apis.datos.gob.ar/series/api/series/?format=json&limit=1000&start_date=2017-01-01&ids=' + g.join(','), { signal: AbortSignal.timeout(15000) })
    .then(r => { if (!r.ok) throw new Error('portal ' + r.status); return r.json(); })));
  rs.forEach((r, n) => grupos[n].forEach((id, k) => { col[id] = Object.fromEntries(r.data.filter(f => Number.isFinite(f[k + 1])).map(f => [f[0].slice(0, 7).replace('-', ''), f[k + 1]])); }));
  return Object.fromEntries(Object.entries(CAMBIARIO).map(([k, [id]]) => [k, col[id] || {}]));
}
async function cambiario(req, res) {
  try {
    const guardado = {}, g = await redis(['HGETALL', 'cambios:mes']).catch(() => null);
    if (Array.isArray(g)) for (let i = 0; i + 1 < g.length; i += 2) { try { guardado[g[i]] = JSON.parse(g[i + 1]); } catch {} }
    // Todos los meses hasta el anterior al actual (el del mes en curso nunca está)
    const ar = new Date(Date.now() - 3 * 3600e3), meses = [];
    for (let y = +DESDE_CAMBIOS.slice(0, 4), m = 1; y * 100 + m < ar.getUTCFullYear() * 100 + ar.getUTCMonth() + 1; m === 12 ? (y++, m = 1) : m++) meses.push(y + String(m).padStart(2, '0'));
    // Del más nuevo al más viejo: los que faltan y los 3 últimos guardados, de a 4 meses y hasta 36 por consulta (el resto, en las próximas)
    const ult = Object.keys(guardado).sort().slice(-3), pedir = meses.filter(p => !guardado[p] || ult.includes(p)).reverse().slice(0, 36);
    let fallo = false;
    for (let i = 0; i < pedir.length && !fallo; i += 4) {
      const lote = pedir.slice(i, i + 4), rs = await Promise.allSettled(lote.map(mesCambios));
      for (const [k, r] of rs.entries()) {
        if (r.status === 'rejected') { fallo = true; continue; }
        if (r.value) { guardado[lote[k]] = r.value; await redis(['HSET', 'cambios:mes', lote[k], JSON.stringify(r.value)]).catch(() => {}); }
      }
    }
    // El portal solo hace falta si quedan huecos antes del último mes que dio la API
    const hasta = Object.keys(guardado).sort().at(-1) || '', huecos = meses.some(p => p <= hasta && !guardado[p]);
    const portal = !hasta || huecos ? await portalCambios().catch(() => null) : null;
    const series = Object.fromEntries(Object.entries(CAMBIARIO).map(([k, [, ...c]]) => [k, meses.map(p => {
      const v = guardado[p] ? c.reduce((s, x) => s + (guardado[p][x] ?? 0), 0) : portal?.[k][p];
      return Number.isFinite(v) ? [p.slice(0, 4) + '-' + p.slice(4), Number(v.toFixed(1))] : null;
    }).filter(Boolean)]));
    if (series.cuentaCorriente.length < 24 || series.financiera.length < 24) throw new Error('pocos datos');
    // Mientras se completa lo guardado, o si la API falló, se vuelve a mirar en una hora
    res.setHeader('Cache-Control', huecos || fallo ? 's-maxage=3600, stale-while-revalidate=604800' : 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({ fuente: portal ? 'BCRA, API Indicadores Cambiarios y datos.gob.ar' : 'BCRA, API Indicadores Cambiarios', series });
  } catch (e) {
    console.error('Balance cambiario: ' + (e && e.message));
    return res.status(502).json({ error: 'No se pudo leer el balance cambiario' });
  }
}

// ?trabajo=1: puestos de trabajo registrados, no registrados y no asalariados por actividad (cuentas nacionales del INDEC),
// asalariados sin descuento jubilatorio y coeficiente de Gini (EPH), sueldo promedio y mediano del sector privado (SIPA)
// y personal del Estado nacional (INDEC, dotación de la APN, empresas y sociedades).
const ACTIVIDADES = { a: 'Agro', b: 'Pesca', c: 'Minería y petróleo', d: 'Industria', e: 'Electricidad, gas y agua', f: 'Construcción', g: 'Comercio', h: 'Hoteles y restaurantes',
  i: 'Transporte y comunicaciones', j: 'Bancos y seguros', k: 'Inmobiliarias y servicios a empresas', l: 'Administración pública', m: 'Enseñanza', n: 'Salud y servicios sociales', o: 'Otros servicios', p: 'Casas particulares' };
const ESTADO = { total: 'Total', apn: 'Administración pública nacional', central: 'Administración centralizada', descentral: 'Administración descentralizada', desconcentrada: 'Administración desconcentrada', otros: 'Otros entes', empresas: 'Empresas y sociedades' };
const MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
async function trabajo(req, res) {
  const serie = ids => fetch('https://apis.datos.gob.ar/series/api/series/?format=json&limit=1000&start_date=2016-01-01&ids=' + ids, { signal: AbortSignal.timeout(15000) })
    .then(r => { if (!r.ok) throw new Error(); return r.json(); });
  const [rCgi, rEph, rSue, rEst, rGini] = await Promise.allSettled([
    csvGob('324/distribution/324.1/download/insumo-de-mano-de-obra-por-sector-de-actividad-economica-datos-trimestrales.csv'),
    serie('52.2_ASDJ_0_0_37,65.1_CGI_0_0_21'),
    serie('153.1_RNERACIDIO_2009_M_21,153.1_RNERACIANA_2009_M_20'),
    fetch(INDEC + '/ftp/cuadros/economia/serie_dotacion_apn.xlsx', { signal: AbortSignal.timeout(15000), headers: UA }).then(r => { if (!r.ok) throw new Error(); return r.arrayBuffer(); }),
    planillaIndec('/ftp/cuadros/sociedad/serie_coeficiente_gini.xlsx'),
  ]);
  const out = { fuente: 'INDEC (cuentas nacionales, EPH y dotación de la APN) y Secretaría de Trabajo (SIPA), vía datos.gob.ar' };
  const r1 = v => (v == null ? null : Math.round(v * 10) / 10);

  // Puestos de trabajo por actividad (miles, trimestral): total, asalariados registrados, no registrados y no asalariados
  if (rCgi.status === 'fulfilled') {
    const d = rCgi.value, cols = (re, letra) => d.cab.findIndex(c => c.startsWith(letra + '_') && re.test(c));
    const tomar = i => (i > 0 ? d.filas.map(f => r1(f[i])) : null);
    const grupo = letra => ({ total: tomar(cols(/_puestos?_trabajo$/, letra)), noreg: tomar(cols(/no_reg$/, letra)), reg: tomar(cols(/asal(ariado)?_reg(istrado)?$/, letra)), noasal: tomar(cols(/no_asal$/, letra)) });
    const tot = { total: tomar(d.cab.indexOf('total_general_puestos_trabajo')), reg: tomar(d.cab.indexOf('total_general_puestos_trabajo_asalariado_registrado')),
      noreg: tomar(d.cab.indexOf('total_general_asalariados_no_reg')), noasal: tomar(d.cab.indexOf('total_general_puestos_trab_no_asal')), publico: tomar(d.cab.indexOf('total_sector_publico_puestos_trabajo')) };
    const act = Object.entries(ACTIVIDADES).map(([k, n]) => Object.assign({ k, n }, grupo(k)));
    if (Object.values(tot).every(Boolean) && act.every(a => a.total && a.reg) && d.filas.length > 12 && tot.total.at(-1) > 10000) out.puestos = { p: d.filas.map(f => f[0]), ...tot, actividades: act };
  }
  // EPH: asalariados sin descuento jubilatorio (%) y Gini del ingreso per cápita familiar (trimestral)
  if (rEph.status === 'fulfilled') {
    const d = rEph.value.data || [], col = k => d.filter(f => Number.isFinite(f[k])).map(f => [f[0].slice(0, 7), Math.round(f[k] * (k === 1 ? 1000 : 10000)) / (k === 1 ? 10 : 10000)]);
    const inf = col(1), gini = col(2);
    if (inf.length > 8 && inf.at(-1)[1] < 80) out.informalidad = inf;
    if (gini.length > 8 && gini.at(-1)[1] < 1) out.gini = gini;
  }
  // Gini del archivo del INDEC, que trae el trimestre nuevo semanas antes que el portal: filas con el año (solo en el
  // primer trimestre) y "2° trim", desde la EPH continua
  if (rGini.status === 'fulfilled') {
    let anio = null; const M = Object.fromEntries(out.gini || []);
    for (const f of (rGini.value[0] && rGini.value[0].filas) || []) {
      if (!f) continue;
      if (typeof f[0] === 'number' && f[0] > 2000) anio = f[0];
      const q = String(f[1] ?? '').match(/^(\d)\s*°\s*trim/i);
      if (anio >= 2003 && q && Number.isFinite(f[2]) && f[2] > 0 && f[2] < 1) M[anio + '-' + ['01', '04', '07', '10'][q[1] - 1]] = f[2];
    }
    const g = Object.entries(M).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (g.length > 8) out.gini = g;
  }
  // Sueldo bruto promedio y mediano de los asalariados privados registrados (mensual, en pesos; junio y diciembre incluyen aguinaldo)
  if (rSue.status === 'fulfilled') {
    const s = (rSue.value.data || []).filter(f => f[1] > 0 && f[2] > 0).map(f => [f[0].slice(0, 7), Math.round(f[1]), Math.round(f[2])]);
    if (s.length > 24) out.sueldos = s;
  }
  // Personal del Estado nacional (personas, mensual desde julio de 2022). Las fechas vienen como número de Excel o como "nov-22 (i)" (con datos imputados)
  if (rEst.status === 'fulfilled') {
    try {
      const h = leerXlsx(Buffer.from(rEst.value))[0].filas, cab = h.find(f => f && typeof f[1] === 'number' && f[1] > 40000 && f[1] < 80000);
      const fecha = v => { if (typeof v === 'number') return fechaExcel(v).slice(0, 7); const m = String(v || '').match(/^([a-z]{3})[a-z]*-(\d{2})/i); const i = m ? MES_CORTO.indexOf(m[1].toLowerCase()) : -1; return i < 0 ? null : '20' + m[2] + '-' + String(i + 1).padStart(2, '0'); };
      const cols = cab.map((v, i) => [i, fecha(v)]).filter(x => x[0] > 0 && x[1]);
      const filas = Object.fromEntries(Object.entries(ESTADO).map(([k, t]) => { const f = h.find(x => x && String(x[0] || '').trim() === t); return [k, f ? cols.map(([i]) => (typeof f[i] === 'number' ? f[i] : null)) : null]; }));
      if (Object.values(filas).every(Boolean) && cols.length > 24 && filas.total.at(-1) > 100000) out.estado = { fechas: cols.map(x => x[1]), ...filas };
    } catch { /* planilla con otro formato: se omite */ }
  }
  if (!out.puestos && !out.informalidad && !out.estado) return res.status(502).json({ error: 'No se pudieron leer los datos del trabajo' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?icc=1: Índice de Confianza del Consumidor de la Universidad Torcuato Di Tella (nacional, por tema y por región).
// Se lee la planilla de la UTDT, que tiene el mes recién publicado (el nombre del archivo cambia: se busca en su página);
// si no contesta o cambia el formato, el portal de datos abiertos, que lo carga un mes después.
const ICC_COLS = { icc: 'icc_nacional', capital: 'desagregacion_regiones_capital', interior: 'desagregacion_regiones_interior', gba: 'desagregacion_regiones_gba',
  personal: 'desagregacion_subindices_situacion_personal', macro: 'desagregacion_subindices_situacion_macro', durables: 'desagregacion_subindices_bienes_durables_inmuebles' };
async function iccUtdt() {
  const pag = await fetch('https://www.utdt.edu/listado_contenidos.php?id_item_menu=16458', { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const ruta = (pag.match(/\/download\.php\?fname=_\d+\.xls\b/) || [])[0];
  if (!ruta) throw new Error('sin archivo');
  const x = await fetch('https://www.utdt.edu' + ruta, { signal: AbortSignal.timeout(15000), headers: UA });
  if (!x.ok) throw new Error('archivo');
  const H = leerXls(Buffer.from(await x.arrayBuffer())), hoja = re => (H.find(h => re.test(h.nombre)) || {}).filas || [];
  const reg = hoja(/regiones/i), sub = hoja(/sub.ndices/i), txt = v => String(v ?? '').trim();
  // Columnas esperadas: fecha, Capital, var., Interior, var., GBA, var., Nacional | fecha, Personal, var., Macro, var., Durables, var., Nacional
  if (!reg.some(f => f && txt(f[1]) === 'Capital' && txt(f[3]) === 'Interior' && txt(f[5]) === 'GBA') || !sub.some(f => f && /Personal/i.test(txt(f[1])) && /Macro/i.test(txt(f[3])) && /Durables/i.test(txt(f[5])))) throw new Error('formato');
  // Algunas filas traen la fecha como texto ("abr.-22") o vacía: como son meses seguidos, la fecha sale del orden
  // y se corrige con cada fecha de Excel que aparece
  const r2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null), sig = p => { const [y, m] = p.split('-').map(Number); return m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0'); };
  const meses = filas => { const out = []; let p = null;
    for (const f of filas) {
      if (!f || !Number.isFinite(f[7])) continue;
      p = typeof f[0] === 'number' && f[0] > 30000 ? fechaExcel(f[0]).slice(0, 7) : p && sig(p);
      if (p) out.push([p, f]);
    }
    return out; };
  const M = {};
  for (const [p, f] of meses(reg)) M[p] = { p, icc: r2(f[7]), capital: r2(f[1]), interior: r2(f[3]), gba: r2(f[5]) };
  for (const [p, f] of meses(sub)) if (M[p]) Object.assign(M[p], { personal: r2(f[1]), macro: r2(f[3]), durables: r2(f[5]) });
  return Object.values(M).sort((a, b) => (a.p < b.p ? -1 : 1));
}
async function icc(req, res) {
  let serie = [], fuente = 'Universidad Torcuato Di Tella, Centro de Investigación en Finanzas';
  try { serie = await iccUtdt(); } catch { /* se prueba con el portal */ }
  if (serie.length < 60) {
    try {
      const d = await csvGob('380/distribution/380.3/download/indice-confianza-consumidor-valores-mensuales.csv'), idx = Object.fromEntries(Object.entries(ICC_COLS).map(([k, c]) => [k, d.cab.indexOf(c)]));
      if (Object.values(idx).every(i => i > 0)) {
        serie = d.filas.filter(f => Number.isFinite(f[idx.icc])).map(f => Object.assign({ p: f[0] }, Object.fromEntries(Object.entries(idx).map(([k, i]) => [k, Number.isFinite(f[i]) ? Math.round(f[i] * 100) / 100 : null]))));
        fuente += ', vía datos.gob.ar';
      }
    } catch { /* sin datos */ }
  }
  serie = serie.filter(x => x.p >= '2010-01');
  if (serie.length < 60 || !(serie.at(-1).icc > 0 && serie.at(-1).icc < 100)) return res.status(502).json({ error: 'No se pudo leer la confianza del consumidor' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json({ fuente, serie });
}

// ?otrosprecios=1: precios mayoristas (IPIM) y costo de la construcción (ICC) de los CSV del INDEC, que se actualizan el día del informe
const IPIM = { general: /^ng_/, primarios: /^1_primarios/, manufacturados: /^2_industria/, importados: /^i_productos_importados/ };
const ICC_CONS = { general: 'nivel_general', materiales: 'materiales', manoDeObra: 'mano_de_obra', gastos: 'gastos_generales' };
async function otrosPrecios(req, res) {
  const csv = f => fetch(INDEC + '/ftp/cuadros/economia/' + f, { signal: AbortSignal.timeout(15000), headers: UA }).then(r => { if (!r.ok) throw new Error(); return r.arrayBuffer(); })
    .then(b => new TextDecoder('latin1').decode(b).split(/\r?\n/).slice(1).map(l => l.split(';')).filter(c => c.length >= 3));
  const [rIpim, rIcc] = await Promise.allSettled([csv('indice_ipim.csv'), csv('indice_icc_general_capitulos.csv')]);
  const n = v => { const x = parseFloat(String(v).replace(',', '.')); return Number.isFinite(x) ? Number(x.toPrecision(7)) : null; };
  const out = { fuente: 'INDEC, Sistema de índices de precios mayoristas e Índice del costo de la construcción' };
  if (rIpim.status === 'fulfilled') {
    // Filas "2026-09-01;ng_nivel_general;17104,02"
    const m = Object.fromEntries(Object.entries(IPIM).map(([k, re]) => [k, rIpim.value.filter(c => re.test(c[1]) && /^\d{4}-\d{2}-01$/.test(c[0]) && n(c[2])).map(c => [c[0].slice(0, 7), n(c[2])])]));
    if (m.general.length > 24 && Object.values(m).every(s => s.length > 24)) out.mayoristas = m;
  }
  if (rIcc.status === 'fulfilled') {
    // Filas "1/9/2026;nivel_general;1779,72" (día/mes/año)
    const per = f => { const x = String(f).match(/^\d{1,2}\/(\d{1,2})\/(\d{4})$/); return x ? x[2] + '-' + x[1].padStart(2, '0') : null; };
    const m = Object.fromEntries(Object.entries(ICC_CONS).map(([k, c]) => [k, rIcc.value.filter(r => r[1] === c && per(r[0]) && n(r[2])).map(r => [per(r[0]), n(r[2])]).sort((a, b) => (a[0] < b[0] ? -1 : 1))]));
    if (m.general.length > 12 && Object.values(m).every(s => s.length > 12)) out.construccion = m;
  }
  if (!out.mayoristas && !out.construccion) return res.status(502).json({ error: 'No se pudieron leer los precios mayoristas ni la construcción' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?externo=1: turismo internacional (llegadas y salidas de turistas, mensual) y balanza de pagos (trimestral) del INDEC.
// El archivo de la balanza de pagos cambia de nombre cada trimestre (cin_II_2026.xls): se busca en la página del tema.
const BOP_FILAS = { cuentaCorriente: /^1\.\s*Cuenta corriente/, bienes: /^1\.A\.a\s*Bienes/, servicios: /^1\.A\.b\s*Servicios/, primario: /^1\.B\.?\s*Ingreso primario/,
  secundario: /^1\.C\.?\s*Ingreso secundario/, financiera: /^3\.\s*Cuenta financiera/, directa: /^3\.1\s*Inversión directa/, reservas: /^3\.5\s*Activos de reserva/, errores: /^Errores y omisiones/ };
async function externo(req, res) {
  const [rTur, rBop] = await Promise.allSettled([
    planillaIndec('/ftp/cuadros/economia/serie_turismo_receptivo_emisivo.xlsx'),
    planillaIndec(null, { pagina: '/Nivel4/Tema/3/35/45', re: /\/ftp\/cuadros\/economia\/cin_[IV]+_\d{4}\.xls/ }),
  ]);
  const out = { fuente: 'INDEC, Estadísticas de turismo internacional y Balanza de pagos' };
  if (rTur.status === 'fulfilled') {
    const f = (rTur.value[0] && rTur.value[0].filas) || [];
    if (f.some(r => r && /receptivo/i.test(String(r[1] || '')) && /emisivo/i.test(String(r[2] || '')))) {
      const s = f.filter(r => r && typeof r[0] === 'number' && r[0] > 40000 && Number.isFinite(r[1]) && Number.isFinite(r[2])).map(r => [fechaExcel(r[0]).slice(0, 7), Math.round(r[1]), Math.round(r[2])]);
      if (s.length > 24) out.turismo = s;
    }
  }
  if (rBop.status === 'fulfilled') {
    const f = ((rBop.value.find(h => /^cuadro 1$/i.test(h.nombre.trim())) || {}).filas) || [];
    const cab = f.find(r => r && r.filter(v => /^\d{4}T[1-4]/.test(String(v || ''))).length > 8) || [];
    const cols = cab.map((v, i) => [i, (String(v || '').match(/^(\d{4})T([1-4])/) || [])]).filter(c => c[1].length).map(([i, m]) => [i, m[1] + '-Q' + m[2]]);
    const txt = v => String(v ?? '').replace(/\s+/g, ' ').trim();
    const filas = Object.fromEntries(Object.entries(BOP_FILAS).map(([k, re]) => { const r = f.find(x => x && re.test(txt(x[0]))); return [k, r ? cols.map(([i]) => (Number.isFinite(r[i]) ? Math.round(r[i]) : null)) : null]; }));
    // Control: la cuenta corriente tiene que ser la suma de sus cuatro partes
    const cc = filas.cuentaCorriente, suma = i => filas.bienes[i] + filas.servicios[i] + filas.primario[i] + filas.secundario[i];
    if (Object.values(filas).every(Boolean) && cols.length > 20 && cc.every((v, i) => v == null || Math.abs(v - suma(i)) < 5)) out.balanza = { trimestres: cols.map(c => c[1]), ...filas };
    // Deuda externa bruta por sector (cuadro 24): lo que no es Gobierno ni Banco Central es del sector privado
    const d = ((rBop.value.find(h => /^cuadro 24$/i.test(h.nombre.trim())) || {}).filas) || [], cabD = d.find(r => r && r.filter(v => /^\d{4}T[1-4]/.test(String(v || ''))).length > 8) || [];
    const colsD = cabD.map((v, i) => [i, (String(v || '').match(/^(\d{4})T([1-4])/) || [])]).filter(c => c[1].length).map(([i, m]) => [i, m[1] + '-Q' + m[2]]);
    const filaD = t => { const r = d.find(x => x && txt(x[0]) === t); return r ? colsD.map(([i]) => (Number.isFinite(r[i]) ? Math.round(r[i]) : null)) : null; };
    const total = filaD('Total deuda externa bruta'), gob = filaD('Gobierno general'), bc = filaD('Banco central');
    if (total && gob && bc && colsD.length > 20 && total.at(-1) > 1e5) out.deudaExterna = { trimestres: colsD.map(c => c[1]), total, gobierno: gob, bcra: bc };
  }
  if (!out.turismo && !out.balanza) return res.status(502).json({ error: 'No se pudieron leer el turismo ni la balanza de pagos' });
  res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json(out);
}

// ?ica=1: valor, precio y cantidad de las exportaciones e importaciones (INDEC, mensual, base 2004 = 100).
// Cada fila: [mes, valor, precio y cantidad de exportaciones, valor, precio y cantidad de importaciones]
async function ica(req, res) {
  try {
    const f = (await planillaIndec('/ftp/cuadros/economia/serie_mensual_indices_comex.xls'))[0]?.filas || [], txt = v => String(v ?? '').trim();
    const cab = f.find(r => r && r.filter(v => /^(Valor|Precio|Cantidad)$/.test(txt(v))).length >= 6) || [];
    const cols = cab.map((v, i) => [txt(v), i]).filter(x => /^(Valor|Precio|Cantidad)$/.test(x[0]));
    if (cols.map(x => x[0]).join() !== 'Valor,Precio,Cantidad,Valor,Precio,Cantidad') throw new Error('formato');
    const serie = []; let anio = null;
    for (const r of f) {
      if (!r) continue;
      const a = parseInt(txt(r[0]), 10); if (a > 2000) anio = a;
      const m = MESES_ES.indexOf(txt(r[1]).toLowerCase().replace(/[^a-záéíóú]/g, '')), v = cols.map(([, c]) => r[c]);
      if (anio && m >= 0 && v.every(x => x > 0)) serie.push([anio + '-' + String(m + 1).padStart(2, '0'), ...v.map(x => Math.round(x * 100) / 100)]);
    }
    if (serie.length < 120) throw new Error('formato');
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({ fuente: 'INDEC, Índices de precios y cantidades del comercio exterior', serie });
  } catch {
    return res.status(502).json({ error: 'No se pudieron leer los índices del comercio exterior' });
  }
}

// ?pbi=1: el PBI y lo que lo forma, en millones de pesos de 2004 (cuadro 1 del archivo de oferta y demanda)
const PBI_FILAS = { pbi: /^Producto Interno Bruto/, consumoPrivado: /^Consumo privado/, consumoPublico: /^Consumo público/, inversion: /^Formación bruta de capital fijo/, exportaciones: /^Exportaciones FOB/, importaciones: /^Importaciones FOB/ };
async function pbi(req, res) {
  try {
    const s = ((await ofertaDemanda()).find(h => /^cuadro 1$/i.test(h.nombre.trim())) || {}).filas || [];
    const t = s.findIndex(r => r && r.some(v => /^1º trimestre/.test(String(v ?? '')))), anios = s[t - 1] || [], trims = s[t] || [];
    const cols = []; let anio = null;
    trims.forEach((v, c) => { const a = parseInt(String(anios[c] ?? ''), 10); if (a > 2000) anio = a; const q = String(v ?? '').match(/^(\d)º trimestre/); if (anio && q) cols.push([c, anio + '-Q' + q[1]]); });
    const filas = Object.fromEntries(Object.entries(PBI_FILAS).map(([k, re]) => { const r = s.find(x => x && re.test(String(x[1] ?? '').trim())); return [k, r ? cols.map(([c]) => (Number.isFinite(r[c]) ? Math.round(r[c]) : null)) : null]; }));
    // Trimestres con todas las partes; "resto" es la variación de existencias y la discrepancia estadística
    const ok = cols.map((_, i) => Object.values(filas).every(f => f && f[i] > 0));
    const n = ok.lastIndexOf(true) + 1, resto = cols.slice(0, n).map((_, i) => filas.pbi[i] - filas.consumoPrivado[i] - filas.consumoPublico[i] - filas.inversion[i] - filas.exportaciones[i] + filas.importaciones[i]);
    if (n < 60 || resto.some((v, i) => Math.abs(v) / filas.pbi[i] > 0.15)) throw new Error('formato');
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({ fuente: 'INDEC, Oferta y demanda globales', trimestres: cols.slice(0, n).map(c => c[1]), ...Object.fromEntries(Object.entries(filas).map(([k, f]) => [k, f.slice(0, n)])), resto });
  } catch {
    return res.status(502).json({ error: 'No se pudo leer el PBI del INDEC' });
  }
}

// ?crianza=1: canasta de crianza del INDEC por tramo de edad. Cada mes: [bienes y servicios, cuidado, total] de cada tramo.
const CRIANZA_TRAMOS = ['Menor de 1 año', '1 a 3 años', '4 a 5 años', '6 a 12 años'];
async function crianza(req, res) {
  try {
    const f = (await planillaIndec('/ftp/cuadros/sociedad/serie_canasta_crianza.xlsx'))[0]?.filas || [], txt = v => String(v ?? '').trim();
    const cab = f.find(r => r && r.some(v => txt(v) === CRIANZA_TRAMOS[0])) || [], cols = CRIANZA_TRAMOS.map(t => cab.findIndex(v => txt(v) === t));
    const sub = f.find(r => r && cols.every(c => txt(r[c + 1]) === 'Cuidado' && txt(r[c + 2]) === 'Total'));
    if (!sub || cols.some(c => c < 0)) throw new Error('formato');
    const serie = []; let anio = null;
    for (const r of f) {
      if (!r) continue;
      if (Number.isInteger(r[0]) && r[0] > 2000) anio = r[0];
      const m = MESES_ES.indexOf(txt(r[1]).toLowerCase());
      if (!anio || m < 0 || !cols.every(c => r[c] > 0 && r[c + 1] > 0 && Math.abs(r[c] + r[c + 1] - r[c + 2]) < 2)) continue;
      serie.push({ p: anio + '-' + String(m + 1).padStart(2, '0'), t: cols.map(c => [Math.round(r[c]), Math.round(r[c + 1]), Math.round(r[c + 2])]) });
    }
    if (serie.length < 24) throw new Error('formato');
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=604800');
    return res.status(200).json({ fuente: 'INDEC, Valorización mensual de la canasta de crianza', tramos: CRIANZA_TRAMOS, serie });
  } catch {
    return res.status(502).json({ error: 'No se pudo leer la canasta de crianza del INDEC' });
  }
}

// ?provincias=1: lo que se publica provincia por provincia. Cada fuente se lee por separado; si una falla, sigue la
// última copia guardada en Redis y las demás no se ven afectadas. El empleo y la pobreza ya salen de ?empleo=1 y ?pobreza=1.
const PROV_COD = { 'CAPITAL FEDERAL': '02', 'CIUDAD AUTONOMA DE BUENOS AIRES': '02', CIUDAD: '02', 'BUENOS AIRES': '06', CATAMARCA: '10', CORDOBA: '14', CORRIENTES: '18', CHACO: '22', CHUBUT: '26', 'ENTRE RIOS': '30',
  FORMOSA: '34', JUJUY: '38', 'LA PAMPA': '42', 'LA RIOJA': '46', MENDOZA: '50', MISIONES: '54', NEUQUEN: '58', 'RIO NEGRO': '62', SALTA: '66', 'SAN JUAN': '70', 'SAN LUIS': '74', 'SANTA CRUZ': '78', 'SANTA FE': '82',
  'SANTIAGO DEL ESTERO': '86', TUCUMAN: '90', 'TIERRA DEL FUEGO': '94' };
const codProv = s => PROV_COD[String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/,.*$/, '').replace(/\s+/g, ' ').trim()];
// Patentamientos del Registro del Automotor: últimos 12 meses contra los 12 anteriores. La dirección del CSV incluye el mes: sale de su catálogo.
// Archivo de inscripciones iniciales (patentamientos) del Registro de la Propiedad Automotor, en datos.jus.gob.ar
async function csvPatentes(dataset) {
  const j = await fetch('https://datos.jus.gob.ar/api/3/action/package_show?id=' + dataset, { signal: AbortSignal.timeout(10000), headers: UA }).then(r => r.json());
  const url = (j.result?.resources || []).map(r => r.url).find(u => /inscripciones-iniciales/.test(u || ''));
  if (!url || !url.startsWith('https://datos.jus.gob.ar/')) throw new Error('sin archivo');
  return fetch(url, { signal: AbortSignal.timeout(15000), headers: UA }).then(r => { if (!r.ok) throw new Error('archivo'); return r.text(); });
}
async function patentes(dataset, tipo) {
  const t = await csvPatentes(dataset);
  const F =t.split(/\r?\n/).slice(1).map(l => l.replace(/"/g, '').split(',')).filter(c => c.length >= 7 && c[0] === tipo).map(c => ({ p: c[1] + '-' + c[2].padStart(2, '0'), n: +c[5], cod: c[6] }));
  const meses = [...new Set(F.map(x => x.p))].sort(), u = meses.at(-1), a12 = meses.slice(-12), p12 = meses.slice(-24, -12);
  if (meses.length < 36 || new Set(F.filter(x => x.p === u).map(x => x.cod)).size < 24) throw new Error('formato');
  const out = {};
  for (const x of F) { if (!/^\d{2}$/.test(x.cod)) continue; const o = out[x.cod] = out[x.cod] || [0, 0]; if (a12.includes(x.p)) o[0] += x.n; else if (p12.includes(x.p)) o[1] += x.n; }
  return { mes: u, valores: out };
}
// Ejecución presupuestaria de cada provincia (Dirección Nacional de Asuntos Provinciales): acumulado anual, en millones de pesos
async function cuentasProvincias() {
  const pag = await fetch(ARG + '/economia/sechacienda/coordinacion-fiscal-provincial/ejecucion-presupuestaria-provincial/ejecuciones', { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const url = (pag.match(/https:\/\/www\.argentina\.gob\.ar\/sites\/default\/files\/serie_aif-apnf-\d{4}[\w-]*\.xlsx/) || [])[0];
  if (!url) throw new Error('sin archivo');
  const x = await fetch(url, { signal: AbortSignal.timeout(20000), headers: UA });
  if (!x.ok) throw new Error('archivo');
  const FILAS = { ingresos: /^VI\. INGRESOS TOTALES/, gastos: /^VII\. GASTOS TOTALES/, resultado: /^VIII\. RESULTADO FINANCIERO/, nacion: /^- De Or[ií]gen Nacional/, regalias: /^- Regal[ií]as/, personal: /^- Personal/ };
  let anio = null; const valores = {};
  for (const h of leerXlsx(Buffer.from(await x.arrayBuffer()))) {
    const cod = codProv(h.nombre), cab = h.filas.find(f => f && String(f[0] ?? '').trim() === 'CONCEPTO');
    if (!cod || !cab) continue;
    const c = cab.length - 1; anio = parseInt(cab[c], 10);
    const o = Object.fromEntries(Object.entries(FILAS).map(([k, re]) => { const f = h.filas.find(r => r && re.test(String(r[0] ?? '').trim())); return [k, f && Number.isFinite(f[c]) ? Math.round(f[c]) : null]; }));
    if (o.ingresos > 0 && o.gastos > 0 && Math.abs(o.ingresos - o.gastos - o.resultado) < 5) valores[cod] = o;
  }
  if (Object.keys(valores).length < 20 || !(anio > 2000)) throw new Error('formato');
  return { anio, valores };
}
// Origen provincial de las exportaciones (INDEC): último semestre publicado contra el mismo del año anterior, en millones de dólares
async function exportacionesProvincias() {
  const H = await planillaIndec(null, { pagina: '/Nivel4/Tema/3/2/79', re: /\/ftp\/cuadros\/economia\/opex_anexo_cuadros_\d{2}_\d{2}_\d{2}\.xls/ });
  const h = H.find(x => /^cuadro ?2$/i.test(x.nombre.trim())), f = h ? h.filas : [], tit = String((f[0] || [])[0] ?? '');
  const cab = f.find(r => r && r.filter(v => /^20\d\d/.test(String(v ?? ''))).length >= 3) || [], cols = cab.map((v, i) => (/^20\d\d/.test(String(v ?? '')) && !/\//.test(String(v)) ? i : -1)).filter(i => i >= 0);
  const [cp, ca] = cols.slice(-2), valores = {};
  for (const r of f) { const cod = r && codProv(r[1]); if (cod && Number.isFinite(r[ca]) && Number.isFinite(r[cp])) valores[cod] = [Math.round(r[ca]), Math.round(r[cp])]; }
  if (Object.keys(valores).length < 24) throw new Error('formato');
  return { periodo: ((tit.match(/(Primer|Segundo) semestre/) || tit.match(/A[nñ]o/) || [''])[0]).toLowerCase(), anio: parseInt(String(cab[ca]), 10), valores };
}
async function redis(cmd) {
  const limpia = v => (v || '').trim().replace(/^["']|["']$/g, '');
  const url = limpia(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL), token = limpia(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN);
  if (!url || !token) return null;
  try {
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(2500) });
    return r.ok ? (await r.json()).result : null;
  } catch { return null; }
}
async function provincias(req, res) {
  let g = null;
  try { g = JSON.parse(await redis(['GET', 'provincias:ultimo']) || 'null'); } catch {}
  const fuentes = { autos: () => patentes('estadistica-de-tramites-de-automotores', 'Automotores'), motos: () => patentes('estadistica-de-tramites-de-motovehiculos', 'Motovehículos'),
    cuentas: cuentasProvincias, exportaciones: exportacionesProvincias };
  const claves = Object.keys(fuentes), rs = await Promise.allSettled(claves.map(k => fuentes[k]()));
  const out = {}, mal = [];
  rs.forEach((r, i) => { if (r.status === 'fulfilled') out[claves[i]] = r.value; else { mal.push(claves[i] + ': ' + r.reason?.message); if (g && g[claves[i]]) out[claves[i]] = g[claves[i]]; } });
  if (mal.length) console.error('Provincias: ' + mal.join(' | '));
  if (!Object.keys(out).length) return res.status(502).json({ error: 'No se pudieron leer los datos de las provincias' });
  if (mal.length < claves.length) await redis(['SET', 'provincias:ultimo', JSON.stringify(out)]);
  // Si falta una fuente y no hay copia, se vuelve a intentar pronto
  res.setHeader('Cache-Control', claves.every(k => out[k]) ? 's-maxage=21600, stale-while-revalidate=604800' : 's-maxage=300');
  return res.status(200).json(out);
}

// ?otrasfuentes=1: datos de otros organismos, leídos de sus propios archivos (no pasan por el portal de datos abiertos):
// patentamientos de autos y de motos (Registro de la Propiedad Automotor), demanda de electricidad (CAMMESA), escrituras
// de compraventa en la Ciudad (Colegio de Escribanos), de la Universidad Torcuato Di Tella el Índice Líder y el
// Índice de Confianza en el Gobierno, producción de leche (Lechería) y, del INDEC, la
// Encuesta de Tendencia de Negocios y la industria farmacéutica. Si una fuente falla, esa serie sale de la última copia buena.
const ordenar = o => Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : 1));
const esFechaExcel = v => typeof v === 'number' && v > 30000 && v < 80000;
async function patentesPais(dataset, tipo) {
  const tot = {};
  for (const l of (await csvPatentes(dataset)).split(/\r?\n/).slice(1)) {
    const c = l.replace(/"/g, '').split(',');
    if (c.length < 7 || c[0] !== tipo || !/^\d{4}$/.test(c[1]) || !/^\d{1,2}$/.test(c[2]) || !Number.isFinite(Number(c[5]))) continue;
    const p = c[1] + '-' + c[2].padStart(2, '0'); tot[p] = (tot[p] || 0) + Number(c[5]);
  }
  const out = ordenar(tot);
  if (out.length < 120 || out.at(-1)[1] < 1000) throw new Error('formato');
  return out;
}
// Demanda de los distribuidores y de los grandes usuarios (sin exportación, bombeo ni consumos propios), en GWh
async function demandaCammesa() {
  const x = await fetch('https://microfe.cammesa.com/static-content/CammesaWeb/download-manager-files/Sintesis%20Mensual/Estadisticas/Balance%20Mensual.xlsx', { signal: AbortSignal.timeout(15000), headers: UA });
  if (!x.ok) throw new Error('archivo');
  const f = ((leerXlsx(Buffer.from(await x.arrayBuffer())).find(h => /balance/i.test(h.nombre)) || {}).filas || []).filter(Boolean), txt = v => String(v ?? '').trim();
  const cab = f.find(r => txt(r[0]) === 'BALANCE' && txt(r[1]) === 'TIPO'), dis = f.find(r => txt(r[1]) === 'Distribuidor'), gu = f.find(r => txt(r[1]) === 'Gran Usuario');
  if (!cab || !dis || !gu || !f.some(r => /GWh/i.test(txt(r[0])))) throw new Error('formato');
  const out = [];
  cab.forEach((v, i) => { if (i > 1 && esFechaExcel(v) && Number.isFinite(dis[i]) && Number.isFinite(gu[i])) out.push([fechaExcel(v).slice(0, 7), Math.round(dis[i] + gu[i])]); });
  if (out.length < 24) throw new Error('formato');
  return out;
}
// Escrituras: cada mes el Colegio publica una nota con una planilla de los últimos 13 meses ("Octubre-2026-12-meses.xls");
// se toma el nombre de la nota más nueva y se suman las del mismo mes de uno y dos años antes
const ESCRIBANOS = 'https://www.colegio-escribanos.org.ar';
async function escriturasCaba() {
  const pag = await fetch(ESCRIBANOS + '/category/estadisticas-de-escrituras/', { signal: AbortSignal.timeout(15000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const nota = (pag.match(/https:\/\/www\.colegio-escribanos\.org\.ar\/\d{4}\/\d{2}\/\d{2}\/cantidad-de-escrituras-de-compraventa[\w-]*\//) || [])[0];
  if (!nota) throw new Error('sin nota');
  const html = await fetch(nota, { signal: AbortSignal.timeout(15000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const m = html.match(/https:\/\/www\.colegio-escribanos\.org\.ar\/noticias\/([A-Za-zé]+)-(\d{4})-12-meses\.xls/);
  if (!m) throw new Error('sin archivo');
  const rs = await Promise.allSettled([0, 1, 2].map(n => fetch(ESCRIBANOS + '/noticias/' + m[1] + '-' + (Number(m[2]) - n) + '-12-meses.xls', { signal: AbortSignal.timeout(15000), headers: UA })
    .then(r => { if (!r.ok) throw new Error('archivo'); return r.arrayBuffer(); })));
  const out = {};
  rs.forEach((r, n) => {
    if (r.status !== 'fulfilled') return;
    const F = leerXls(Buffer.from(r.value)).flatMap(h => h.filas).filter(Boolean);
    if (!F.some(f => /Cantidad de Actos/i.test(String(f[1] ?? '')))) { if (!n) throw new Error('formato'); return; }
    // La planilla más nueva manda (puede corregir meses anteriores)
    for (const f of F) if (esFechaExcel(f[0]) && Number.isFinite(f[1]) && f[1] > 0) { const p = fechaExcel(f[0]).slice(0, 7); if (out[p] == null) out[p] = f[1]; }
  });
  const s = ordenar(out);
  if (rs[0].status !== 'fulfilled' || s.length < 13) throw new Error('formato');
  return s;
}
// Planilla de la UTDT: la página del menú lleva a la publicación más nueva, que enlaza el archivo (el nombre cambia cada mes)
async function planillaUtdt(menu) {
  const pag = await fetch('https://www.utdt.edu/listado_contenidos.php?id_item_menu=' + menu, { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const ruta = (pag.match(/(?:https:\/\/www\.utdt\.edu)?\/?download\.php\?fname=_\d+\.xls\b/) || [])[0];
  if (!ruta) throw new Error('sin archivo');
  const url = new URL(ruta, 'https://www.utdt.edu/');
  if (url.hostname !== 'www.utdt.edu') throw new Error('archivo');
  const x = await fetch(url, { signal: AbortSignal.timeout(15000), headers: UA });
  if (!x.ok) throw new Error('archivo');
  return leerXls(Buffer.from(await x.arrayBuffer()));
}
// Índice Líder (base 1993 = 100, desestacionalizado) y su índice de difusión (qué parte de sus 10 componentes sube), en %
async function liderUtdt() {
  const f = ((await planillaUtdt(16461))[0] || {}).filas || [];
  if (!f.some(r => r && /L[ií]der/.test(String(r[1] ?? '')))) throw new Error('formato');
  const lider = [], difusion = [];
  for (const r of f) {
    if (!r || !esFechaExcel(r[0]) || !Number.isFinite(r[1])) continue;
    const p = fechaExcel(r[0]).slice(0, 7);
    lider.push([p, Math.round(r[1] * 100) / 100]);
    if (Number.isFinite(r[2]) && r[2] >= 0 && r[2] <= 1) difusion.push([p, Math.round(r[2] * 1000) / 10]);
  }
  if (lider.length < 120) throw new Error('formato');
  return { lider, liderDifusion: difusion };
}
// Índice de Confianza en el Gobierno (escala de 0 a 5): una hoja hasta 2022 y otra desde 2023, con los meses en columnas.
// Algunos meses vienen como fecha de Excel y otros como texto ("jul-26")
const mesTexto = v => { const m = String(v ?? '').trim().toLowerCase().match(/^([a-z]{3})[a-z]*[-.\s]+(\d{2})$/), i = m ? MES_CORTO.indexOf(m[1] === 'set' ? 'sep' : m[1]) : -1;
  return i < 0 ? null : '20' + m[2] + '-' + String(i + 1).padStart(2, '0'); };
async function icgUtdt() {
  const out = {};
  for (const h of await planillaUtdt(28756)) {
    const F = h.filas.filter(Boolean), fechas = F.find(r => r.filter(esFechaExcel).length > 6), icg = F.find(r => r.slice(0, 3).some(v => String(v ?? '').trim() === 'ICG'));
    if (fechas && icg) fechas.forEach((v, i) => { const p = esFechaExcel(v) ? fechaExcel(v).slice(0, 7) : mesTexto(v); if (p && Number.isFinite(icg[i])) out[p] = Math.round(icg[i] * 100) / 100; });
  }
  const s = ordenar(out);
  if (s.length < 120 || s.some(([, v]) => v < 0 || v > 5)) throw new Error('formato');
  return s;
}
const bajar = async (url, ms = 15000) => { const x = await fetch(url, { signal: AbortSignal.timeout(ms), headers: UA }); if (!x.ok) throw new Error('archivo'); return Buffer.from(await x.arrayBuffer()); };
const r1 = v => Math.round(v * 10) / 10 + 0;
// Producción primaria de leche (Dirección Nacional de Lechería), en millones de litros por mes
async function lecheMagyp() {
  const f = ((leerXlsx(await bajar('https://www.magyp.gob.ar/sitio/areas/ss_lecheria/estadisticas/_01_primaria/_archivos/PPV021_PPV022.xlsx')).find(h => /mensual/i.test(h.nombre)) || {}).filas || []).filter(Boolean);
  if (!f.some(r => /Litros/i.test(String(r[2] ?? '')))) throw new Error('formato');
  const out = f.filter(r => esFechaExcel(r[1]) && Number.isFinite(r[2]) && r[2] > 1e8).map(r => [fechaExcel(r[1]).slice(0, 7), r1(r[2] / 1e6)]);
  if (out.length < 96) throw new Error('formato');
  return out;
}
// Encuesta de Tendencia de Negocios del INDEC: confianza empresarial (cuadro 1) y lo que esperan para los próximos
// tres meses (cuadro 3, primer balance: producción en la industria, ventas en supermercados). Saldos en %
async function etnIndec() {
  const leer = async (arch, pregunta) => {
    const H = Object.fromEntries(leerXlsx(await bajar(INDEC + '/ftp/cuadros/economia/' + arch)).map(h => [h.nombre.trim(), h.filas.filter(Boolean)]));
    const c1 = H['Cuadro 1.'] || [], c3 = H['Cuadro 3.'] || [];
    if (!c1.some(r => /confianza empresarial/i.test(String(r[1] ?? r[0] ?? ''))) || !c3.some(r => pregunta.test(String(r[2] ?? '')))) throw new Error('formato');
    const ice = c1.filter(r => esFechaExcel(r[0]) && Number.isFinite(r[1])).map(r => [fechaExcel(r[0]).slice(0, 7), r1(r[1])]);
    const esp = c3.filter(r => esFechaExcel(r[0]) && Number.isFinite(r[5])).map(r => [fechaExcel(r[0]).slice(0, 7), r1(r[5])]);
    if (ice.length < 12 || ice.some(([, v]) => Math.abs(v) > 100)) throw new Error('formato');
    return [ice, esp];
  };
  const [[iceIndustria, espIndustria], [iceSuper, espSuper]] = await Promise.all([leer('serie_etn_im.xlsx', /volumen de producción/i), leer('serie_etn_sam.xlsx', /situación comercial/i)]);
  return { iceIndustria, espIndustria, iceSuper, espSuper };
}
// Industria farmacéutica (INDEC, trimestral, millones de pesos corrientes): lo fabricado en el país para el mercado
// interno, lo exportado y la reventa de medicamentos importados. El nombre del archivo lleva el año
async function farmaIndec() {
  const tema = await fetch(INDEC + '/Nivel4/Tema/3/6/19', { signal: AbortSignal.timeout(10000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const ruta = (tema.match(/\/ftp\/cuadros\/economia\/sh_industria_farmaceutica_\d{4}\.xls/) || [])[0];
  if (!ruta) throw new Error('sin archivo');
  const f = ((leerXls(await bajar(INDEC + ruta)).find(h => /^cuadro 1$/i.test(h.nombre.trim())) || {}).filas || []).filter(Boolean);
  // Las columnas se ubican por el título: en diciembre de 2026 el INDEC sacó una columna vacía y se corrieron todas
  const col = re => f.slice(0, 8).map(r => Array.from(r, v => re.test(String(v ?? '').trim())).indexOf(true)).find(i => i >= 0) ?? -1;
  const iImp = col(/^Reventa local de importados/i), iNac = col(/^Mercado interno$/i), iExpo = col(/^Exportaci[oó]n$/i);
  if (iImp < 3 || iNac !== iImp + 2 || iExpo !== iImp + 3) throw new Error('formato');
  const out = { farmaNac: [], farmaExpo: [], farmaImp: [] }; let anio = null;
  for (const r of f) {
    const a = Number(r[iImp - 3]); if (a > 2000 && a < 2100) anio = a;
    const q = String(r[iImp - 2] ?? '').match(/^(\d)º trimestre/);
    if (!anio || !q || ![iImp, iNac, iExpo].every(i => Number.isFinite(r[i]))) continue;
    const p = anio + 'Q' + q[1]; out.farmaNac.push([p, Math.round(r[iNac])]); out.farmaExpo.push([p, Math.round(r[iExpo])]); out.farmaImp.push([p, Math.round(r[iImp])]);
  }
  if (out.farmaNac.length < 20) throw new Error('formato');
  return out;
}
async function otrasFuentes(req, res) {
  const fuentes = { patAutos: () => patentesPais('estadistica-de-tramites-de-automotores', 'Automotores'), patMotos: () => patentesPais('estadistica-de-tramites-de-motovehiculos', 'Motovehículos'),
    demanda: demandaCammesa, escrituras: escriturasCaba, lider: liderUtdt, icg: icgUtdt, leche: lecheMagyp, etn: etnIndec, farma: farmaIndec };
  const claves = Object.keys(fuentes);
  const [rs, copia] = await Promise.all([Promise.allSettled(claves.map(k => fuentes[k]())), redis(['GET', 'indec:copia:otrasfuentes']).then(v => JSON.parse(v || 'null')).catch(() => null)]);
  const series = {}, mal = [];
  // Cada fuente devuelve una serie o un grupo de series con nombre
  rs.forEach((r, i) => { if (r.status === 'fulfilled') Object.assign(series, Array.isArray(r.value) ? { [claves[i]]: r.value } : r.value); else mal.push(claves[i] + ': ' + r.reason?.message); });
  for (const [k, v] of Object.entries((copia && copia.series) || {})) if (!series[k] && Array.isArray(v)) series[k] = v;
  if (mal.length) console.error('Otras fuentes: ' + mal.join(' | '));
  if (!Object.keys(series).length) return res.status(502).json({ error: 'No se pudieron leer los datos' });
  res.setHeader('Cache-Control', mal.length ? 's-maxage=600, stale-while-revalidate=86400' : 's-maxage=21600, stale-while-revalidate=604800');
  return res.status(200).json({ actualizado: new Date().toISOString(), series });
}

// ?mav=1: financiamiento PyME en el Mercado Argentino de Valores (MAV). Cheques (echeq y físicos), pagarés y facturas
// de crédito electrónicas en pesos y a tasa fija:
// - hoy: la portada del MAV trae en el HTML las operaciones del día, por plazo y por segmento.
// - historia: los informes mensuales (desde junio de 2024) y semanales traen en un ZIP la base con cada operación; se
//   resume por día y por grupo, y cada archivo leído queda en Redis (los semanales dejan de figurar en la lista a los
//   pocos meses). Nunca se guardan ni se muestran los nombres de las empresas: solo totales y promedios.
const MAV = 'https://mav-sa.com.ar';
const SEG_MAV = { Avalista: 'Aval', 'Ag. Vendedor': 'Gar', 'No Garantizado': 'NoGar' };
const grupoMav = (op, gt) => { const o = String(op || '').toUpperCase(), s = SEG_MAV[String(gt || '').trim()];
  if (!s || /TAMAR|AJUSTE/.test(o)) return null;
  if (/^(ECHEQ|CH\.?\s?DIF|CPD)/.test(o)) return 'cheq' + s;
  return /^PAGARE/.test(o) ? 'pagare' : /^FCE/.test(o) ? 'fce' : null; };
// [monto nominal, suma de tasa × monto, cantidad, suma de plazo × monto] por día y por grupo
const sumarMav = (a, n, t, p, c = 1) => { a[0] += n; a[1] += t * n; a[2] += c; a[3] += p * n; return a; };
const r2 = v => Math.round(v * 100) / 100;
const VER_MAV = 2;   // subirlo si se arregla el lector: los archivos que no se pudieron leer se vuelven a intentar
// Algunas bases traen un millón de filas vacías con formato (marzo de 2025: hoja de más de 100 MB, unos 600 MB de memoria)
async function diasZipMav(url) {
  const z = archivos(await bajar(url, 12000), 300e6), k = Object.keys(z).find(n => /base de datos.*\.xlsx$/i.test(n));
  if (!k) throw new Error('formato');
  const filas = (leerXlsx(z[k](), 300e6)[0] || {}).filas || [], cab = filas.find(r => r && r.includes('Operatoria') && r.includes('Tasa'));
  if (!cab) throw new Error('formato');
  let pos = ['Fec.Con.', 'Operatoria', 'Mon.', 'Plazo', 'Gtia.', 'Tasa', 'Monto Nominal'].map(n => cab.indexOf(n));
  // Septiembre de 2024 trae la fila de títulos cortada, pero las filas tienen las mismas columnas que el resto
  if (pos.some(i => i < 0) && cab[0] === 'Fec.Con.' && cab[4] === 'Operatoria' && cab[5] === 'Mon.' && cab[6] === 'Plazo') pos = [0, 4, 5, 6, 10, 11, 12];
  if (pos.some(i => i < 0)) throw new Error('formato');
  const [iF, iO, iM, iP, iG, iT, iN] = pos;
  const out = {};
  for (const r of filas) {
    if (!r || !esFechaExcel(r[iF]) || r[iM] !== '$') continue;
    const g = grupoMav(r[iO], r[iG]), t = r[iT], n = r[iN], p = r[iP];
    if (!g || !(t > 0 && t < 300) || !(n > 0) || !(p > 0 && p < 4000)) continue;
    const d = fechaExcel(r[iF]), dia = (out[d] = out[d] || {});
    sumarMav(dia[g] = dia[g] || [0, 0, 0, 0], n, t, p);
  }
  for (const dia of Object.values(out)) for (const a of Object.values(dia)) { a[0] = Math.round(a[0]); a[1] = Math.round(a[1]); a[3] = Math.round(a[3]); }
  return out;
}
const RE_MAV = { mensual: /https:\/\/mav-sa\.com\.ar\/wp-content\/uploads\/\d{4}\/\d{2}\/Informe[-_]mensual[-_][\w.-]+\.zip/gi,
  semanal: /https:\/\/mav-sa\.com\.ar\/wp-content\/uploads\/\d{4}\/\d{2}\/Informe-Semanal-[\w.-]+\.zip/gi };
const listaMav = async (pag, re) => [...new Set((await fetch(MAV + '/reportes-y-novedades/' + pag + '/', { signal: AbortSignal.timeout(15000), headers: UA }).then(r => (r.ok ? r.text() : ''))).match(re) || [])];
// Operaciones del día en la portada: una tabla por instrumento (pestañas Echeq, Pagarés y FCE), con una fila por plazo
const numAr = v => Number(String(v).replace(/[^\d,-]/g, '').replace(',', '.'));
async function hoyMav() {
  const s = await fetch(MAV + '/', { signal: AbortSignal.timeout(15000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const tit = {};
  for (const m of s.matchAll(/id="(e-n-tab-title-\d+)"[\s\S]*?<span class="e-n-tab-title-text">\s*([^<]+?)\s*<\/span>/g)) tit[m[1]] = m[2];
  const paneles = [...s.matchAll(/role="tabpanel" aria-labelledby="(e-n-tab-title-\d+)"/g)].map(m => ({ t: tit[m[1]], i: m.index })), INST = { Echeq: 'cheq', 'Pagarés': 'pagare', FCE: 'fce' };
  if (!paneles.some(p => p.t === 'Echeq')) throw new Error('formato');
  const hoy = new Date(Date.now() - 3 * 36e5), anio = hoy.getUTCFullYear(), g = {}, fechas = {};
  paneles.forEach((p, j) => {
    const inst = INST[p.t]; if (!inst) return;
    const bloque = s.slice(p.i, j + 1 < paneles.length ? paneles[j + 1].i : p.i + 600000);
    for (const m of bloque.matchAll(/<tr>\s*((?:<td>[\s\S]*?<\/td>\s*){12})<\/tr>/g)) {
      const c = [...m[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(x => x[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
      const dias = parseInt(c[0], 10), vto = c[1].match(/^(\d{2})\/(\d{2})$/), [tmin, tmax, t, n, cant] = [c[2], c[3], c[4], c[6], c[8]].map(numAr);
      const seg = { Avalado: 'Aval', Garantizado: 'Gar', 'No Garantizado': 'NoGar', NoGarantizado: 'NoGar' }[c[9]];
      if (c[5] !== '$' || !seg || !vto || !(dias > 0) || !(t > 0 && t < 300) || !(n > 0)) continue;
      // Los pagarés que ajustan por TAMAR muestran solo el margen sobre la tasa (2 o 3 puntos): la tabla del día no los separa
      if (inst === 'pagare' && t < 8) continue;
      const k = inst === 'cheq' ? 'cheq' + seg : inst, a = (g[k] = g[k] || { s: [0, 0, 0, 0], min: t, max: t });
      sumarMav(a.s, n, t, dias, cant > 0 ? cant : 1); a.min = Math.min(a.min, tmin > 0 ? tmin : t); a.max = Math.max(a.max, tmax > 0 ? tmax : t);
      // Fecha de la operación: vencimiento menos el plazo (el año se deduce)
      let v = Date.UTC(anio, +vto[2] - 1, +vto[1]); if (v < hoy.getTime() - 5 * 864e5) v = Date.UTC(anio + 1, +vto[2] - 1, +vto[1]);
      const f = new Date(v - dias * 864e5).toISOString().slice(0, 10); fechas[f] = (fechas[f] || 0) + 1;
    }
  });
  if (!Object.keys(g).length) return null;
  const fecha = Object.entries(fechas).sort((a, b) => b[1] - a[1])[0][0];
  return { fecha, grupos: Object.fromEntries(Object.entries(g).map(([k, a]) => [k, { tasa: r2(a.s[1] / a.s[0]), min: a.min, max: a.max, monto: Math.round(a.s[0]), cant: a.s[2], plazo: Math.round(a.s[3] / a.s[0]) }])) };
}
// Grupo → [tasa promedio ponderada por monto, monto en millones, cantidad, plazo promedio en días]
const resumenMav = sumas => Object.fromEntries(Object.entries(sumas).map(([k, a]) => [k, [r2(a[1] / a[0]), Math.round(a[0] / 1e6), a[2], Math.round(a[3] / a[0])]]));
async function mav(req, res) {
  const t0 = Date.now();
  const [hoyR, men, sem, guard] = await Promise.allSettled([hoyMav(), listaMav('informes-mensuales', RE_MAV.mensual), listaMav('informes-semanales', RE_MAV.semanal), redis(['HGETALL', 'mav:archivos'])]);
  const hecho = {}, g = guard.value;
  // Los que no se pudieron leer quedan como { _v }: se reintentan solo si el lector cambió de versión
  if (Array.isArray(g)) for (let i = 0; i + 1 < g.length; i += 2) { try { const o = JSON.parse(g[i + 1]); if (Object.keys(o).length && !(o._v < VER_MAV)) hecho[g[i]] = o; } catch {} }
  // Los archivos que faltan, del más nuevo al más viejo, mientras haya tiempo (el resto, en las próximas consultas)
  const carpeta = u => (u.match(/uploads\/(\d{4}\/\d{2})/) || [])[1] || '';
  const faltan = [...(men.value || []), ...(sem.value || [])].filter(u => !hecho[u]).sort((a, b) => (carpeta(a) < carpeta(b) ? 1 : -1));
  // Pocos por consulta: el MAV responde 429 si se le piden muchos archivos seguidos, y ahí se frena hasta la próxima
  let pendientes = 0, bajados = 0, frenar = false;
  for (const u of faltan) {
    if (frenar || bajados >= 3 || Date.now() - t0 > 12000) { pendientes++; continue; }   // la función corta a los 30 s
    bajados++;
    try { hecho[u] = await diasZipMav(u); await redis(['HSET', 'mav:archivos', u, JSON.stringify(hecho[u])]); }
    catch (e) {
      console.error('MAV ' + u.split('/').pop() + ': ' + e.message);
      // Un archivo con otro formato no se vuelve a intentar (ver VER_MAV); si falla la descarga, se reintenta después
      if (e.message === 'formato') { hecho[u] = { _v: VER_MAV }; await redis(['HSET', 'mav:archivos', u, JSON.stringify(hecho[u])]); } else { pendientes++; frenar = true; }
    }
  }
  // Día por día: mandan los mensuales; los semanales completan lo que todavía no tiene informe mensual
  const dias = {}, esMes = u => /mensual/i.test(u);
  for (const u of Object.keys(hecho).sort((a, b) => esMes(b) - esMes(a)))
    for (const [d, v] of Object.entries(hecho[u] || {})) if (d[0] !== '_' && !dias[d]) dias[d] = v;
  const lunes = d => { const t = Date.parse(d + 'T00:00:00Z'), w = (new Date(t).getUTCDay() + 6) % 7; return new Date(t - w * 864e5).toISOString().slice(0, 10); };
  const juntar = clave => { const o = {};
    for (const [d, v] of Object.entries(dias)) { const x = (o[clave(d)] = o[clave(d)] || {}); for (const [gr, a] of Object.entries(v)) sumarMav(x[gr] = x[gr] || [0, 0, 0, 0], a[0], a[1] / a[0], a[3] / a[0], a[2]); }
    return ordenar(o).map(([p, x]) => ({ p, g: resumenMav(x) })); };
  const hoy = hoyR.status === 'fulfilled' ? hoyR.value : null, semanas = juntar(lunes), meses = juntar(d => d.slice(0, 7));
  if (hoyR.status === 'rejected') console.error('MAV portada: ' + hoyR.reason?.message);
  if (!hoy && !semanas.length) throw new Error('sin datos');
  res.setHeader('Cache-Control', pendientes ? 's-maxage=300, stale-while-revalidate=86400' : 's-maxage=900, stale-while-revalidate=86400');
  return res.status(200).json({ actualizado: new Date().toISOString(), hoy, semanas, meses, ultimoDia: Object.keys(dias).sort().at(-1) || null, pendientes });
}

// Respaldo de cada modo: la última respuesta buena queda en Redis. Si la fuente falla, o tarda más de ESPERA
// (datos.gob.ar a veces no responde y hace esperar los 15 s del límite; pasa sobre todo justo después de publicar,
// cuando la caché de Vercel arranca vacía), se manda esa copia y la consulta a la fuente sigue por detrás
// (waitUntil) para actualizarla. Sin waitUntil no se corta: se espera a la fuente como antes.
const ESPERA = 4000;
const alFinal = p => { try { const c = globalThis[Symbol.for('@vercel/request-context')]?.get?.(); if (c && typeof c.waitUntil === 'function') { c.waitUntil(p); return true; } } catch {} return false; };
async function modoConCopia(nombre, fn, req, res) {
  const clave = 'indec:copia:' + nombre, capt = { cod: 200, hdr: {}, body: null };
  const falso = { setHeader: (k, v) => { capt.hdr[k] = v; return falso; }, status: c => { capt.cod = c; return falso; }, json: b => { capt.body = b; return falso; } };
  const guardar = r => (r && r.cod === 200 && r.body ? redis(['SET', clave, JSON.stringify(r.body), 'EX', String(90 * 86400)]) : null);
  const vivo = Promise.resolve().then(() => fn(req, falso)).then(() => capt, e => { console.error('INDEC ' + nombre + ': ' + (e && e.message)); return { cod: 500, hdr: {}, body: null }; });
  const enviar = r => { for (const [k, v] of Object.entries(r.hdr)) res.setHeader(k, v); return res.status(r.cod).json(r.body || { error: 'No se pudieron leer los datos' }); };
  const copia = async () => { try { return JSON.parse(await redis(['GET', clave]) || 'null'); } catch { return null; } };
  const conCopia = c => { res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=86400'); res.setHeader('X-Respaldo', 'copia'); return res.status(200).json(c); };
  let r = await Promise.race([vivo, new Promise(ok => setTimeout(() => ok(null), ESPERA))]);
  if (r && r.cod === 200 && r.body) { await guardar(r); return enviar(r); }
  if (r) { const c = await copia(); return c ? conCopia(c) : enviar(r); }   // la fuente falló
  // Tarda: si se puede seguir por detrás, va la copia ya; si no, se espera
  const c = await copia();
  if (c && alFinal(vivo.then(guardar))) return conCopia(c);
  r = await vivo;
  if (r.cod === 200 && r.body) { await guardar(r); return enviar(r); }
  return c ? conCopia(c) : enviar(r);
}

export default async function handler(req, res) {
  if (denyExternalOrigin(req, res)) return;
  if (await denyRateLimited(req, res, { limit: 60, windowSecs: 60, key: 'indec' })) return;
  if (req.query.pbi) return modoConCopia('pbi', pbi, req, res);
  if (req.query.ica) return modoConCopia('ica', ica, req, res);
  if (req.query.provincias) return modoConCopia('provincias', provincias, req, res);
  if (req.query.crianza) return modoConCopia('crianza', crianza, req, res);
  if (req.query.comercio) return modoConCopia('comercio', comercio, req, res);
  if (req.query.fiscal) return modoConCopia('fiscal', fiscal, req, res);
  if (req.query.salarios) return modoConCopia('salarios', salarios, req, res);
  if (req.query.empleo) return modoConCopia('empleo', empleo, req, res);
  if (req.query.ipc) return modoConCopia('ipc', ipc, req, res);
  if (req.query.precios) return modoConCopia('precios', precios, req, res);
  if (req.query.alquileres) return modoConCopia('alquileres', alquileres, req, res);
  if (req.query.emae) return modoConCopia('emae', emae, req, res);
  if (req.query.industria) return modoConCopia('industria', industria, req, res);
  if (req.query.canasta) return modoConCopia('canasta', canasta, req, res);
  if (req.query.pobreza) return modoConCopia('pobreza', pobreza, req, res);
  if (req.query.calendario) return modoConCopia('calendario', calendario, req, res);
  if (req.query.sectores) return modoConCopia('sectores', sectores, req, res);
  if (req.query.presupuesto) return modoConCopia('presupuesto', presupuesto, req, res);
  if (req.query.energia) return modoConCopia('energia', energia, req, res);
  if (req.query.cambiario) return modoConCopia('cambiario', cambiario, req, res);
  if (req.query.trabajo) return modoConCopia('trabajo', trabajo, req, res);
  if (req.query.icc) return modoConCopia('icc', icc, req, res);
  if (req.query.otrosprecios) return modoConCopia('otrosprecios', otrosPrecios, req, res);
  if (req.query.externo) return modoConCopia('externo', externo, req, res);
  if (req.query.otrasfuentes) return modoConCopia('otrasfuentes', otrasFuentes, req, res);
  if (req.query.mav) return modoConCopia('mav', mav, req, res);
  const series = req.query.series;

  if (!series || !/^[A-Za-z0-9._,-]{1,300}$/.test(series)) {
    return res.status(400).json({ error: 'Parámetro series inválido' });
  }

  // datos.html ya venia mandando ?limit=N y se ignoraba: siempre devolvia 12 puntos
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 1000);
  const sort = req.query.sort === 'desc' ? 'desc' : 'asc';

  try {
    const url = `https://apis.datos.gob.ar/series/api/series/?ids=${encodeURIComponent(series)}&format=json&limit=${limit}&sort=${sort}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return res.status(response.status).json({ error: 'Error desde INDEC API' });
    const data = await response.json();
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate');
    return res.status(200).json(data);
  } catch {
    return res.status(500).json({ error: 'No se pudo conectar con INDEC API' });
  }
}
