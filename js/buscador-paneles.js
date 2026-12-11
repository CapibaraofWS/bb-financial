// Buscador de los paneles: escribís IPC, EMAE, desempleo, reservas… y te lleva al gráfico.
// Va debajo del menú de secciones (nav.pa-sub). El índice, data/buscador-paneles.json, lo arma
// scripts/buscador-paneles.mjs leyendo las páginas (verificar.mjs avisa si quedó viejo).
(function () {
  'use strict';
  const nav = document.querySelector('nav.pa-sub');
  if (!nav) return;
  const PAIS = /Estados Unidos/.test((document.querySelector('.pa-eyebrow') || {}).textContent || '') ? 'usa' : 'ar';
  const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9&%]+/g, ' ').trim();
  // El país no se busca como palabra: filtra (inflación usa → sólo Estados Unidos)
  const PAISES = { usa: 'usa', eeuu: 'usa', ee: 'usa', uu: 'usa', estados: 'usa', unidos: 'usa', norteamerica: 'usa', argentina: 'ar', argentino: 'ar', arg: 'ar' };
  const VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'en', 'y', 'o', 'que', 'por', 'con', 'un', 'una', 'al', 'a', 'como', 'cuanto', 'hoy']);
  // Palabras y siglas que la gente usa para lo mismo: si escribís una, vale cualquiera del grupo
  const GRUPOS = [
    'inflacion|ipc|precios|cpi|pce|costo de vida',
    'emae|actividad|estimador mensual',
    'pbi|pib|producto bruto|gdp|crecimiento',
    'desempleo|desocupacion|paro|unemployment',
    'empleo|trabajo|ocupados|nominas|payrolls|nonfarm',
    'salario|salarios|sueldo|sueldos|ripte|remuneraciones|wages',
    'dolar|dolares|tipo de cambio|mep|ccl|contado con liqui|blue|mayorista|a 3500',
    'brecha',
    'reservas|banco central|bcra',
    'tasa|tasas|plazo fijo|tamar|badlar|caucion|fed|fondos federales',
    'riesgo pais',
    'pobreza|indigencia|pobres',
    'canasta|cbt|cba|canasta basica',
    'exportaciones|importaciones|comercio exterior|balanza comercial|ica',
    'fiscal|deficit|superavit|resultado|gasto|recaudacion|impuestos',
    'deuda',
    'energia|petroleo|gas|vaca muerta|mineria|combustible',
    'vivienda|casas|hipotecas|alquiler|housing',
    'construccion|isac|cac|permisos',
    'industria|ipi|manufactura|fabricas',
    'confianza|icc|consumidor|consumo',
    'mayoristas|ppi|ipim',
    'expectativas|rem|encuesta',
    'dinero|base monetaria|m2|agregados|depositos|prestamos|creditos',
    'acciones|merval|s&p|sp500|nasdaq|dow|bolsa|indices',
    'materias primas|commodities|soja|oro|trigo|maiz',
    'presupuesto',
    'provincias|provincia',
    'agenda|calendario',
  ].map(g => g.split('|'));

  const caja = document.createElement('div');
  caja.className = 'bp';
  caja.innerHTML = '<label for="bp-q" class="bp-oculto">Buscar un dato en los paneles</label>' +
    '<svg class="bp-lupa" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="m20 20-4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' +
    '<input id="bp-q" type="search" autocomplete="off" spellcheck="false" placeholder="Buscá un dato: IPC, EMAE, desempleo, reservas…" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="bp-lista">' +
    '<ul id="bp-lista" role="listbox" aria-label="Resultados" hidden></ul>';
  nav.after(caja);
  const est = document.createElement('style');
  est.textContent = `.bp{position:relative;margin:0 0 1.4rem}
.bp-oculto{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.bp input{width:100%;box-sizing:border-box;background:var(--bg-card);border:1px solid var(--border);border-radius:12px;color:var(--text);font:inherit;font-size:1rem;padding:0.75rem 1rem 0.75rem 2.6rem;min-height:48px}
.bp input:focus{outline:none;border-color:var(--accent)}
.bp-lupa{position:absolute;left:0.95rem;top:15px;color:var(--text-subtle);pointer-events:none}
.bp ul{position:absolute;z-index:60;left:0;right:0;top:calc(100% + 6px);background:var(--bg-card);border:1px solid var(--border);border-radius:12px;list-style:none;margin:0;padding:0.35rem;max-height:min(60vh,430px);overflow:auto;box-shadow:0 14px 36px rgba(0,0,0,0.5)}
.bp li{padding:0.6rem 0.75rem;border-radius:8px;cursor:pointer}
.bp li[aria-selected="true"],.bp li:hover{background:var(--bg-card-hover)}
.bp li b{display:block;color:var(--text);font-weight:500;font-size:0.93rem;line-height:1.35}
.bp li span{display:block;color:var(--text-subtle);font-size:0.78rem;margin-top:0.15rem}
.bp li.bp-nada{cursor:default;color:var(--text-subtle);font-size:0.86rem}
.bp li.bp-nada:hover{background:none}
.pa-graf.bp-marca{outline:2px solid var(--accent);outline-offset:6px;border-radius:6px}`;
  document.head.appendChild(est);

  const input = caja.querySelector('input'), lista = caja.querySelector('ul');
  let datos = null, pedido = null, res = [], sel = -1;
  const cargar = () => pedido || (pedido = fetch('/data/buscador-paneles.json', { cache: 'no-cache' }).then(r => r.json()).then(j => {
    datos = j.map(x => ({ ...x, nt: ' ' + norm(x.t + ' ' + (x.k || '')), np: ' ' + norm(x.panel), nd: ' ' + norm(x.d) }));
  }).catch(() => { pedido = null; }));

  function buscar(q) {
    let pais = null;
    const palabras = norm(q).split(' ').filter(w => w.length >= 2 && !VACIAS.has(w) && !(PAISES[w] && (pais = PAISES[w])));
    if ((!palabras.length && !pais) || !datos) return [];
    const alts = palabras.map(w => {
      const s = new Set([w]);
      for (const g of GRUPOS) if (g.some(m => m === w || (w.length >= 3 && m.startsWith(w)) || (m.length >= 3 && w.startsWith(m)))) g.forEach(m => s.add(m));
      return [w, [...s]];
    });
    const out = [];
    for (const x of datos) {
      if (pais && x.pais !== pais) continue;
      let total = palabras.length ? 0 : (x.a ? 0 : 1);   // sólo el país: sus paneles
      for (const [w, a] of alts) {
        let mejor = 0;
        for (const m of a) {
          // La palabra tal cual la escribiste vale más que un sinónimo (PCE lleva a Estados Unidos, no a la inflación de acá)
          const v = (x.nt.includes(' ' + m) ? 3 : x.np.includes(' ' + m) ? 2 : x.nd.includes(' ' + m) ? 1 : 0) + (m === w ? 3 : 0);
          if (v > 3 || (v && m !== w)) mejor = Math.max(mejor, v);
        }
        if (!mejor) { total = 0; break; }
        total += mejor;
      }
      if (total) out.push({ x, p: total + (x.pais === PAIS ? 0.6 : 0) + (x.a ? 0 : 0.3) });
    }
    return out.sort((a, b) => b.p - a.p).slice(0, 8).map(o => o.x);
  }

  function pintar() {
    lista.textContent = '';
    if (!input.value.trim()) { cerrar(); return; }
    if (!res.length) {
      const li = document.createElement('li'); li.className = 'bp-nada';
      li.textContent = datos ? 'No encontramos ese dato. Probá con otra palabra: inflación, dólar, empleo, tasas…' : 'Cargando…';
      lista.appendChild(li);
    }
    res.forEach((x, i) => {
      const li = document.createElement('li'), b = document.createElement('b'), s = document.createElement('span');
      li.id = 'bp-o' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === sel));
      b.textContent = x.t;
      s.textContent = (x.pais === 'usa' ? 'Estados Unidos' : 'Argentina') + ' · ' + x.panel + (x.a ? '' : /\/panel-/.test(x.u) ? ' · el panel completo' : ' · la página completa');
      li.append(b, s);
      li.addEventListener('mousedown', ev => { ev.preventDefault(); ir(x); });
      lista.appendChild(li);
    });
    lista.hidden = false; input.setAttribute('aria-expanded', 'true');
    if (sel >= 0) { input.setAttribute('aria-activedescendant', 'bp-o' + sel); lista.children[sel]?.scrollIntoView({ block: 'nearest' }); }
    else input.removeAttribute('aria-activedescendant');
  }
  function cerrar() { lista.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); sel = -1; }

  function marcar(id) {
    const h = document.getElementById(id); if (!h) return;
    const sec = h.closest('.pa-graf') || h;
    const y = sec.getBoundingClientRect().top + window.scrollY - 90;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    sec.classList.add('bp-marca'); setTimeout(() => sec.classList.remove('bp-marca'), 2500);
  }
  function ir(x) {
    cerrar(); input.blur();
    if (location.pathname.replace(/\.html$/, '') === x.u) { if (x.a) { history.replaceState(null, '', '#' + x.a); marcar(x.a); } else window.scrollTo({ top: 0, behavior: 'smooth' }); }
    else location.href = x.u + (x.a ? '#' + x.a : '');
  }

  input.addEventListener('focus', cargar);
  input.addEventListener('input', () => { sel = -1; cargar().then(() => { res = buscar(input.value); pintar(); }); res = buscar(input.value); pintar(); });
  input.addEventListener('keydown', ev => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (!res.length) return; ev.preventDefault();
      sel = ev.key === 'ArrowDown' ? (sel + 1) % res.length : (sel <= 0 ? res.length - 1 : sel - 1); pintar();
    } else if (ev.key === 'Enter') { const x = res[sel >= 0 ? sel : 0]; if (x) { ev.preventDefault(); ir(x); } }
    else if (ev.key === 'Escape') cerrar();
  });
  input.addEventListener('blur', () => setTimeout(cerrar, 150));

  // Al llegar desde el buscador de otro panel: los gráficos de arriba cargan después y corren la página,
  // así que se vuelve a ubicar la sección cuando ya se dibujaron
  const h = decodeURIComponent(location.hash.slice(1));
  if (h && document.getElementById(h)?.closest('.pa-graf')) { setTimeout(() => marcar(h), 900); }
})();
