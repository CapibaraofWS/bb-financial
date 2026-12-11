// Flujos de los bonos argentinos en dólares (canje 2020, bullets del Tesoro y BOPREAL), por 100 VN originales.
// Los usan el visor (pages/visor-bonos-ar) y la guía (pages/aprender-renta-fija): mismas fórmulas en las dos páginas.
// BBBonosAR.crear(E): E.liq es la fecha de liquidación (Date local) y E.tpls las plantillas de data/bonds-ar.json.
// Se leen en cada llamada, porque la página los cambia cuando llegan los datos. Controles: scripts/verificar-bonos.mjs.
(function () {
  function crear(E) {
    // Fechas como días locales a medianoche: new Date('AAAA-MM-DD') es UTC y en la Argentina da el día anterior
    const diaLocal = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
    const isoLocal = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    // Años desde la liquidación hasta d ('AAAA-MM-DD' o una fecha local)
    const yrs = d => Math.round(((typeof d === 'string' ? diaLocal(d) : d) - E.liq) / 86400000) / 365.25;

    // Fechas semestrales 9-ene/9-jul entre from y to (inclusive)
    function semis(from, to) {
      const out = [];
      let y = +from.slice(0, 4), m = +from.slice(5, 7);
      const ty = +to.slice(0, 4), tm = +to.slice(5, 7);
      while (y < ty || (y === ty && m <= tm)) {
        out.push(`${y}-${String(m).padStart(2, '0')}-09`);
        if (m === 1) m = 7; else { m = 1; y++; }
      }
      return out;
    }
    // Tasa del cupón que se paga en la fecha d. Cada escalón [hasta, tasa] rige para los períodos que terminan
    // hasta esa fecha inclusive: el pago del 09/07/2027 corresponde al semestre ene–jul 2027 y devenga la tasa vieja
    function couponRate(periods, d) {
      const dt = new Date(d);
      let r = periods[periods.length - 1][1];
      for (const [until, rate] of periods) { if (until === 'end') { r = rate; break; } if (dt <= new Date(until)) { r = rate; break; } }
      return r;
    }
    // Fechas y porcentajes de amortización de una plantilla del canje
    function amortizaciones(tpl) {
      const fechas = tpl.amortList ? tpl.amortList.map(a => a[0]) : semis(tpl.amort.start, tpl.maturity).slice(0, tpl.amort.count);
      const am = {}; fechas.forEach((d, i) => { am[d] = tpl.amortList ? tpl.amortList[i][1] : tpl.amort.pct; });
      return am;
    }
    // Flujos futuros [{t, cf}] de un bono del canje
    function buildSchedule(tpl) {
      const am = amortizaciones(tpl);
      let residual = 100;
      const sched = [];
      for (const d of semis('2021-01-09', tpl.maturity)) {
        const tt = yrs(d);
        const cupon = residual * couponRate(tpl.coupons, d) / 2;
        const amort = am[d] || 0;
        if (tt > 0) sched.push({ t: tt, cf: cupon + amort });
        residual -= amort;
      }
      return sched;
    }
    // Suma meses a (y,m,d) sin desbordar a fin de mes: 31-oct menos 6 meses = 30-abr,
    // no 1-may (que es lo que devuelve Date.setMonth y descolocaba los flujos del AO28)
    function shiftMonths(y, m, d, delta) {
      let mm = m - 1 + delta;
      const yy = y + Math.floor(mm / 12);
      mm = ((mm % 12) + 12) % 12;
      const last = new Date(yy, mm + 1, 0).getDate();
      return new Date(yy, mm, Math.min(d, last));
    }
    // Bullet (cupón fijo, capital al vencimiento): pagos hacia atrás desde el vencimiento
    function fechasBullet(b) {
      const [y, m, d] = b.maturity.split('-').map(Number), step = 12 / b.freq, dates = [];
      for (let k = 0; k < 600; k++) { const dt = shiftMonths(y, m, d, -k * step); if (dt <= E.liq) break; dates.unshift(dt); }
      return dates;
    }
    function buildBulletSchedule(b) {
      const dates = fechasBullet(b);
      return dates.map((dt, i) => ({ t: yrs(dt), cf: 100 * b.coupon / b.freq + (i === dates.length - 1 ? 100 : 0) }));
    }
    // BOPREAL (BCRA): cupón fijo sobre residual en fechas ancladas (30-abr / 31-oct) y amortizaciones en fechas fijas
    function bopRows(b) {
      const amap = {}; (b.amortList || []).forEach(([d, p]) => { amap[d] = p; });
      const [fy] = b.firstCoupon.split('-').map(Number);
      const [my] = b.maturity.split('-').map(Number);
      const fechas = [];
      for (let y = fy; y <= my; y++) {
        for (const [mm, dd] of b.anchors) {
          const last = new Date(y, mm, 0).getDate();
          const iso = `${y}-${String(mm).padStart(2, '0')}-${String(Math.min(dd, last)).padStart(2, '0')}`;
          if (iso >= b.firstCoupon && iso <= b.maturity) fechas.push(iso);
        }
      }
      fechas.sort();
      let residual = 100; const rows = [];
      for (const d of fechas) {
        const cupon = residual * b.coupon / b.anchors.length;
        const amort = amap[d] || 0;
        rows.push({ date: d, cupon, amort, total: cupon + amort, t: yrs(d) });
        residual -= amort;
      }
      return rows;
    }
    function buildBopSchedule(b) {
      return bopRows(b).filter(r => r.t > 0).map(r => ({ t: r.t, cf: r.total }));
    }
    // Flujos futuros de cualquier bono, según su tipo
    function flujos(b) {
      return b.kind === 'bopreal' ? buildBopSchedule(b) : b.kind === 'bullet' ? buildBulletSchedule(b) : buildSchedule(E.tpls[b.tpl]);
    }
    // Flujo de fondos futuro por 100 de VN (fecha, cupón, amortización, total)
    function cashflowRows(bond) {
      const rows = [];
      if (bond.kind === 'bopreal') {
        return bopRows(bond).filter(r => r.t > 0).map(({ date, cupon, amort, total }) => ({ date, cupon, amort, total }));
      }
      if (bond.kind === 'bullet') {
        const dates = fechasBullet(bond);
        dates.forEach((dt, i) => { const cupon = 100 * bond.coupon / bond.freq, amort = (i === dates.length - 1 ? 100 : 0); rows.push({ date: isoLocal(dt), cupon, amort, total: cupon + amort }); });
        return rows;
      }
      const t = E.tpls[bond.tpl]; if (!t) return rows;
      const am = amortizaciones(t); let res = 100;
      for (const d of semis('2021-01-09', t.maturity)) {
        const fut = diaLocal(d) > E.liq, cupon = res * couponRate(t.coupons, d) / 2, amort = am[d] || 0;
        if (fut && (cupon > 0 || amort > 0)) rows.push({ date: d, cupon, amort, total: cupon + amort });
        res -= amort;
      }
      return rows;
    }
    // 30/360 (convención de EE.UU.): días entre dos fechas locales, con meses de 30 días
    function dias360(a, b) {
      let d1 = a.getDate(), d2 = b.getDate();
      if (d1 === 31) d1 = 30;
      if (d2 === 31 && d1 === 30) d2 = 30;
      return 360 * (b.getFullYear() - a.getFullYear()) + 30 * (b.getMonth() - a.getMonth()) + d2 - d1;
    }
    // Todos los pagos del bono (los ya hechos y los que faltan), cada 100 VN originales, con el residual antes de cada pago
    // y la tasa anual del período que se paga
    function pagosCompletos(b) {
      if (b.kind === 'bopreal') {
        let res = 100;
        return bopRows(b).map(r => { const x = { date: r.date, cupon: r.cupon, amort: r.amort, total: r.total, residual: res, tasa: b.coupon }; res -= r.amort; return x; });
      }
      if (b.kind === 'bullet') {
        const [y, m, d] = b.maturity.split('-').map(Number), step = 12 / b.freq, out = [];
        // Hacia atrás desde el vencimiento hasta el último pago anterior a la liquidación
        for (let k = 0; k < 600; k++) {
          const dt = shiftMonths(y, m, d, -k * step), cupon = 100 * b.coupon / b.freq, amort = k === 0 ? 100 : 0;
          out.unshift({ date: isoLocal(dt), cupon, amort, total: cupon + amort, residual: 100, tasa: b.coupon });
          if (dt <= E.liq) break;
        }
        return out;
      }
      const t = E.tpls[b.tpl]; if (!t) return [];
      const am = amortizaciones(t);
      let res = 100;
      return semis('2021-01-09', t.maturity).map(d => {
        const tasa = couponRate(t.coupons, d), cupon = res * tasa / 2, amort = am[d] || 0, x = { date: d, cupon, amort, total: cupon + amort, residual: res, tasa };
        res -= amort; return x;
      });
    }
    // Cómo está el bono a la fecha de liquidación: residual, intereses corridos (base 30/360), valor técnico, paridad
    // y rendimiento corriente. El precio de BYMA es sucio: ya incluye los corridos.
    function estadoHoy(b) {
      const pagos = pagosCompletos(b), hoy = isoLocal(E.liq);
      const prox = pagos.find(p => p.date > hoy); if (!prox) return null;
      const ult = pagos.filter(p => p.date <= hoy).pop();
      const porAnio = b.kind === 'bullet' ? b.freq : 2;
      const d360 = ult ? Math.max(0, dias360(diaLocal(ult.date), E.liq)) : 0;
      const residual = prox.residual, tasa = prox.tasa;
      const corridos = window.BondMath.accruedInterest(residual * tasa / porAnio, d360, 360 / porAnio);
      const tecnico = residual + corridos;
      return { ult, prox, residual, tasa, d360, corridos, tecnico,
        paridad: b.price > 0 ? window.BondMath.paridad(b.price, tecnico) : NaN,
        corriente: b.price > 0 ? residual * tasa / b.price : NaN };
    }
    // TIR anual (ACT/365.25), duration de Macaulay y modificada con el precio sucio
    function metricas(price, sched) {
      let ytm = null, mac = null, mod = null;
      if (isFinite(price) && price > 0) {
        ytm = window.BondMath.ytmFromSchedule(price, sched);
        if (isFinite(ytm)) { mac = window.BondMath.macaulayDuration(price, sched, ytm); mod = window.BondMath.modifiedDuration(mac, ytm, 1); }
      }
      return { ytm, mac, mod };
    }
    return { diaLocal, isoLocal, yrs, semis, couponRate, buildSchedule, shiftMonths, buildBulletSchedule, bopRows, buildBopSchedule,
      flujos, cashflowRows, dias360, pagosCompletos, estadoHoy, metricas };
  }
  // Curva del Tesoro de EE.UU. con la respuesta de /api/fred?series_ids=DGS1,...: FRED da tasas semestrales (bond-equivalent);
  // se pasan a efectiva anual, la convención de la TIR de acá, y cada plazo se ubica en la duration modificada de un bono
  // a la par de ese plazo. tasaA(d) interpola linealmente (fuera del rango, el extremo). Plazos: los que habilita /api/fred.
  const PLAZOS_UST = [['DGS1', 1], ['DGS2', 2], ['DGS5', 5], ['DGS10', 10], ['DGS30', 30]];
  function durModPar(y, anios) {   // bono a la par con cupón = y, pagos semestrales
    let P = 0, mac = 0;
    for (const f of window.BondMath.bulletSchedule(100, y, 2, anios)) { const v = f.cf * Math.pow(1 + y / 2, -2 * f.t); P += v; mac += f.t * v; }
    return mac / P / (1 + y / 2);
  }
  function curvaTesoro(j) {
    if (!j) return null;
    let fecha = '';
    const pts = PLAZOS_UST.map(([id, anios]) => {
      const o = ((j[id] && j[id].observations) || []).find(x => x.value !== '.' && isFinite(parseFloat(x.value)));
      if (!o) return null;
      const y = parseFloat(o.value) / 100; if (!fecha || o.date > fecha) fecha = o.date;
      return { dur: durModPar(y, anios), tasa: Math.pow(1 + y / 2, 2) - 1 };
    }).filter(Boolean);
    if (pts.length < 3) return null;
    return { fecha, puntos: pts, tasaA(d) {
      if (d <= pts[0].dur) return pts[0].tasa;
      for (let i = 1; i < pts.length; i++) if (d <= pts[i].dur) { const a = pts[i - 1], b = pts[i]; return a.tasa + (b.tasa - a.tasa) * (d - a.dur) / (b.dur - a.dur); }
      return pts[pts.length - 1].tasa;
    } };
  }
  window.BBBonosAR = { crear: crear, curvaTesoro: curvaTesoro, seriesUST: PLAZOS_UST.map(p => p[0]).join(',') };
})();
