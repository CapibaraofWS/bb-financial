// Panel Estados Unidos: arma en el servidor los datos de cada sección desde las fuentes oficiales.
// BLS (precios y empleo), BEA (PBI y PCE), FRED (tasas, expectativas y calendario) y el Tesoro (deuda y déficit).
// Las claves viven en las variables de entorno de Vercel. Modos: ?usa=resumen | precios | empleo | calendario
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; bbfinanzas.com.ar)' };   // BLS rechaza los pedidos sin navegador
const anio = () => new Date().getUTCFullYear();
const num = v => { const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };

// ---- BLS: { serie: [{ p: 'AAAA-MM', v }] } en orden. Hasta 50 series y 20 años por pedido.
async function bls(ids, desde) {
  const out = {}, partes = [];
  for (let i = 0; i < ids.length; i += 50) partes.push(ids.slice(i, i + 50));
  const pedir = seriesid => fetch('https://api.bls.gov/publicAPI/v2/timeseries/data/', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...UA }, signal: AbortSignal.timeout(7000),
    body: JSON.stringify({ seriesid, startyear: String(desde), endyear: String(anio()), registrationkey: process.env.BLS_API_KEY }),
  }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  await Promise.all(partes.map(async seriesid => {
    // BLS a veces contesta "sitio ocupado" por unos segundos: hasta dos reintentos
    let j = await pedir(seriesid);
    for (const espera of [1500, 3500]) {
      if (j && j.status === 'REQUEST_SUCCEEDED') break;
      await new Promise(r => setTimeout(r, espera)); j = await pedir(seriesid);
    }
    if (!j || j.status !== 'REQUEST_SUCCEEDED') throw new Error('BLS');
    for (const s of j.Results.series) {
      out[s.seriesID] = s.data.filter(d => /^M(0[1-9]|1[0-2])$/.test(d.period))
        .map(d => ({ p: d.year + '-' + d.period.slice(1), v: num(d.value) })).filter(x => x.v !== null).reverse();
    }
  }));
  return out;
}

