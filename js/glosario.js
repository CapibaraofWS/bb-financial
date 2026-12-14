// glosario.js — definiciones cortas de renta fija para los visores de bonos (AR y USA).
// Cada término tiene el mismo formato: qué es (una línea) · cómo se calcula · ejemplo.
// Uso: un elemento con data-gl="tir" recibe un botón ⓘ al cargar (BBGlosario.marcar), o BBGlosario.boton('tir')
// devuelve el HTML del botón para contenido que se arma después. El botón abre la definición al tocarlo, con
// Enter o Espacio, y al pasar el mouse en la computadora. Esc o tocar afuera la cierra.
(function () {
  'use strict';
  var G = {
    // --- Tabla de bonos en dólares
    ley: { t: 'Ley', que: 'Bajo qué tribunales se resuelve un conflicto con el bono.', como: 'Los Bonares (AL, AE) son ley argentina; los Globales (GD), ley de Nueva York. Los BOPREAL los emite el BCRA.', ej: 'AL30 y GD30 pagan lo mismo en las mismas fechas, pero el GD30 suele rendir menos porque la ley de Nueva York da más protección.' },
    vence: { t: 'Vence', que: 'Fecha del último pago del bono.', como: 'Hasta esa fecha se cuentan los pagos para calcular la TIR.', ej: 'AL30: 09/07/2030.' },
    precio: { t: 'Precio', que: 'Lo que se paga hoy por 100 dólares de valor nominal (VN) original.', como: 'Precio en dólares MEP para liquidar el día hábil siguiente. En BYMA ya incluye los intereses corridos (cotiza sucio).', ej: 'A 51,31, por cada 100 VN se pagan US$51,31.' },
    compra: { t: 'Compra (bid)', que: 'El mejor precio que hoy ofrece pagar un comprador.', como: 'Es la punta compradora de la pantalla de BYMA.', ej: 'Si vendés en el momento, es el precio que conseguís.' },
    venta: { t: 'Venta (ask)', que: 'El mejor precio al que hoy alguien ofrece vender.', como: 'Es la punta vendedora de la pantalla de BYMA.', ej: 'Si comprás en el momento, es el precio que pagás. La diferencia con la compra es un costo.' },
    variacion: { t: 'Variación', que: 'Cuánto cambió el precio contra el cierre anterior.', como: '(precio de hoy / cierre anterior − 1) × 100.', ej: 'De 50 a 51: +2%.' },
    tir: { t: 'TIR', que: 'Rendimiento anual si tenés el bono hasta el vencimiento y cobrás todo.', como: 'Es la tasa que iguala el precio con el valor de hoy de los pagos que faltan.', ej: 'Un bono que vale 80 y paga 100 dentro de un año rinde 25%.' },
    mac: { t: 'Duration de Macaulay', que: 'Plazo promedio, en años, en el que recuperás lo invertido.', como: 'Promedio de las fechas de pago, ponderado por lo que vale hoy cada pago.', ej: 'Si paga todo junto dentro de 3 años, es 3; si paga cupones antes, es menos.' },
    mod: { t: 'Duration modificada', que: 'Cuánto cambia el precio si la TIR se mueve un punto.', como: 'Duration de Macaulay / (1 + TIR).', ej: 'Con 4,4: si la TIR sube de 14% a 15%, el precio cae cerca de 4,4%.' },
    // --- Ficha del bono
    residual: { t: 'Valor residual', que: 'Capital que falta devolver, cada 100 VN originales.', como: '100 menos las amortizaciones ya pagadas.', ej: 'Si el bono ya devolvió 36 de cada 100, el residual es 64.' },
    corridos: { t: 'Intereses corridos', que: 'Interés acumulado desde el último pago que todavía no se cobró.', como: 'Residual × tasa del cupón × días desde el último pago / 360 (base 30/360), contados hasta la liquidación.', ej: 'Residual 64, cupón 0,75% y 60 días: 64 × 0,75% × 60/360 = 0,08.' },
    tecnico: { t: 'Valor técnico', que: 'Lo que valdría el bono si se cancelara hoy.', como: 'Valor residual + intereses corridos.', ej: '64 + 0,08 = 64,08.' },
    paridad: { t: 'Paridad', que: 'Qué parte de su valor técnico se paga hoy.', como: 'Precio / valor técnico × 100.', ej: 'Precio 51,31 y valor técnico 64,08: paridad 80%. Debajo de 100 cotiza bajo la par.' },
    corriente: { t: 'Rendimiento corriente', que: 'El interés de un año sobre el precio de hoy.', como: 'Residual × tasa del cupón vigente / precio.', ej: '64 × 0,75% / 51,31 = 0,94%. No cuenta la ganancia de cobrar el capital.' },
    // --- Pagos
    cupon: { t: 'Cupón', que: 'El interés que paga el bono en cada fecha.', como: 'Residual × tasa anual / pagos por año.', ej: 'Residual 100 al 6% con pagos mensuales: 0,50 por mes.' },
    amortizacion: { t: 'Amortización', que: 'La parte del capital que el bono devuelve en esa fecha.', como: 'Sale de las condiciones de emisión.', ej: 'El AL30 devuelve 8 de cada 100 VN cada seis meses.' },
    sobrePrecio: { t: 'Sobre el precio', que: 'Qué parte de lo que cuesta hoy el bono vuelve en ese pago.', como: 'Pago / precio × 100.', ej: 'Paga 4,2 y cuesta 51,31: 8,2%.' },
    // --- Pesos
    tem: { t: 'TEM', que: 'Tasa efectiva mensual: lo que rinde por mes, con interés compuesto.', como: '(pago / precio)^(30,4 / días) − 1.', ej: 'Una letra que cuesta 100 y paga 110 en 182 días rinde 1,6% por mes.' },
    tna: { t: 'TNA', que: 'Tasa nominal anual: el rendimiento del plazo llevado a un año, sin interés compuesto.', como: '(pago / precio − 1) × 365 / días.', ej: 'La misma letra: 10% × 365 / 182 = 20,1%.' },
    tea: { t: 'TEA', que: 'Tasa efectiva anual: lo que rinde en un año si se reinvierte a la misma tasa.', como: '(pago / precio)^(365 / días) − 1.', ej: 'La misma letra: 21,1%.' },
    dias: { t: 'Días', que: 'Días hasta el vencimiento.', como: 'Se cuentan desde la liquidación, el día hábil siguiente a la operación.', ej: 'Si se opera el viernes, se cuenta desde el lunes.' },
    pagoVto: { t: 'Pago al vencimiento', que: 'Lo que paga la letra al final, cada 100 VN.', como: 'Sale de las condiciones de emisión: 100 más los intereses capitalizados.', ej: 'Una BONCAP que paga 125,40 cada 100 VN.' },
    directa: { t: 'Tasa directa', que: 'Lo que rinde la letra de hoy al vencimiento, sin llevarlo a un mes ni a un año.', como: 'pago / precio − 1.', ej: 'Cuesta 100 y paga 110: 10%, sea en dos meses o en un año. Por eso solo sirve para comparar letras del mismo plazo.' },
    equilibrio: { t: 'Dólar de equilibrio', que: 'El dólar MEP al vencimiento con el que pasar a pesos y volver deja los mismos dólares.', como: 'MEP de hoy × (pago al vencimiento / precio).', ej: 'Con el MEP a $1.000 y una letra que cuesta 100 y paga 110, el equilibrio es $1.100. Si el MEP termina en $1.150, quedan menos dólares que al empezar.' },
    operado: { t: 'Operado por día', que: 'Cuánta plata se negocia por día en ese instrumento.', como: 'Mediana de los últimos días hábiles.', ej: 'Si opera poco, su precio puede no ser representativo.' },
    // --- CER y dólar linked
    real: { t: 'Tasa real', que: 'Lo que rinde por año por encima de la inflación.', como: 'El bono paga 100 ajustado por CER; la tasa sale del precio de hoy contra ese pago.', ej: '+5% real con 30% de inflación: cerca de 36,5% en pesos.' },
    fijaPlazo: { t: 'Tasa fija al mismo plazo', que: 'TEA de una LECAP o BONCAP que vence en la misma fecha.', como: 'Se interpola en la curva de tasa fija del día.', ej: 'Sirve para comparar un bono CER o dólar linked contra la tasa fija.' },
    breakeven: { t: 'Inflación implícita', que: 'La inflación que deja iguales al bono CER y a la tasa fija del mismo plazo.', como: 'La inflación por mes con la que el bono CER pagaría lo mismo que la tasa fija. Solo cuenta la inflación que todavía no se publicó.', ej: 'Si la inflación termina arriba de este número, el CER habría rendido más; si termina abajo, la tasa fija.' },
    dolarImplicito: { t: 'Dólar implícito', que: 'El dólar oficial que deja iguales a la letra dólar linked y a la tasa fija del mismo plazo.', como: 'El precio de la letra (pesos cada 100 dólares) llevado al vencimiento con la tasa fija del mismo plazo, dividido 100.', ej: 'Si al vencimiento el dólar queda arriba, la dólar linked habría rendido más.' },
    // --- Spreads
    spreadLey: { t: 'Spread de ley', que: 'Cuánto más rinde el Bonar que el Global del mismo vencimiento.', como: 'TIR del AL − TIR del GD, en puntos básicos (100 pb = 1 punto).', ej: 'AL30 al 15,6% y GD30 al 13,4%: 220 pb.' },
    spreadUST: { t: 'Spread contra el Tesoro de EE.UU.', que: 'Cuánto más rinde el bono que un bono del Tesoro de EE.UU. de la misma duration: es el riesgo país de ese bono.', como: 'TIR del Global − rendimiento del Treasury interpolado por duration modificada, pasado a tasa efectiva anual.', ej: 'Global al 13,4% y Treasury al 4,6%: unos 880 pb.' },
    // --- Bonos de EE.UU.
    yieldUSA: { t: 'Yield', que: 'Rendimiento de mercado de un bono del Tesoro de EE.UU. a ese plazo.', como: 'Lo publica FRED (serie DGS). Convención semestral: la tasa de seis meses × 2.', ej: '4,92% a 10 años.' },
    plazo: { t: 'Plazo', que: 'Años hasta el vencimiento.', como: 'Los T-Bills duran menos de un año; las T-Notes, de 2 a 10; los T-Bonds, 20 o 30.', ej: 'T-Note 10Y: 10 años.' },
    modUSA: { t: 'Duration modificada', que: 'Cuánto cambia el precio si el rendimiento se mueve un punto.', como: 'Duration de Macaulay / (1 + y/2), por la convención semestral de los Treasuries.', ej: '10 años al 4,92%: 7,8. Si el rendimiento sube 1 punto, el precio cae cerca de 7,8%.' },
    vidaProm: { t: 'Vida promedio', que: 'En cuántos años, en promedio, vuelve el capital que falta.', como: 'Promedio de las fechas de amortización, ponderado por cada cuota de capital.', ej: 'Un bono que devuelve todo dentro de 3 años: 3 años. Si devuelve en cuotas, es menos que el plazo hasta el vencimiento.' },
    aguanta: { t: 'Cuánto aguanta', que: 'Cuántos puntos puede subir la TIR en un año antes de que se pierda plata.', como: 'Lo cobrado en el año (sin reinvertir) más el precio de venta dentro de un año, igualado a lo que se paga hoy.', ej: 'Con 10 puntos: si la TIR pasa de 15% a menos de 25% en un año, no se pierde; si pasa de 25%, sí. Sin comisiones.' },
    convexidad: { t: 'Convexidad', que: 'Corrige a la duration cuando la tasa se mueve mucho.', como: 'Mide la curvatura de la relación entre precio y tasa.', ej: 'Por la convexidad, si la tasa sube 1 punto el precio cae un poco menos de lo que dice la duration.' },
    dp100: { t: 'Cambio de precio si el yield sube 100 pb', que: 'Cuánto cambiaría el precio si el rendimiento sube 1 punto.', como: '−duration modificada × 1% + ½ × convexidad × (1%)².', ej: '10 años: cerca de −7,5%.' },
    tips: { t: 'TIPS', que: 'Bonos del Tesoro de EE.UU. ajustados por inflación.', como: 'El capital sigue al índice de precios (CPI); el rendimiento que se ve es real.', ej: '2% en un TIPS: inflación más 2%.' },
    breakevenUSA: { t: 'Breakeven de inflación', que: 'La inflación que descuenta el mercado en EE.UU.', como: 'Rendimiento del Treasury − rendimiento del TIPS del mismo plazo.', ej: 'Treasury 4,5% y TIPS 2,2%: 2,3% de inflación por año.' },
    pendiente: { t: 'Pendiente de la curva', que: 'Diferencia entre la tasa larga y la corta.', como: 'Tasa a 10 años − tasa a 2 años (o a 3 meses), en puntos básicos.', ej: '+15 pb: curva casi plana. Si es negativa, la curva está invertida.' },
    oas: { t: 'OAS', que: 'Cuánto más rinden los bonos de empresas que los del Tesoro.', como: 'Spread ajustado por opciones que publica ICE BofA, en puntos básicos.', ej: '95 pb: las empresas de grado de inversión pagan 0,95 puntos más que el Tesoro.' },
  };

  var css = '.gl-i{position:relative;display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;margin-left:0.3rem;padding:0;border:1px solid currentColor;border-radius:50%;background:none;color:var(--text-subtle);font:italic 700 0.6rem/1 Georgia,serif;letter-spacing:0;text-transform:none;cursor:help;vertical-align:1px;opacity:0.8}' +
    // La "i" va por CSS: así no se mete en el texto del encabezado (las tablas en tarjetas del celular lo usan de rótulo)
    '.gl-i::before{content:"i"}.gl-i::after{content:"";position:absolute;inset:-9px}' +
    '.gl-i:hover,.gl-i[aria-expanded="true"]{color:var(--accent);opacity:1}' +
    '.gl-i:focus-visible{outline:2px solid var(--accent);outline-offset:2px}' +
    '#gl-pop{position:absolute;z-index:1000;max-width:300px;background:var(--bg-card);border:1px solid var(--border);border-radius:10px;padding:0.7rem 0.85rem;box-shadow:0 10px 28px rgba(0,0,0,0.5);font:400 0.8rem/1.5 var(--font-body);color:var(--text-muted);text-align:left;white-space:normal;letter-spacing:0;text-transform:none}' +
    '#gl-pop[hidden]{display:none}#gl-pop strong{color:var(--text)}#gl-pop p{margin:0 0 0.35rem}#gl-pop p:last-child{margin:0}#gl-pop .gl-ej{color:var(--text-subtle)}';

  var pop = null, actual = null, porHover = false;

  function boton(clave) {
    var d = G[clave]; if (!d) return '';
    return '<button type="button" class="gl-i" data-gl="' + clave + '" aria-label="Qué es: ' + d.t + '" aria-expanded="false" aria-controls="gl-pop"></button>';
  }
  function texto(clave) { var d = G[clave]; return d ? d.t + ': ' + d.que + ' ' + d.como + ' Ejemplo: ' + d.ej : ''; }

  function preparar() {
    if (pop) return;
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    pop = document.createElement('div'); pop.id = 'gl-pop'; pop.setAttribute('role', 'tooltip'); pop.hidden = true; document.body.appendChild(pop);
  }
  function linea(txt, clase) { var p = document.createElement('p'); if (clase) p.className = clase; p.textContent = txt; return p; }
  function abrir(btn, hover) {
    var d = G[btn.dataset.gl]; if (!d) return;
    preparar(); cerrar();
    pop.textContent = '';
    var p1 = document.createElement('p'), b = document.createElement('strong'); b.textContent = d.t; p1.append(b, ' — ' + d.que);
    pop.append(p1, linea(d.como), linea('Ejemplo: ' + d.ej, 'gl-ej'));
    pop.hidden = false; actual = btn; porHover = !!hover;
    btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-describedby', 'gl-pop');
    var r = btn.getBoundingClientRect(), ancho = Math.min(300, innerWidth - 16);
    pop.style.maxWidth = ancho + 'px';
    var izq = r.left + r.width / 2 - pop.offsetWidth / 2;
    izq = Math.max(8, Math.min(izq, innerWidth - pop.offsetWidth - 8));
    var arriba = r.bottom + 8;
    if (arriba + pop.offsetHeight > innerHeight - 8 && r.top - pop.offsetHeight - 8 > 0) arriba = r.top - pop.offsetHeight - 8;
    pop.style.left = (izq + scrollX) + 'px'; pop.style.top = (arriba + scrollY) + 'px';
  }
  function cerrar() {
    if (!actual) return;
    actual.setAttribute('aria-expanded', 'false'); actual.removeAttribute('aria-describedby');
    pop.hidden = true; actual = null; porHover = false;
  }

  // Agrega el botón a cada elemento con data-gl que todavía no lo tenga
  function marcar(raiz) {
    preparar();   // los estilos tienen que estar antes de que se vea el primer botón
    (raiz || document).querySelectorAll('[data-gl]:not(.gl-i)').forEach(function (el) {
      if (el.querySelector('.gl-i')) return;
      el.insertAdjacentHTML('beforeend', boton(el.dataset.gl));
    });
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('.gl-i');
    if (btn) { e.preventDefault(); if (actual === btn && !porHover) cerrar(); else abrir(btn, false); return; }
    if (actual && !(pop && pop.contains(e.target))) cerrar();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && actual) { var b = actual; cerrar(); b.focus(); } });
  var conMouse = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;
  if (conMouse) {
    document.addEventListener('mouseover', function (e) { var btn = e.target.closest && e.target.closest('.gl-i'); if (btn && actual !== btn) abrir(btn, true); });
    document.addEventListener('mouseout', function (e) { var btn = e.target.closest && e.target.closest('.gl-i'); if (btn && actual === btn && porHover) cerrar(); });
  }
  addEventListener('resize', cerrar);
  // Si se desliza una tabla, el botón se mueve: se cierra
  document.addEventListener('scroll', function (e) { if (e.target !== document && actual) cerrar(); }, true);

  window.BBGlosario = { G: G, boton: boton, texto: texto, marcar: marcar };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { marcar(); }); else marcar();
})();
