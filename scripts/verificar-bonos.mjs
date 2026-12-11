// Control numérico del visor de bonos argentinos (pages/visor-bonos-ar.html), de js/bonos-ar.js y de js/bond-math.js.
// Toma las funciones de cálculo de la página tal como están escritas y las corre con precios y fecha fijos,
// así los controles no dependen del día ni del mercado.
// Uso: node scripts/verificar-bonos.mjs [--fecha AAAA-MM-DD] [--precios archivo.json]
//   --precios: la respuesta de /api/agenda?source=ar-bonds guardada en un archivo (para la tabla de TIR)
// Sale con error si algún control no da o si falla BondMath._test().
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const FECHA = arg('--fecha') || '2026-12-10';

// Carga las funciones de la página con "hoy" fijo en FECHA a las 12 h de la Argentina
export function cargar(fecha = FECHA) {
  const ahora = Date.parse(fecha + 'T12:00:00-03:00');
  class FechaFija extends Date { constructor(...a) { if (a.length) super(...a); else super(ahora); } static now() { return ahora; } }
  const ctx = vm.createContext({ Date: FechaFija, console, Math, JSON, Number, isFinite, isNaN, parseFloat, String, Array, Object });
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(RAIZ, 'js/bond-math.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(RAIZ, 'js/bonos-ar.js'), 'utf8'), ctx);   // flujos compartidos con la guía
  const html = fs.readFileSync(path.join(RAIZ, 'pages/visor-bonos-ar.html'), 'utf8');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('BBBonosAR.crear('));
  const cuerpo = script.slice(script.indexOf('(function() {') + '(function() {'.length, script.indexOf('async function load()'));
  const api = vm.runInContext('(function(){' + cuerpo + '\n return { couponRate, buildSchedule, buildBulletSchedule, bopRows, buildBopSchedule, cashflowRows, ponerPlantillas: t => { TPLS = t; } }; })()', ctx);
  const datos = JSON.parse(fs.readFileSync(path.join(RAIZ, 'data/bonds-ar.json'), 'utf8'));
  api.ponerPlantillas(datos.templates);
  const BM = ctx.BondMath;
  // El mismo armado de bonos que hace load() en la página
  const bonos = [...datos.bonds.map(d => ({ ...d, kind: 'canje', maturity: datos.templates[d.tpl].maturity })),
    ...(datos.bullets || []).map(b => ({ ...b, kind: 'bullet' })), ...(datos.boprales || []).map(b => ({ ...b, kind: 'bopreal', law: 'BCRA' }))];
  const flujos = b => (b.kind === 'canje' ? api.buildSchedule(datos.templates[b.tpl]) : b.kind === 'bullet' ? api.buildBulletSchedule(b) : api.buildBopSchedule(b));
  const metricas = (b, precio) => {
    const sch = flujos(b), ytm = BM.ytmFromSchedule(precio, sch);
    const mac = Number.isFinite(ytm) ? BM.macaulayDuration(precio, sch, ytm) : NaN;
    return { ytm, mac, mod: Number.isFinite(mac) ? BM.modifiedDuration(mac, ytm, 1) : NaN };
  };
  return { api, BM, bonos, flujos, metricas, datos };
}

// ---- Controles
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { api, BM, bonos, metricas } = cargar();
  const bono = s => bonos.find(b => b.sym === s);
  const pct = v => (Number.isFinite(v) ? (v * 100).toFixed(2) + '%' : '—');
  const cupon = (s, fecha) => { const r = api.cashflowRows(bono(s)).find(x => x.date === fecha); return r ? r.cupon : null; };
  const fallas = [];
  const control = (nombre, real, esperado, tol) => {
    const ok = Number.isFinite(real) && Math.abs(real - esperado) <= tol;
    if (!ok) fallas.push(nombre);
    console.log((ok ? '✓ ' : '✗ ') + nombre + ': ' + (Number.isFinite(real) ? +real.toFixed(4) : real) + ' (esperado ' + esperado + ' ± ' + tol + ')');
  };
  console.log('Fecha de cálculo: ' + FECHA + '\n');
  // 1. Step-up: el pago de la fecha de cambio devenga la tasa vieja
  control('AL30 cupón del 09/07/2027 por 100 VN', cupon('AL30', '2027-07-09'), 0.21, 0.001);
  control('AL35 cupón del 09/07/2027 por 100 VN', cupon('AL35', '2027-07-09'), 2.0625, 0.0001);
  console.log('  AL30 a 51,31 → TIR ' + pct(metricas(bono('AL30'), 51.31).ytm) + ' · AL35 a 64,40 → TIR ' + pct(metricas(bono('AL35'), 64.40).ytm));

  // Tabla de TIR con los precios guardados
  const archivo = arg('--precios');
  if (archivo) {
    const px = Object.fromEntries(JSON.parse(fs.readFileSync(archivo, 'utf8')).bonds.map(b => [b.sym, b.price]));
    console.log('\nTIR con los precios de ' + path.basename(archivo) + ':');
    for (const s of ['AL29', 'GD29', 'AL30', 'GD30', 'AL35', 'GD35', 'AE38', 'GD38', 'AL41', 'GD41', 'GD46', 'AO27', 'AO28', 'AN29', 'AO29', 'BPOA7', 'BPOC7', 'BPOD7']) {
      const b = bono(s); if (!b || !(px[s] > 0)) continue;
      const m = metricas(b, px[s]);
      console.log('  ' + s.padEnd(6) + ' precio ' + String(px[s]).padStart(7) + '  TIR ' + pct(m.ytm).padStart(8) + '  dur. mod. ' + (Number.isFinite(m.mod) ? m.mod.toFixed(2) : '—'));
    }
  }

  const t = BM._test();
  if (!t.allPass) fallas.push('BondMath._test()');
  console.log('\nBondMath._test(): ' + (t.allPass ? 'todo PASS (' + t.results.length + ')' : 'FALLA: ' + t.results.filter(r => !r.pass).map(r => r.test).join(', ')));
  console.log(fallas.length ? '\nFallan: ' + fallas.join(', ') : '\nTodos los controles dan.');
  process.exitCode = fallas.length ? 1 : 0;
}