// ---- FRED: [{ f: 'AAAA-MM-DD', v }] en orden
// mensual = true: FRED devuelve el promedio de cada mes (para series diarias o semanales largas)
async function fred(id, desde, mensual) {
  const u = 'https://api.stlouisfed.org/fred/series/observations?series_id=' + id + '&api_key=' + process.env.FRED_API_KEY +
    '&file_type=json&observation_start=' + desde + (mensual ? '&frequency=m&aggregation_method=avg' : '');
  const r = await fetch(u, { signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error('FRED ' + r.status);
  return (await r.json()).observations.map(o => ({ f: o.date, v: num(o.value) })).filter(x => x.v !== null);
}

// ---- BEA (NIPA): { línea: [{ p, v }] } en orden. Los períodos vienen como 2026Q2 o 2026M08.
async function bea(tabla, frec, lineas, anios) {
  const u = 'https://apps.bea.gov/api/data/?UserID=' + process.env.BEA_API_KEY + '&method=GetData&datasetname=NIPA&TableName=' + tabla +
    '&Frequency=' + frec + '&Year=' + anios.join(',') + '&ResultFormat=JSON';
  const r = await fetch(u, { signal: AbortSignal.timeout(9000) });
  const j = await r.json();
  const res = j && j.BEAAPI && j.BEAAPI.Results;
  if (!res || !res.Data) throw new Error('BEA');
  const out = {};
  for (const d of res.Data) {
    if (!lineas.includes(d.LineNumber)) continue;
    const p = d.TimePeriod.replace(/M(\d\d)$/, '-$1');
    (out[d.LineNumber] = out[d.LineNumber] || []).push({ p, v: num(d.DataValue) });
  }
  for (const k in out) out[k] = out[k].filter(x => x.v !== null).sort((a, b) => (a.p < b.p ? -1 : 1));
  const nota = (res.Notes || []).find(n => n.NoteRef === tabla);
  out.revisado = nota && (nota.NoteText.match(/LastRevised:\s*(.+)$/) || [])[1] || null;
  return out;
}

// ---- Tesoro (Fiscal Data, sin clave)
const tesoro = (ruta, q) => fetch('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/' + ruta + '?' + q, { signal: AbortSignal.timeout(9000) })
  .then(r => { if (!r.ok) throw new Error('Tesoro ' + r.status); return r.json(); }).then(j => j.data);

// Calendario: las publicaciones que más se siguen, con la fecha de FRED (que toma la de cada organismo).
// [nombre, tema, quién la publica, hora de Nueva York]
const PUBLICACIONES = {
  10: ['Inflación (IPC)', 'precios', 'BLS', '8:30'], 46: ['Precios mayoristas (PPI)', 'precios', 'BLS', '8:30'], 54: ['Ingreso y gasto personal (PCE)', 'precios', 'BEA', '8:30'],
  50: ['Empleo (nóminas y desempleo)', 'empleo', 'BLS', '8:30'], 192: ['Vacantes (JOLTS)', 'empleo', 'BLS', '10:00'], 180: ['Pedidos de subsidio por desempleo', 'empleo', 'Dpto. de Trabajo', '8:30'],
  53: ['PBI', 'actividad', 'BEA', '8:30'], 9: ['Ventas minoristas', 'actividad', 'Census', '8:30'], 13: ['Producción industrial', 'actividad', 'Fed', '9:15'],
  51: ['Comercio exterior', 'comercio', 'BEA y Census', '8:30'], 91: ['Confianza del consumidor (Michigan)', 'actividad', 'U. de Michigan', '10:00'],
};
// Hora de Nueva York → hora argentina (UTC−3 todo el año; Nueva York cambia de horario en marzo y noviembre)
const horaAR = (fecha, h) => {
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(new Date(fecha + 'T12:00:00Z')).find(p => p.type === 'timeZoneName').value;
  const [hh, mm] = h.split(':').map(Number), t = hh * 60 + mm + (-3 - Number(off.replace('GMT', ''))) * 60;
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
};
// Reuniones de la Fed: de su calendario oficial. La decisión se anuncia el último día, a las 14 de Nueva York.
async function reunionesFed() {
  const r = await fetch('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', { headers: UA, signal: AbortSignal.timeout(9000) });
  if (!r.ok) return [];
  const s = await r.text(), out = [];
  const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const partes = s.split(/<h4><a id="\d+">(\d{4}) FOMC Meetings<\/a><\/h4>/);
  for (let i = 1; i < partes.length; i += 2) {
    const re = /fomc-meeting__month[^>]*><strong>([A-Za-z/]+)<\/strong><\/div>\s*<div class="[^"]*fomc-meeting__date[^"]*">([^<]+)<\/div>/g; let m;
    while ((m = re.exec(partes[i + 1]))) {
      const mes = M.indexOf(m[1].split('/').at(-1)) + 1, d = +m[2].replace(/[^\d-]/g, '').split('-').at(-1);
      if (mes && d) out.push({ fecha: partes[i] + '-' + String(mes).padStart(2, '0') + '-' + String(d).padStart(2, '0'), proyecciones: m[2].includes('*') });
    }
  }
  return out;
}
async function calendario() {
  const hoy = new Date(), iso = d => d.toISOString().slice(0, 10), desde = iso(new Date(hoy - 21 * 864e5)), hasta = iso(new Date(hoy.getTime() + 75 * 864e5));
  const porId = await Promise.all(Object.keys(PUBLICACIONES).map(id => fetch('https://api.stlouisfed.org/fred/release/dates?release_id=' + id + '&api_key=' + process.env.FRED_API_KEY +
    '&file_type=json&realtime_start=' + desde + '&realtime_end=9999-12-31&include_release_dates_with_no_data=true&sort_order=asc&limit=60', { signal: AbortSignal.timeout(9000) })
    .then(r => (r.ok ? r.json() : null)).then(j => (j && j.release_dates) || []).catch(() => [])));
  const ev = [];
  Object.keys(PUBLICACIONES).forEach((id, k) => {
    const [nombre, tema, quien, h] = PUBLICACIONES[id];
    for (const d of new Set(porId[k].map(x => x.date))) if (d >= desde && d <= hasta) ev.push({ fecha: d, hora: horaAR(d, h), nombre, tema, quien });
  });
  for (const f of await reunionesFed().catch(() => [])) if (f.fecha >= desde && f.fecha <= hasta)
    ev.push({ fecha: f.fecha, hora: horaAR(f.fecha, '14:00'), nombre: 'Decisión de tasas de la Fed' + (f.proyecciones ? ' (con proyecciones)' : ''), tema: 'tasas', quien: 'Fed' });
  if (!ev.length) throw new Error('calendario vacío');
  return ev.sort((a, b) => (a.fecha + a.hora.padStart(5, '0') < b.fecha + b.hora.padStart(5, '0') ? -1 : 1));
}

// ---- Precios
const IPC_RUBROS = [['SAF11', 'Alimentos en el hogar'], ['SEFV', 'Comidas fuera del hogar'], ['SA0E', 'Energía'], ['SETB01', 'Nafta'], ['SEHF01', 'Electricidad'],
  ['SAH1', 'Vivienda (alquileres)'], ['SAM', 'Salud'], ['SAS4', 'Servicios de transporte'], ['SETA01', 'Autos nuevos'], ['SETA02', 'Autos usados'],
  ['SAA', 'Ropa'], ['SAR', 'Recreación'], ['SAE', 'Educación y comunicaciones'], ['SACL1E', 'Bienes sin alimentos ni energía'], ['SASLE', 'Servicios sin energía']];
// ---- Universidad de Michigan: su propia web publica el mes antes que FRED, que lleva un mes de atraso por la licencia
// (el 10/12/2026 FRED seguía en octubre y Michigan ya tenía noviembre). Se agregan a FRED los meses que le faltan.
const MESES_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
async function conMichigan(serieFred, archivo, col) {
  const t = await fetch('https://www.sca.isr.umich.edu/files/' + archivo, { headers: UA, signal: AbortSignal.timeout(6000) }).then(r => (r.ok ? r.text() : '')).catch(() => '');
  const ult = (serieFred.at(-1) || { f: '' }).f, extra = [];
  for (const c of t.split(/\r?\n/).map(l => l.split(','))) {
    const m = MESES_EN.indexOf((c[0] || '').trim()), v = parseFloat(c[col]);
    if (m < 0 || !/^\d{4}$/.test((c[1] || '').trim()) || !Number.isFinite(v)) continue;
    const f = c[1].trim() + '-' + String(m + 1).padStart(2, '0') + '-01';
    if (f > ult) extra.push({ f, v });
  }
  return serieFred.concat(extra.sort((a, b) => (a.f < b.f ? -1 : 1)));
}

async function precios() {
  const ids = ['CUUR0000SA0', 'CUSR0000SA0', 'CUUR0000SA0L1E', 'CUSR0000SA0L1E', 'WPUFD4', 'WPSFD4', 'WPUFD49104',
    ...IPC_RUBROS.flatMap(([k]) => ['CUUR0000' + k, 'CUSR0000' + k])];
  const hace2 = new Date(Date.now() - 800 * 864e5).toISOString().slice(0, 10);
  const [b, pce, t5, mich] = await Promise.all([
    bls(ids, 2016),
    bea('T20804', 'M', ['1', '25', '28'], Array.from({ length: anio() - 2015 }, (_, i) => 2016 + i)).catch(() => null),
    fred('T5YIE', hace2).catch(() => []), fred('MICH', '2016-01-01').catch(() => []).then(s => conMichigan(s, 'tbmpx1px5.csv', 2)),
  ]);
  return {
    ipc: { nsa: b.CUUR0000SA0, sa: b.CUSR0000SA0 }, nucleo: { nsa: b.CUUR0000SA0L1E, sa: b.CUSR0000SA0L1E },
    rubros: IPC_RUBROS.map(([k, n]) => ({ k, nombre: n, nsa: (b['CUUR0000' + k] || []).slice(-26), sa: (b['CUSR0000' + k] || []).slice(-26) })),
    ppi: { nsa: b.WPUFD4, sa: b.WPSFD4, nucleo: b.WPUFD49104 },
    pce: pce && { general: pce['1'], nucleo: pce['25'], servicios: pce['28'], revisado: pce.revisado },
    expectativas: { breakeven5: t5, michigan: mich },
  };
}

// ---- Empleo
const SECTORES = [['10', 'Minería'], ['20', 'Construcción'], ['30', 'Industria'], ['40', 'Comercio, transporte y servicios públicos'], ['50', 'Información'],
  ['55', 'Finanzas'], ['60', 'Servicios profesionales y empresariales'], ['65', 'Educación y salud'], ['70', 'Hotelería, gastronomía y entretenimiento'], ['80', 'Otros servicios'], ['90', 'Gobierno']];
const ESTADOS = ['01', '02', '04', '05', '06', '08', '09', '10', '11', '12', '13', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '44', '45', '46', '47', '48', '49', '50', '51', '53', '54', '55', '56'];
async function empleo() {
  const ids = ['CES0000000001', 'LNS14000000', 'LNS13327709', 'LNS11300000', 'LNS12300060', 'CES0500000003', 'LNS13000000', 'CUUR0000SA0',
    'JTS000000000000000JOL', 'JTS000000000000000QUR', 'JTS000000000000000HIR', 'JTS000000000000000LDR', ...SECTORES.map(([k]) => 'CES' + k + '00000001')];
  const est = ESTADOS.map(c => 'LASST' + c + '0000000000003');
  const [b, e, icsa] = await Promise.all([bls(ids, 2016), bls(est, anio() - 2),
    fred('ICSA', new Date(Date.now() - 800 * 864e5).toISOString().slice(0, 10)).catch(() => [])]);
  return {
    nominas: b.CES0000000001, desempleo: b.LNS14000000, u6: b.LNS13327709, participacion: b.LNS11300000, empleo2554: b.LNS12300060,
    salarioHora: b.CES0500000003, desocupados: b.LNS13000000, ipc: b.CUUR0000SA0,
    jolts: { vacantes: b.JTS000000000000000JOL, renuncias: b.JTS000000000000000QUR, contrataciones: b.JTS000000000000000HIR, despidos: b.JTS000000000000000LDR },
    sectores: SECTORES.map(([k, n]) => ({ k, nombre: n, s: (b['CES' + k + '00000001'] || []).slice(-40) })),
    estados: Object.fromEntries(ESTADOS.map(c => [c, e['LASST' + c + '0000000000003'] || []])),
    subsidios: icsa,
  };
}

// ---- Resumen: PBI (BEA), tasas (FRED) y deuda y déficit (Tesoro). Precios y empleo los toma de sus modos.
// ---- Rango de la Fed recién decidido. El nuevo rige desde el día siguiente a la reunión y FRED lo carga un día después de eso
// (el 10/12/2026 seguía en 3,75-4% con la suba del 9/12 ya anunciada). Se lee el último comunicado del FOMC, que sale a las
// 14 h de Washington el día de la reunión, y si trae otro rango se agrega desde el día siguiente.
const fraccion = s => s.split('-').reduce((a, p) => a + (p.includes('/') ? p.split('/')[0] / p.split('/')[1] : +p), 0);
async function comunicadoFed() {
  const rss = await fetch('https://www.federalreserve.gov/feeds/press_monetary.xml', { signal: AbortSignal.timeout(6000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  const item = [...rss.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => m[1]).find(t => /issues FOMC statement/i.test(t));
  const link = item && (item.match(/(https:\/\/www\.federalreserve\.gov\/newsevents\/pressreleases\/monetary\d{8}a\.htm)/) || [])[1];
  if (!link) return null;
  const html = await fetch(link, { signal: AbortSignal.timeout(6000), headers: UA }).then(r => (r.ok ? r.text() : ''));
  // A veces escriben "4‑1/4" con un guion que no se corta (U+2011) o con entidades: se normaliza antes de leer
  const t = html.replace(/<[^>]+>/g, ' ').replace(/&#8209;|&#x2011;|&ndash;|&#8211;|[‐-―−]/gi, '-').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ');
  const m = t.match(/target range for the federal funds rate (?:at|by [\d\/-]+ percentage points? to) (\d+(?:-\d\/\d)?) to (\d+(?:-\d\/\d)?) percent/i);
  if (!m) return null;
  const d = link.match(/monetary(\d{4})(\d\d)(\d\d)a/);
  return { fecha: d[1] + '-' + d[2] + '-' + d[3], piso: fraccion(m[1]), techo: fraccion(m[2]), url: link };
}
// Agrega el rango del comunicado a las series de FRED si es más nuevo y distinto del último dato
function rangoAlDia(techo, piso, c) {
  const ut = techo.at(-1), up = piso.at(-1);
  if (!c || !ut || !up) return null;
  const desde = new Date(Date.parse(c.fecha + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
  if (desde <= ut.f || (c.techo === ut.v && c.piso === up.v)) return null;
  techo.push({ f: desde, v: c.techo }); piso.push({ f: desde, v: c.piso });
  return { desde, comunicado: c.url };
}

async function resumen() {
  const anios = [anio() - 3, anio() - 2, anio() - 1, anio()], hace = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
  const [pbi, real, nominal, sup, inf, d10, d2, deuda, mts, com] = await Promise.all([
    bea('T10101', 'Q', ['1'], anios), bea('T10106', 'Q', ['1'], anios), bea('T10105', 'Q', ['1'], anios),
    fred('DFEDTARU', hace(800)), fred('DFEDTARL', hace(800)), fred('DGS10', hace(800)), fred('DGS2', hace(800)),
    tesoro('v2/accounting/od/debt_to_penny', 'sort=-record_date&page[size]=400&fields=record_date,tot_pub_debt_out_amt,debt_held_public_amt,intragov_hold_amt'),
    tesoro('v1/accounting/mts/mts_table_1', 'sort=-record_date&page[size]=60'),
    comunicadoFed().catch(() => null),
  ]);
  const nuevo = rangoAlDia(sup, inf, com);
  return {
    pbi: { variacion: pbi['1'], real: real['1'], nominal: nominal['1'], revisado: pbi.revisado },
    fed: { techo: sup, piso: inf, ...(nuevo ? { comunicado: nuevo } : {}) }, bonos: { d10, d2 },
    deuda: deudaDiaria(deuda),
    fiscal: mtsMeses(mts),
  };
}
const deudaDiaria = d => d.map(x => ({ f: x.record_date, total: num(x.tot_pub_debt_out_amt), publico: num(x.debt_held_public_amt), intra: num(x.intragov_hold_amt) })).reverse();
// MTS tabla 1: el último informe trae los meses del año fiscal anterior y del actual, con su acumulado
function mtsMeses(mts) {
  const ult = mts[0] && mts[0].record_date, filas = mts.filter(r => r.record_date === ult).sort((a, b) => a.src_line_nbr - b.src_line_nbr);
  const anioFiscal = []; let fy = null;
  for (const r of filas) {
    const m = /^FY (\d{4})$/.exec(r.classification_desc);
    if (m) { anioFiscal.push(fy = { fy: +m[1], meses: [], acumulado: null }); continue; }
    if (!fy) continue;
    const fila = { mes: r.classification_desc, ingresos: num(r.current_month_gross_rcpt_amt), gastos: num(r.current_month_gross_outly_amt), deficit: num(r.current_month_dfct_sur_amt) };
    if (r.classification_desc === 'Year-to-Date') fy.acumulado = fila; else fy.meses.push(fila);
  }
  return { informe: ult, anios: anioFiscal };
}

// ---- Fiscal: déficit, ingresos por impuesto y gastos por función (Tesoro, MTS), deuda (Tesoro y FRED) y gasto por estado (USAspending)
const RUBROS_INGRESO = { 'Individual Income Taxes': 'Ganancias de las personas', 'Corporation Income Taxes': 'Ganancias de las empresas', 'Employment and General Retirement': 'Aportes a la seguridad social', 'Unemployment Insurance': 'Seguro de desempleo', 'Excise Taxes': 'Impuestos a consumos específicos', 'Estate and Gift Taxes': 'Herencias y donaciones', 'Customs Duties': 'Aranceles a las importaciones', 'Miscellaneous Receipts': 'Otros (incluye ganancias de la Fed)' };
const RUBROS_GASTO = { 'Social Security': 'Seguridad social (jubilaciones)', 'Medicare': 'Medicare (salud de los mayores)', 'Health': 'Salud (Medicaid y otros)', 'Net Interest': 'Intereses de la deuda', 'National Defense': 'Defensa', 'Income Security': 'Asistencia social', 'Veterans Benefits and Services': 'Veteranos', 'Education, Training, Employment, and Social Services': 'Educación y empleo', 'Transportation': 'Transporte', 'Administration of Justice': 'Justicia y seguridad', 'Community and Regional Development': 'Desarrollo regional', 'Natural Resources and Environment': 'Ambiente y recursos naturales', 'Agriculture': 'Agricultura', 'International Affairs': 'Asuntos internacionales', 'General Science, Space, and Technology': 'Ciencia y espacio', 'General Government': 'Administración general', 'Energy': 'Energía' };
async function fiscal() {
  const f = (id, d) => fred(id, d).catch(() => []);
  const [mts, anuales, t9, deuda, pbiDeuda, saldoPbi, ingPbi, gasPbi, intPbi] = await Promise.all([
    tesoro('v1/accounting/mts/mts_table_1', 'sort=-record_date&page[size]=60'),
    tesoro('v1/accounting/mts/mts_table_1', 'filter=classification_desc:eq:Year-to-Date,record_calendar_month:eq:09&sort=record_date&page[size]=200'),
    tesoro('v1/accounting/mts/mts_table_9', 'sort=-record_date&page[size]=60'),
    tesoro('v2/accounting/od/debt_to_penny', 'sort=-record_date&page[size]=400&fields=record_date,tot_pub_debt_out_amt,debt_held_public_amt,intragov_hold_amt'),
    f('GFDEGDQ188S', '2000-01-01'), f('FYFSGDA188S', '2000-01-01'), f('FYFRGDA188S', '2000-01-01'), f('FYONGDA188S', '2000-01-01'), f('FYOIGDA188S', '2000-01-01'),
  ]);
  // Años fiscales cerrados: el acumulado del informe de septiembre (la fila del año en curso es la última)
  const porAnio = {};
  for (const r of anuales) { const k = r.record_date; if (!porAnio[k] || +r.src_line_nbr > +porAnio[k].src_line_nbr) porAnio[k] = r; }
  const anios = Object.values(porAnio).map(r => ({ fy: +r.record_date.slice(0, 4), ingresos: num(r.current_month_gross_rcpt_amt), gastos: num(r.current_month_gross_outly_amt), deficit: num(r.current_month_dfct_sur_amt) })).sort((a, b) => a.fy - b.fy);
  // MTS tabla 9 del último informe: ingresos por impuesto y gastos por función, en el año fiscal y en el mismo período del anterior
  const ult9 = t9[0] && t9[0].record_date, f9 = t9.filter(r => r.record_date === ult9);
  const rubros = (dic, tipo) => f9.filter(r => dic[r.classification_desc] && r.record_type_cd === tipo).map(r => ({ nombre: dic[r.classification_desc], actual: num(r.current_fytd_rcpt_outly_amt), anterior: num(r.prior_fytd_rcpt_outly_amt) })).filter(x => x.actual !== null);
  // Las dos filas "Total": primero la de ingresos y después la de gastos
  const tot = f9.filter(r => r.classification_desc === 'Total').sort((a, b) => a.src_line_nbr - b.src_line_nbr).map(r => ({ actual: num(r.current_fytd_rcpt_outly_amt), anterior: num(r.prior_fytd_rcpt_outly_amt) }));
  return {
    meses: mtsMeses(mts), anios, informe9: ult9, totales9: { ingresos: tot[0] || null, gastos: tot[1] || null },
    ingresos: rubros(RUBROS_INGRESO, 'RSG'), gastos: rubros(RUBROS_GASTO, 'F'),
    deuda: deudaDiaria(deuda),
    pbi: { deuda: pbiDeuda, saldo: saldoPbi, ingresos: ingPbi, gastos: gasPbi, intereses: intPbi },
    estados: await gastoPorEstado().catch(() => null),
  };
}
// USAspending: contratos y transferencias adjudicados en cada estado en el último año fiscal cerrado (octubre a septiembre), total y por habitante.
// Sin pagos directos ni préstamos: los pagos de Medicare figuran en bloque en el estado de la empresa que los procesa
// (por ejemplo, US$90.000 millones en Dakota del Norte en 2026), lo que deforma el mapa.
async function gastoPorEstado() {
  const hoy = new Date(), fy = hoy.getUTCMonth() >= 9 ? hoy.getUTCFullYear() : hoy.getUTCFullYear() - 1;
  const r = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_geography/', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...UA }, signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ scope: 'place_of_performance', geo_layer: 'state', spending_level: 'transactions', filters: { time_period: [{ start_date: (fy - 1) + '-10-01', end_date: fy + '-09-30' }], award_type_codes: ['A', 'B', 'C', 'D', '02', '03', '04', '05'] } }),
  });
  if (!r.ok) throw new Error('USAspending ' + r.status);
  const j = await r.json();
  return { fy, valores: (j.results || []).map(x => ({ abrev: x.shape_code, total: x.aggregated_amount, poblacion: x.population, porHabitante: x.per_capita })) };
}

// ---- Actividad: PBI por componente, ingreso y ahorro (BEA), PBI por estado (BEA Regional) e indicadores mensuales (FRED)
async function beaEstados() {
  const u = 'https://apps.bea.gov/api/data/?UserID=' + process.env.BEA_API_KEY + '&method=GetData&datasetname=Regional&TableName=SQGDP9&LineCode=1&GeoFips=STATE&Year=LAST5&ResultFormat=JSON';
  const j = await fetch(u, { signal: AbortSignal.timeout(9000) }).then(r => r.json());
  const out = {};
  for (const d of (j && j.BEAAPI && j.BEAAPI.Results && j.BEAAPI.Results.Data) || []) {
    const c = d.GeoFips.slice(0, 2), v = num(d.DataValue);
    if (d.GeoFips.endsWith('000') && c !== '00' && +c < 60 && v !== null) (out[c] = out[c] || []).push({ p: d.TimePeriod, v });
  }
  for (const c in out) out[c].sort((a, b) => (a.p < b.p ? -1 : 1));
  return out;
}
async function actividad() {
  const anios = Array.from({ length: anio() - 2015 }, (_, i) => 2016 + i), d = '2016-01-01', f = (id, m) => fred(id, d, m).catch(() => []);
  const [aportes, ingreso, consumo, estados, indpro, tcu, ventas, ventasReales, michigan, viviendas, gdpnow] = await Promise.all([
    bea('T10102', 'Q', ['1', '2', '8', '14', '15', '22'], anios),
    bea('T20600', 'M', ['35', '37'], anios),
    bea('T20806', 'M', ['1'], anios).catch(() => null),
    beaEstados().catch(() => null),
    f('INDPRO'), f('TCU'), f('RSAFS'), f('RRSFS'), f('UMCSENT').then(s => conMichigan(s, 'tbmics.csv', 2)), f('HOUST'), fred('GDPNOW', '2024-01-01').catch(() => []),
  ]);
  return {
    pbi: { pbi: aportes['1'], consumo: aportes['2'], inversion: aportes['8'], inventarios: aportes['14'], exportacionesNetas: aportes['15'], gobierno: aportes['22'], revisado: aportes.revisado },
    familias: { ahorro: ingreso['35'], ingresoReal: ingreso['37'], consumoReal: consumo && consumo['1'] },
    estados, indpro, capacidad: tcu, ventas, ventasReales, michigan, viviendas, gdpnow,
  };
}

// ---- Tasas: la Fed, la curva de bonos, tasas reales, hipotecas, crédito y lo que paga el Tesoro
const PLAZOS = [['DGS1MO', '1 mes'], ['DGS3MO', '3 meses'], ['DGS6MO', '6 meses'], ['DGS1', '1 año'], ['DGS2', '2 años'], ['DGS3', '3 años'], ['DGS5', '5 años'], ['DGS7', '7 años'], ['DGS10', '10 años'], ['DGS20', '20 años'], ['DGS30', '30 años']];
async function tasas() {
  const hace = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10), f = (id, desde, m) => fred(id, desde, m).catch(() => []);
  const [curva, diarias, mensuales, costo] = await Promise.all([
    Promise.all(PLAZOS.map(([id]) => f(id, hace(400)))),
    Promise.all(['DFEDTARU', 'DFEDTARL', 'EFFR', 'SOFR', 'DFII10', 'T10YIE', 'T10Y2Y', 'T10Y3M', 'MORTGAGE30US', 'BAMLH0A0HYM2', 'BAMLC0A0CM', 'WALCL'].map(id => f(id, hace(400)))),
    Promise.all([['FEDFUNDS', false], ['GS2', false], ['GS10', false], ['TB3MS', false], ['USREC', false], ['MORTGAGE30US', true], ['BAMLH0A0HYM2', true], ['BAMLC0A0CM', true], ['WALCL', true], ['DFII10', true]].map(([id, m]) => f(id, '2000-01-01', m))),
    tesoro('v2/accounting/od/avg_interest_rates', 'sort=-record_date&page[size]=200&filter=security_desc:eq:Total Marketable').catch(() => []),
  ]);
  const [techo, piso, efectiva, sofr, real10, inflacion10, d10y2, d10y3m, hipoteca, hy, ig, balance] = diarias;
  rangoAlDia(techo, piso, await comunicadoFed().catch(() => null));
  const [fedfunds, gs2, gs10, tb3, recesion, hipotecaM, hyM, igM, balanceM, realM] = mensuales;
  const corta = s => s.map(x => ({ p: x.f.slice(0, 7), v: x.v }));
  // La curva: el último dato de cada plazo y el de hace un mes y un año (el último día hábil anterior a esa fecha)
  const antes = (s, dias) => { if (!s.length) return null; const lim = new Date(new Date(s.at(-1).f) - dias * 864e5).toISOString().slice(0, 10); return s.filter(x => x.f <= lim).at(-1) || null; };
  return {
    curva: PLAZOS.map(([id, n], i) => ({ id, plazo: n, hoy: curva[i].at(-1) || null, mes: antes(curva[i], 30), anio: antes(curva[i], 365) })),
    diarias: { techo, piso, efectiva, sofr, real10, inflacion10, d10y2, d10y3m, hipoteca, hy, ig, balance },
    mensuales: { fedfunds: corta(fedfunds), bono2: corta(gs2), bono10: corta(gs10), letra3m: corta(tb3), recesion: corta(recesion), hipoteca: corta(hipotecaM), hy: corta(hyM), ig: corta(igM), balance: corta(balanceM), real10: corta(realM) },
    costoDeuda: costo.map(r => ({ p: r.record_date.slice(0, 7), v: num(r.avg_interest_rate_amt) })).filter(x => x.v !== null).reverse(),
  };
}

// ---- Comercio exterior: totales mensuales (BEA vía FRED), socios por trimestre (BEA, ITA), aranceles cobrados (Tesoro) y dólar (Fed)
const SOCIOS = { China: 'China', Mexico: 'México', Canada: 'Canadá', EU: 'Unión Europea', Japan: 'Japón', UnitedKingdom: 'Reino Unido', SouthKorea: 'Corea del Sur', Taiwan: 'Taiwán', Vietnam: 'Vietnam', India: 'India', Switzerland: 'Suiza', Brazil: 'Brasil', Argentina: 'Argentina' };
async function beaIta(indicador, anios) {
  const u = 'https://apps.bea.gov/api/data/?UserID=' + process.env.BEA_API_KEY + '&method=GetData&datasetname=ITA&Indicator=' + indicador +
    '&AreaOrCountry=' + Object.keys(SOCIOS).join(',') + '&Frequency=QNSA&Year=' + anios.join(',') + '&ResultFormat=JSON';
  const j = await fetch(u, { signal: AbortSignal.timeout(9000) }).then(r => r.json());
  const out = {};
  for (const d of (j && j.BEAAPI && j.BEAAPI.Results && j.BEAAPI.Results.Data) || []) {
    const v = num(d.DataValue); if (v === null) continue;
    (out[d.AreaOrCountry] = out[d.AreaOrCountry] || []).push({ p: d.TimePeriod, v });
  }
  for (const k in out) out[k].sort((a, b) => (a.p < b.p ? -1 : 1));
  return out;
}
// Census (comercio de bienes por país y por producto, mensual). La clave va en CENSUS_API_KEY.
const limpiar = v => (v || '').trim().replace(/^["']|["']$/g, '');
async function censo(tipo, campos, extra) {
  const key = limpiar(process.env.CENSUS_API_KEY);
  const u = 'https://api.census.gov/data/timeseries/intltrade/' + tipo + '/hs?get=' + campos + extra + (key ? '&key=' + encodeURIComponent(key) : '');
  let r;
  // A veces contesta 503 en ráfagas: hasta 2 reintentos
  for (let i = 0; i < 3; i++) {
    r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(12000), redirect: 'manual' });
    if (r.status < 500) break;
    await new Promise(ok => setTimeout(ok, 800));
  }
  if (r.status !== 200) throw new Error('Census ' + r.status + ' ' + ((r.headers.get('location') || '').match(/[a-z_]+.html/) || [''])[0]);   // p. ej. invalid_key.html
  const j = await r.json();
  return j.slice(1).map(f => Object.fromEntries(j[0].map((h, i) => [h, f[i]])));
}
const errCenso = e => /^Census/.test(e && e.message) ? e.message : 'no disponible (' + (e && e.name) + (e && e.cause && e.cause.code ? ' ' + e.cause.code : '') + ')';
async function censoComercio() {
  const d = new Date(), desde = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 16, 1)).toISOString().slice(0, 7);
  const [ex, im] = await Promise.all([
    censo('exports', 'CTY_CODE,CTY_NAME,ALL_VAL_MO', '&time=from+' + desde),
    censo('imports', 'CTY_CODE,CTY_NAME,GEN_VAL_MO', '&time=from+' + desde),
  ]);
  // Último mes con exportaciones e importaciones publicadas, y los 12 meses que terminan ahí
  const mesesEx = new Set(ex.map(x => x.time)), meses = [...new Set(im.map(x => x.time))].filter(m => mesesEx.has(m)).sort().slice(-12);
  if (meses.length < 12) throw new Error('Census: faltan meses');
  const en12 = new Set(meses), pais = {};
  const sumar = (filas, campo, k) => { for (const x of filas) { if (!en12.has(x.time)) continue; const p = pais[x.CTY_CODE] = pais[x.CTY_CODE] || { codigo: x.CTY_CODE, nombre: x.CTY_NAME, exp: 0, imp: 0 }; p[k] += Number(x[campo]) || 0; } };
  sumar(ex, 'ALL_VAL_MO', 'exp'); sumar(im, 'GEN_VAL_MO', 'imp');
  // Países (código de 4 cifras que no empieza con 0) y la Unión Europea (agrupamiento)
  const paises = Object.values(pais).filter(p => /^[1-9]\d{3}$/.test(p.codigo) || p.nombre === 'EUROPEAN UNION');
  const total = pais['-'] || null;
  // La Argentina (3570): mes a mes y por capítulo del arancel (HS2) en los mismos 12 meses
  const arg = m => ({ exp: Number((ex.find(x => x.CTY_CODE === '3570' && x.time === m) || {}).ALL_VAL_MO) || 0, imp: Number((im.find(x => x.CTY_CODE === '3570' && x.time === m) || {}).GEN_VAL_MO) || 0 });
  const [pe, pi] = await Promise.all([
    censo('exports', 'E_COMMODITY,ALL_VAL_MO', '&CTY_CODE=3570&COMM_LVL=HS2&time=from+' + meses[0] + '+to+' + meses[11]).catch(() => []),
    censo('imports', 'I_COMMODITY,GEN_VAL_MO', '&CTY_CODE=3570&COMM_LVL=HS2&time=from+' + meses[0] + '+to+' + meses[11]).catch(() => []),
  ]);
  const porCap = (filas, cod, val) => { const o = {}; for (const x of filas) o[x[cod]] = (o[x[cod]] || 0) + (Number(x[val]) || 0); return Object.entries(o).map(([hs, v]) => ({ hs, v })).filter(x => /^\d\d$/.test(x.hs) && x.v > 0).sort((a, b) => b.v - a.v); };
  return { desde: meses[0], hasta: meses[11], total: total && { exp: total.exp, imp: total.imp }, paises,
    argentina: { meses: [...new Set([...mesesEx])].filter(m => m <= meses[11]).sort().map(m => ({ p: m, ...arg(m) })), productosExp: porCap(pe, 'E_COMMODITY', 'ALL_VAL_MO'), productosImp: porCap(pi, 'I_COMMODITY', 'GEN_VAL_MO') } };
}
// El Census es mensual y a veces tarda o no contesta: se guarda el último resultado completo y se renueva cada 12 horas
async function censoGuardado() {
  const g = JSON.parse(await redis(['GET', 'usa:censo']) || 'null');
  if (g && Date.now() - g.t < 12 * 3600e3) return g.err ? { ...g.d, revision: g.err } : g.d;
  try {
    const d = await censoComercio();
    // Si el detalle por producto no contestó, se actualizan igual los meses y los países, con los productos de la vez anterior
    if (!(d.argentina.productosExp.length && d.argentina.productosImp.length) && g && g.d.argentina) {
      d.argentina.productosExp = g.d.argentina.productosExp; d.argentina.productosImp = g.d.argentina.productosImp;
      d.argentina.productosHasta = g.d.argentina.productosHasta || g.d.hasta;
    }
    if (d.argentina.productosExp.length) await redis(['SET', 'usa:censo', JSON.stringify({ t: Date.now(), d }), 'EX', String(90 * 86400)]);
    return d;
  } catch (e) {
    // Se guarda por qué no se pudo renovar (se ve en la respuesta como "revision") y se vuelve a probar en una hora
    const err = { fecha: new Date().toISOString(), error: errCenso(e) };
    if (g) await redis(['SET', 'usa:censo', JSON.stringify({ ...g, t: Date.now() - 11 * 3600e3, err }), 'EX', String(90 * 86400)]);
    return g ? { ...g.d, revision: err } : { error: err.error };
  }
}
async function comercio() {
  const d = '2016-01-01', f = (id, m) => fred(id, d, m).catch(() => []), anios = [anio() - 3, anio() - 2, anio() - 1, anio()];
  const [exp, imp, saldo, saldoBienes, saldoServ, impBienes, dolar, aranceles, socExp, socImp, socExpB, socImpB] = await Promise.all([
    f('BOPTEXP'), f('BOPTIMP'), f('BOPGSTB'), f('BOPGTB'), f('BOPSTB'), f('BOPGIMP'), f('DTWEXBGS', true),
    tesoro('v1/accounting/mts/mts_table_9', 'filter=classification_desc:eq:Customs Duties,record_date:gte:2016-01-01&sort=record_date&page[size]=300&fields=record_date,current_month_rcpt_outly_amt').catch(() => []),
    beaIta('ExpGdsServ', anios).catch(() => ({})), beaIta('ImpGdsServ', anios).catch(() => ({})),
    beaIta('ExpGds', anios).catch(() => ({})), beaIta('ImpGds', anios).catch(() => ({})),
  ]);
  // Solo los mensajes propios ("Census 302", "faltan meses"): otros errores podrían incluir la dirección con la clave
  const cen = await censoGuardado();
  if (!exp.length && !Object.keys(socExp).length) throw new Error('comercio sin datos');
  const m = s => s.map(x => ({ p: x.f.slice(0, 7), v: x.v }));
  return {
    exportaciones: m(exp), importaciones: m(imp), saldo: m(saldo), saldoBienes: m(saldoBienes), saldoServicios: m(saldoServ), importacionesBienes: m(impBienes),
    dolar: m(dolar),
    censo: cen,
    aranceles: aranceles.map(r => ({ p: r.record_date.slice(0, 7), v: num(r.current_month_rcpt_outly_amt) })).filter(x => x.v !== null),
    // Con bienes y servicios cuando BEA los publica; si no (Vietnam, Suiza), solo bienes
    socios: Object.keys(SOCIOS).map(k => (socExp[k] && socExp[k].length ? { k, nombre: SOCIOS[k], exp: socExp[k], imp: socImp[k] || [], soloBienes: false } : { k, nombre: SOCIOS[k], exp: socExpB[k] || [], imp: socImpB[k] || [], soloBienes: true })),
  };
}

// ---- Mercados: índices, sectores, materias primas y otros, con cierres diarios de Yahoo Finance (5 años)
const SIMBOLOS = ['^GSPC', '^NDX', '^DJI', '^RUT', '^VIX', 'SPY', 'RSP', 'XLK', 'XLC', 'XLY', 'XLP', 'XLV', 'XLF', 'XLI', 'XLE', 'XLB', 'XLU', 'XLRE', 'DX-Y.NYB'];
// Mercados globales: materias primas, monedas, cripto y activos alternativos (fondos cotizados)
const GLOBALES = ['CL=F', 'BZ=F', 'NG=F', 'GC=F', 'SI=F', 'HG=F', 'ZS=F', 'ZC=F', 'ZW=F', 'LIT',
  'DX-Y.NYB', 'EURUSD=X', 'GBPUSD=X', 'USDJPY=X', 'USDCNY=X', 'USDBRL=X', 'USDMXN=X', 'USDCLP=X', 'USDCOP=X', 'ARS=X',
  'BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD', 'BNB-USD',
  'VNQ', 'REET', 'IGF', 'PSP', 'TIP', 'HYG', 'EEM', 'ARGT'];
async function yahoo(sym) {
  const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1d&range=5y', {
    signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', Accept: 'application/json' } });
  if (!r.ok) throw new Error('Yahoo ' + r.status);
  const res = (await r.json()).chart.result[0], ts = res.timestamp || [], cl = res.indicators.quote[0].close || [];
  const off = (res.meta.gmtoffset || 0) * 1000, s = [];
  for (let i = 0; i < ts.length; i++) if (cl[i] != null) s.push([new Date(ts[i] * 1000 + off).toISOString().slice(0, 10), +cl[i].toFixed(4)]);
  if (s.length < 30) throw new Error('Yahoo sin datos ' + sym);
  // Rendimientos: por ruedas hacia atrás (1 semana = 5, 1 mes = 21...), en el año contra el último cierre del año anterior
  const u = s.at(-1), ret = b => (b ? (u[1] / b - 1) * 100 : null);
  const atras = dias => { const t = new Date(u[0] + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - dias); const iso = t.toISOString().slice(0, 10), x = s.filter(z => z[0] <= iso).at(-1); return x ? x[1] : null; };
  const finAnio = s.filter(x => x[0] < u[0].slice(0, 4) + '-01-01').at(-1), hace = a => s.find(x => x[0] >= (+u[0].slice(0, 4) - a) + u[0].slice(4));
  const prev = res.meta.chartPreviousClose && s.length > 1 ? s.at(-2)[1] : null;
  return {
    nombre: res.meta.shortName || sym, moneda: res.meta.currency, ultimo: u,
    ret: { d1: ret(prev), s1: ret(atras(7)), m1: ret(atras(30)), m3: ret(atras(91)), anio: ret(finAnio && finAnio[1]), a1: ret(hace(1) && hace(1)[1]), a3: ret(hace(3) && hace(3)[1]), a5: s[0][0] <= (+u[0].slice(0, 4) - 5) + u[0].slice(4) ? ret(s[0][1]) : null },
    diario: s.filter(x => x[0] >= (+u[0].slice(0, 4) - 1) + '-' + u[0].slice(5)).map(x => [x[0], x[1]]),   // último año, rueda por rueda
    semanal: s.filter((x, i) => i % 5 === (s.length - 1) % 5),                                               // 5 años, un cierre por semana
  };
}
async function cotizaciones(lista) {
  const out = {};
  // De a 8 por vez para no saturar a Yahoo
  for (let i = 0; i < lista.length; i += 8) {
    const lote = lista.slice(i, i + 8), r = await Promise.all(lote.map(s => yahoo(s).catch(() => null)));
    lote.forEach((s, k) => { if (r[k]) out[s] = r[k]; });
  }
  if (Object.keys(out).length < lista.length / 2) throw new Error('Yahoo no contesta');
  return out;
}
async function mercados() {
  return { simbolos: await cotizaciones(SIMBOLOS) };
}
// Además de las cotizaciones: el mercado cripto completo (CoinGecko), el índice de miedo y codicia (alternative.me)
// y el precio de las casas en EE.UU. (Case-Shiller, vía FRED)
async function globales() {
  const json = u => fetch(u, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } }).then(r => { if (!r.ok) throw new Error(); return r.json(); });
  const [simbolos, cg, fng, casas] = await Promise.all([
    cotizaciones(GLOBALES),
    json('https://api.coingecko.com/api/v3/global').catch(() => null),
    json('https://api.alternative.me/fng/?limit=400').catch(() => null),
    fred('CSUSHPINSA', '2016-01-01').catch(() => []),
  ]);
  const g = cg && cg.data;
  return { simbolos,
    cripto: g ? { total: g.total_market_cap && g.total_market_cap.usd, cambio24: g.market_cap_change_percentage_24h_usd, dominio: { btc: g.market_cap_percentage && g.market_cap_percentage.btc, eth: g.market_cap_percentage && g.market_cap_percentage.eth, usdt: g.market_cap_percentage && g.market_cap_percentage.usdt, usdc: g.market_cap_percentage && g.market_cap_percentage.usdc } } : null,
    miedo: fng && Array.isArray(fng.data) ? fng.data.map(x => [new Date(Number(x.timestamp) * 1000).toISOString().slice(0, 10), Number(x.value)]).reverse() : [],
    casas: casas.map(x => [x.f.slice(0, 7), x.v]) };
}

// ---- Vivienda: precios (Case-Shiller y precio mediano de venta), alquileres (IPC), hipotecas, construcción y ventas,
// ingreso de las familias (para cuántos años de ingreso cuesta una casa), propietarios y mora (todo vía FRED)
async function vivienda() {
  const f = (id, desde, m) => fred(id, desde, m).catch(() => []), mes = s => s.map(x => [x.f.slice(0, 7), x.v]);
  const [casas, mediana, alquiler, ipc, hipoteca, hipotecaM, inicios, permisos, ventas, stock, ingreso, propietarios, mora] = await Promise.all([
    f('CSUSHPISA', '1987-01-01'), f('MSPUS', '1984-01-01'), f('CUSR0000SEHA', '2000-01-01'), f('CPIAUCSL', '2000-01-01'),
    f('MORTGAGE30US', new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10)), f('MORTGAGE30US', '1984-01-01', true),
    f('HOUST', '2000-01-01'), f('PERMIT', '2000-01-01'), f('HSN1F', '2000-01-01'), f('MSACSR', '2000-01-01'),
    f('MEHOINUSA646N', '1984-01-01'), f('RHORUSQ156N', '1990-01-01'), f('DRSFRMACBS', '2000-01-01'),
  ]);
  return { casas: mes(casas), mediana: mes(mediana), alquiler: mes(alquiler), ipc: mes(ipc), hipoteca: hipoteca.map(x => [x.f, x.v]), hipotecaM: mes(hipotecaM),
    inicios: mes(inicios), permisos: mes(permisos), ventas: mes(ventas), stock: mes(stock), ingreso: ingreso.map(x => [x.f.slice(0, 4), x.v]), propietarios: mes(propietarios), mora: mes(mora) };
}
// ---- Poder de compra del dólar: IPC de los consumidores urbanos desde 1913, sin desestacionalizar (BLS vía FRED)
async function dolar() {
  return { ipc: (await fred('CPIAUCNS', '1913-01-01')).map(x => [x.f.slice(0, 7), x.v]) };
}

// ---- Respaldo en Redis (Upstash): si una fuente no contesta, se sirve el último armado completo
async function redis(cmd) {
  // Acepta los nombres de Upstash y los de la integración de Vercel (KV_*), sin comillas
  const limpia = v => (v || '').trim().replace(/^["']|["']$/g, '');
  const url = limpia(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL), token = limpia(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN);
  if (!url || !token) return null;
  try {
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(2500) });
    return r.ok ? (await r.json()).result : null;
  } catch { return null; }
}

// Cuántas series vacías trae un armado (arreglos sin datos, también los anidados)
const vacias = o => (Array.isArray(o) ? (o.length ? o.reduce((a, x) => a + (x && typeof x === 'object' ? vacias(x) : 0), 0) : 1)
  : o && typeof o === 'object' ? Object.values(o).reduce((a, x) => a + vacias(x), 0) : 0);

const MODOS = { resumen, precios, empleo, calendario, actividad, tasas, fiscal, comercio, mercados, globales, vivienda, dolar };
export async function usa(req, res) {
  const modo = req.query.usa, f = MODOS[modo];
  if (!f) return res.status(400).json({ error: 'Modo no válido' });
  if (!process.env.BLS_API_KEY || !process.env.BEA_API_KEY) return res.status(500).json({ error: 'Servicio temporalmente no disponible' });
  try {
    const data = await f();
    const cuerpo = { actualizado: new Date().toISOString(), ...(Array.isArray(data) ? { eventos: data } : data) };
    // Si una fuente no contestó (FRED en mantenimiento, 21/10/2026), sus series vienen vacías:
    // se sirve la copia anterior si estaba más completa, sin pisarla, y se vuelve a probar en 15 minutos
    const previo = JSON.parse(await redis(['GET', 'usa:' + modo]) || 'null'), faltan = vacias(cuerpo);
    if (previo && faltan > vacias(previo)) {
      res.setHeader('Cache-Control', 's-maxage=900, stale-while-revalidate=3600');
      return res.status(200).json({ ...previo, respaldo: true });
    }
    // El encabezado dice si quedó guardada la copia de respaldo (para revisarlo sin entrar a Redis)
    res.setHeader('X-Respaldo', (await redis(['SET', 'usa:' + modo, JSON.stringify(cuerpo), 'EX', String(30 * 86400)])) === 'OK' ? 'guardado' : 'no');
    // Son datos mensuales o trimestrales (la deuda y las tasas, diarios): con 3 horas alcanza.
    // Si al renovar la fuente no contesta, Vercel sigue sirviendo la copia anterior hasta 7 días.
    res.setHeader('Cache-Control', faltan || modo === 'mercados' || modo === 'globales' ? 's-maxage=900, stale-while-revalidate=86400' : 's-maxage=10800, stale-while-revalidate=604800');   // los precios, cada 15 minutos
    return res.status(200).json(cuerpo);
  } catch {
    const guardado = await redis(['GET', 'usa:' + modo]);
    if (guardado) {
      res.setHeader('Cache-Control', 's-maxage=900, stale-while-revalidate=3600');
      return res.status(200).json({ ...JSON.parse(guardado), respaldo: true });
    }
    return res.status(502).json({ error: 'No se pudieron cargar los datos oficiales' });
  }
}
