/* Finanzas, Resumen: un periodo cualquiera y, si se pide, otro cualquiera al lado.
   Los días son ficticios: cuatro semanas fijas (las que ya salen en otras páginas) y el resto calculado, siempre igual. */
const SALE = FIN.salidas.map((x) => x.n), HOY_ISO = '2026-12-20', DESDE_ISO = '2025-01-01', DIA_MS = 864e5;
const fe = (iso) => new Date(iso + 'T00:00:00Z'), iso = (d) => d.toISOString().slice(0, 10), mas = (f, n) => iso(new Date(+fe(f) + n * DIA_MS));
const cuantosD = (a, b) => Math.round((fe(b) - fe(a)) / DIA_MS) + 1;
const nMes = (f) => ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][fe(f).getUTCMonth()], nDia = (f) => ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'][fe(f).getUTCDay()];
const rango = (a, b) => { const y = (f) => f.slice(0, 4), an = (f) => (y(a) !== y(b) || y(f) !== '2026' ? ' ' + y(f) : ''), d = (f) => +f.slice(8);
  return a === b ? `${d(a)} ${nMes(a)}${an(a)}` : `${d(a)}${a.slice(0, 7) === b.slice(0, 7) ? '' : ' ' + nMes(a) + (y(a) === y(b) ? '' : an(a))} al ${d(b)} ${nMes(b)}${an(b)}`; };

const DIAS = {};
{
  const fijas = {
    '2026-12-14': [[5910000, 2810000, 902000, 350000], [19100, 19900, 21500, 23200, 30800, 35600, 25700].map((x) => x * 100)],
    '2026-12-07': [FIN.salidas.map((x) => x.v), FIN.dias.map((d) => d.v), FIN.dias.map((d) => d.v - d.g)],
    '2026-11-30': [[5840000, 2450000, 890000, 340000], [18200, 18900, 20300, 25100, 27000, 33400, 24400].map((x) => x * 100)],
    '2026-11-23': [[5970000, 2590000, 870000, 350000], [18600, 19400, 20800, 23100, 30200, 34900, 24900].map((x) => x * 100)],
    '2025-12-08': [[5230000, 2380000, 890000, 270000], [16100, 17000, 18200, 20300, 26400, 31000, 22200].map((x) => x * 100)],
  };
  const TICKET = [27800, 28400, 29500, 30000, 31800, 32600, 31700]; // entre semana se gasta menos por cuenta
  const azar = (i) => { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x); }, cent = (v) => Math.round(v / 10000) * 10000;
  for (let lun = '2024-12-30', s = 0; lun <= HOY_ISO; lun = mas(lun, 7), s++) {
    const g = 0.8 + 0.18 * (s / 102), vs = fijas[lun]?.[1] || [182, 189, 203, 226, 295, 334, 244].map((x, k) => Math.round(x * g * (0.93 + 0.14 * azar(s * 7 + k))) * 10000), V = suma(vs, (x) => x);
    const sal = fijas[lun]?.[0] || [cent(V * (0.335 + 0.03 * azar(s + 900))), cent(2550000 * g * (0.96 + 0.1 * azar(s + 700))), cent(805000 + 180000 * azar(s + 500)), cent(V * 0.0204)], S = suma(sal, (x) => x);
    const van = [0, 0, 0, 0]; let salen = 0;
    vs.forEach((v, k) => {
      const c = fijas[lun]?.[2]?.[k] ?? (k === 6 ? S - salen : Math.round((S * v) / V)); salen += c;
      const p = k === 6 ? sal.map((x, i) => x - van[i]) : sal.map((x) => Math.round((c * x) / S));
      if (k < 6) p[0] += c - suma(p, (x) => x);
      p.forEach((x, i) => { van[i] += x; });
      const f = mas(lun, k); if (f >= DESDE_ISO) DIAS[f] = { v, sal: p, u: lun === '2026-12-07' ? REP.dia[2][k][1] : Math.round(v / (TICKET[k] * (.97 + azar(fe(f) / DIA_MS) * .06) * (f < '2026' ? .94 : 1))) };
    });
  }
}
/* Todo lo que se sabe de un periodo. Sin historial completo no hay cifras a medias: hay = false. */
const per = (del, al) => { const n = cuantosD(del, al), fs = Array.from({ length: n }, (_, k) => mas(del, k)), hay = fs.every((f) => DIAS[f]), ds = hay ? fs.map((f) => DIAS[f]) : [];
  const v = suma(ds, (d) => d.v), sal = SALE.map((_, i) => suma(ds, (d) => d.sal[i])), salen = suma(sal, (x) => x);
  return { del, al, n, hay, t: rango(del, al), v, sal, salen, g: v - salen, u: suma(ds, (d) => d.u), tp: Math.round(v / (suma(ds, (d) => d.u) || 1)) }; };
{ const x = per('2026-12-07', '2026-12-13'), y = per('2026-11-30', '2026-12-06');
  console.assert(x.v === FIN.ventas && x.g === FIN.ganancia && FIN.salidas.every((s, i) => s.v === x.sal[i]) && y.g === 7210000 && y.sal[1] === NOMINA[1][1], 'periodos');
  console.assert(Object.values(DIAS).every((d) => d.sal.every((c) => c > 0) && d.v > suma(d.sal, (c) => c)), 'días'); }

/* ---- con qué se compara ---- */
const finMes = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const meses = (f, n, ult) => { const d = fe(f), y = d.getUTCFullYear(), m = d.getUTCMonth() - n, b = new Date(Date.UTC(y, m, 1)), tope = finMes(b.getUTCFullYear(), b.getUTCMonth()), esFin = d.getUTCDate() === finMes(y, d.getUTCMonth()); b.setUTCDate(ult && esFin ? tope : Math.min(d.getUTCDate(), tope)); return iso(b); };
/* Un periodo que empieza el día 1 se compara por fecha (1 al 20 de noviembre). Los demás se recorren semanas completas: sábado contra sábado. */
const deMes = (a, b) => a.endsWith('-01') && cuantosD(a, b) > 7;
const anterior = (a, b) => { const m = (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + +b.slice(5, 7) - +a.slice(5, 7) + 1, s = Math.ceil(cuantosD(a, b) / 7) * 7; return deMes(a, b) ? [meses(a, m), meses(b, m, 1)] : [mas(a, -s), mas(b, -s)]; };
const hace1 = (a, b) => (deMes(a, b) || cuantosD(a, b) > 98 ? [meses(a, 12), meses(b, 12, 1)] : [mas(a, -364), mas(b, -364)]);
Object.assign(UI, { per: ['2026-12-07', '2026-12-13'], comp: '', con: null });
const fechasCon = () => (UI.comp === 'fechas' ? UI.con : UI.comp === 'anio' ? hace1(...UI.per) : anterior(...UI.per));
const PA = () => per(...UI.per), PB = () => (UI.comp ? per(...fechasCon()) : null);
/* Meses completos se comparan por total aunque uno tenga 30 días y otro 31. Si no duran lo mismo, la diferencia es por día: por total, el más largo siempre ganaría. */
const completos = (p) => (p.del.endsWith('-01') && mas(p.al, 1).endsWith('-01') ? (+p.al.slice(0, 4) - +p.del.slice(0, 4)) * 12 + +p.al.slice(5, 7) - +p.del.slice(5, 7) + 1 : 0);
const igual = (a, b) => a.n === b.n || (completos(a) > 0 && completos(a) === completos(b));
const difV = (x, a, y, b) => Math.round(igual(a, b) ? x - y : x / a.n - y / b.n);
const difT = (d, a, b) => (d ? mm(d) + (igual(a, b) ? '' : ' por día') : 'Igual');
const colG = (v) => (v < 0 ? 'mal' : v > 0 ? 'bien' : '');

/* ---- la gráfica: por día, por semana o por mes, según lo que dure ---- */
const unidad = (n) => (n <= 14 ? 'día' : n <= 98 ? 'semana' : 'mes');
const trozos = (p, u) => { const xs = []; if (!p.hay) return xs; for (let a = p.del; a <= p.al;) { let b = u === 'día' ? a : u === 'semana' ? mas(a, 6) : meses(a.slice(0, 8) + String(finMes(+a.slice(0, 4), +a.slice(5, 7) - 1)), 0); if (b > p.al) b = p.al; xs.push(Object.assign(per(a, b), { eti: u === 'día' ? `${nDia(a)} ${+a.slice(8)}` : u === 'semana' ? (cuantosD(a, b) < 7 && xs.length ? rango(a, b).replace(' al ', '–').replace(/ \d{4}$/, '') : `${+a.slice(8)} ${nMes(a)}`) : cuantosD(a, b) < finMes(+a.slice(0, 4), +a.slice(5, 7) - 1) ? `${+a.slice(8)}–${+b.slice(8)} ${nMes(a)}` : nMes(a) })); a = mas(b, 1); } return xs; };
const serie = () => { const a = PA(), b = PB(), u = unidad(Math.max(a.n, b?.hay ? b.n : 0)); return { a, b, u, xa: trozos(a, u), xb: b ? trozos(b, u) : [] }; };
{ const p = (...x) => per(...x); console.assert(igual(p('2026-11-01', '2026-11-30'), p('2026-10-01', '2026-10-31')) && !igual(p('2026-11-01', '2026-11-30'), p('2026-10-01', '2026-10-29')) && anterior('2026-11-01', '2026-11-30').join() === '2026-10-01,2026-10-31' && suma(trozos(p('2026-01-01', '2026-12-20'), 'mes'), (x) => x.v) === p('2026-01-01', '2026-12-20').v, 'comparar'); }
/* El dibujo se estira con la hoja; los puntos y las cifras van en HTML para no deformarse. Se anima al cargar y al cambiar de fechas, no en cada repintado. */
const nEnt = (n) => n.toLocaleString('es-MX');
/* sers: una o dos líneas, [dato, nombre, formato]. Con una sola, si caben, todas las cifras quedan a la vista. */
const grafica1 = ({ a, b, u, xa, xb }, sers = [['v', 'Ventas', p0], ['g', 'Utilidad', p0]]) => { const [c1, n1, f1] = sers[0], c2 = sers[1]?.[0], N = Math.max(xa.length, xb.length), mx = Math.max(...[...xa, ...xb].map((x) => x[c1])), y = (v) => (v / mx) * 84, kt = (c) => xa.reduce((m, x, k) => (x[c] > xa[m][c] ? k : m), 0);
  const vis = (UI.graf ||= {})[c1] || {}, carga = vis.a !== a.t, nueva = !carga && vis.b !== b?.t; UI.graf[c1] = { a: a.t, b: b?.t }; const paso = Math.ceil(N / 7);
  const ruta = (vs) => vs.map((v, k) => { const x = k * 100 + 50, h = 100 - y(v); return k ? `C${x - 50},${100 - y(vs[k - 1])} ${x - 50},${h} ${x},${h}` : `M${x},${h}`; }).join('');
  const V = ruta(xa.map((x) => x[c1])), G = c2 && ruta(xa.map((x) => x[c2])), svg = (t, cl) => `<svg class="${cl}" viewBox="0 0 ${N * 100} 100" preserveAspectRatio="none" aria-hidden="true">${t}</svg>`, fin = `L${xa.length * 100 - 50},100L50,100Z`, km = sers.map(([c]) => kt(c));
  const deg = (id, col, op) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(${col})" stop-opacity="${op}"/><stop offset="1" style="stop-color:var(${col})" stop-opacity="0"/></linearGradient>`;
  const pto = (x, k) => sers.map(([c, n, f], i) => { const cl = 'vg'[i], s = `style="bottom:${y(x[c])}%"`, m = km[i], kn = m ? 0 : xa.length - 1; return `<i class="pt ${cl}" ${s}></i><b class="${cl} ${k === m || (!c2 && N <= 7) ? 'fijo' : ''}" ${s}>${f(x[c])}</b>${c2 && k === kn && xa.length > 1 ? `<em class="${cl}" ${s}>${n}</em>` : ''}`; }).join('');
  return `<div class="gl ${carga ? 'carga' : ''} ${N > 7 ? 'muchos' : ''} ${N > 9 && u !== 'mes' ? 'denso' : ''}" style="--n:${N}">${svg(`<defs>${deg('gr-' + c1, '--ventas', '.13')}${c2 ? deg('gr-' + c2, '--ganan', '.26') : ''}</defs><path d="${V}${fin}" fill="url(#gr-${c1})"/>${c2 ? `<path d="${G}${fin}" fill="url(#gr-${c2})"/>` : ''}<path class="v" d="${V}"/>${c2 ? `<path class="g" d="${G}"/>` : ''}`, 'lin')}${xb.length ? svg(`<path class="p" d="${ruta(xb.map((x) => x[c1]))}"/>`, nueva ? 'lin nueva' : 'lin') : ''}
    <div class="gd">${xa.map((x, k) => `<button type="button" ${abre('dia:' + k)} class="${k ? (k === N - 1 ? 'ult' : '') : 'pri'} ${k % paso ? 'ral' : ''}" style="--k:${(k * 7) / N}" aria-label="${x.n === 1 ? nDia(x.del) + ' ' : ''}${x.t}: ${sers.map(([c, n, f]) => n.toLowerCase() + ' ' + f(x[c])).join(', ')}${xb[k] ? `. ${n1}, ${xb[k].t}: ${f1(xb[k][c1])}` : ''}"><span class="ej">${pto(x, k)}</span><span class="et">${x.eti}</span></button>`).join('')}</div></div>`; };

/* ---- las fechas van a la vista, arriba de todo lo que cambian ---- */
const ATAJOS = [['Hoy', HOY_ISO, HOY_ISO], ['Semana pasada', '2026-12-14', '2026-12-20'], ['Este mes', '2026-12-01', '2026-12-20'], ['Mes pasado', '2026-11-01', '2026-11-30'], ['Este año', '2026-01-01', '2026-12-20']];
const CONTRA = [['Periodo anterior', 'ant'], ['Año pasado', 'anio']];
const valores = () => { const [d, h] = UI.per, [cd, ch] = UI.comp ? fechasCon() : ['', '']; return { a: ATAJOS.findIndex((x) => x[1] === d && x[2] === h), 'a-del': d, 'a-al': h, b: UI.comp, 'b-del': cd, 'b-al': ch }; };
const notaF = () => { const a = PA(), b = PB(); return !b || (b.hay && igual(a, b)) ? '' : b.hay ? `${a.n} contra ${b.n} días` : `Sin datos del ${b.t}`; };
const barraF = (conC = true) => { const v = valores(), con = conC && UI.comp, sel = (k, l, ops, otro) => `<label class="campo busq"><span>${l}</span><select data-f="${k}">${ops.map(([t, x]) => `<option value="${x}" ${String(x) === String(v[k]) ? 'selected' : ''}>${t}</option>`).join('')}<option value="${otro}" ${String(v[k]) === otro ? 'selected' : ''}>Elegir fechas</option></select></label>`;
  const fs = (k, l) => `<span class="rf"><label class="campo busq"><span>${l} desde</span><input type="date" data-f="${k}-del" value="${v[k + '-del']}" min="${k === 'a' ? DESDE_ISO : '2024-01-01'}" max="${HOY_ISO}" required></label>al<label class="campo busq"><span>${l} hasta</span><input type="date" data-f="${k}-al" value="${v[k + '-al']}" min="${k === 'a' ? DESDE_ISO : '2024-01-01'}" max="${HOY_ISO}" required></label></span>`;
  return `<div class="fechas ${con ? 'con' : ''}" role="group" aria-label="Fechas">${sel('a', 'Periodo', ATAJOS.map((x, k) => [x[0], k]), '-1')}${fs('a', 'Periodo')}${con ? `<i>contra</i>${sel('b', 'Comparar con', CONTRA, 'fechas')}${fs('b', 'Comparar')}` : ''}${!conC ? '' : b1(UI.comp ? ic('x', 18) + '<span>Quitar</span>' : 'Comparar', 'cmp', `type="button" data-acc="compara"${UI.comp ? ' aria-label="Quitar comparación" title="Quitar comparación"' : ''}`)}<p role="status">${conC ? notaF() : ''}</p></div>`; };
/* Al cambiar una fecha solo se repinta lo de abajo: la fila se queda como está, para no cortar a quien teclea. */
document.addEventListener('change', (e) => {
  const k = e.target.dataset.f; if (!k) return;
  const fila = e.target.closest('.fechas'), en = (n) => fila.querySelector(`[data-f="${n}"]`), av = fila.querySelector('p');
  if (k === 'a') { const x = ATAJOS[e.target.value]; if (!x) { en('a-del').focus(); return; } UI.per = [x[1], x[2]]; }
  else if (k === 'b') { if (e.target.value === 'fechas') { UI.con = fechasCon(); en('b-del').focus(); } UI.comp = e.target.value; }
  else {
    if (!e.target.checkValidity()) { av.textContent = e.target.value ? `Elige una fecha del ${rango(e.target.min, e.target.max)}` : ''; return; }
    const l = k[0], del = en(l + '-del').value, antes = l === 'a' ? UI.per : fechasCon(); let al = en(l + '-al').value;
    if (!del || !al) return;
    if (del > al && k.endsWith('del')) { al = mas(del, cuantosD(...antes) - 1); if (al > HOY_ISO) al = HOY_ISO; }
    if (del > al) { av.textContent = 'La fecha final debe ser después de la inicial'; return; }
    if (l === 'a') UI.per = [del, al]; else { UI.con = [del, al]; UI.comp = 'fechas'; }
  }
  Object.entries(valores()).forEach(([n, v]) => { const c = en(n); if (c && c.value !== String(v)) c.value = v; });
  av.textContent = notaF();
  const t = document.createElement('template'); t.innerHTML = PAGS[document.querySelector('.hoja1') ? 'reportes' : 'finanzas'](); document.querySelector('.tab1,.hoja1').replaceWith(t.content.querySelector('.tab1,.hoja1'));
});
/* Comparar se despliega: el botón corre hasta su lugar y las opciones salen detrás de él. Al quitar, el mismo camino de regreso. */
const quieto = () => matchMedia('(prefers-reduced-motion: reduce)').matches, SUAVE = 'cubic-bezier(.32,.72,0,1)';
const piezasC = () => { const f = document.querySelector('.fechas'), b = f.querySelector('.cmp'); return { f, b, ops: [...f.children].slice(2).filter((x) => x !== b && x.tagName !== 'P'), ant: [...document.querySelectorAll('dd.ant')] }; };
const alto = (el) => { const c = getComputedStyle(el); return { height: c.height, marginTop: c.marginTop, opacity: 1 }; }, CERO = { height: 0, marginTop: 0, opacity: 0 };
const enTel = () => innerWidth <= 900;
ACC.compara = () => {
  if (UI.comp) { UI.comp = ''; return; }
  const v = piezasC(), h0 = v.f.offsetHeight, x0 = v.b.getBoundingClientRect().left;
  UI.comp = 'ant';
  if (quieto()) return;
  queueMicrotask(() => { const { f, b, ops, ant } = piezasC(), t = { duration: 420, easing: SUAVE, fill: 'backwards' }, tel = enTel();
    if (f.offsetHeight !== h0) f.animate([{ height: h0 + 'px', overflow: 'clip' }, { height: f.offsetHeight + 'px', overflow: 'clip' }], t);
    if (tel) ops.push(b); else b.animate([{ transform: `translateX(${x0 - b.getBoundingClientRect().left}px)` }, { transform: 'none' }], { ...t, duration: 460, easing: 'cubic-bezier(.45,0,.2,1)' });
    ops.forEach((x, k) => x.animate([{ opacity: 0, transform: tel ? 'translateY(-16px)' : 'translateX(-28px)' }, { opacity: 1, transform: 'none' }], { ...t, duration: 300, delay: 30 + k * 65 }));
    ant.forEach((x) => { x.style.overflow = 'clip'; x.animate([CERO, alto(x)], t); });
  });
};
document.addEventListener('click', (e) => {
  const q = e.target.closest('.fechas.con .cmp'); if (!q || quieto()) return;
  e.stopPropagation();
  const { f, b, ops, ant } = piezasC(), tel = enTel(); if (f.dataset.sale) return; f.dataset.sale = 1;
  const t = { duration: 260, easing: SUAVE, fill: 'forwards' }, h1 = f.offsetHeight, x1 = b.getBoundingClientRect().left, x0 = ops[0].getBoundingClientRect().left;
  const todo = [...ops, b, f.querySelector('p')]; todo.forEach((x) => { x.style.display = 'none'; }); const h0 = f.offsetHeight; todo.forEach((x) => { x.style.display = ''; });
  if (tel) ops.push(b);
  const as = [...ops].reverse().map((x, k) => x.animate([{ opacity: 1 }, { opacity: 0, transform: tel ? 'translateY(-16px)' : 'translateX(-28px)' }], { ...t, duration: 180, delay: k * 30 }));
  if (!tel) as.push(b.animate([{ transform: 'none' }, { transform: `translateX(${x0 - x1}px)` }], t));
  if (h1 !== h0) as.push(f.animate([{ height: h1 + 'px', overflow: 'clip' }, { height: h0 + 'px', overflow: 'clip' }], t));
  ant.forEach((x) => { x.style.overflow = 'clip'; as.push(x.animate([alto(x), CERO], t)); });
  document.querySelectorAll(':is(.tab1,.hoja1) :is(.an,.ray,.ley,.lin:has(.p))').forEach((x) => as.push(x.animate([{ opacity: 1 }, { opacity: 0 }], t)));
  Promise.all(as.map((a) => a.finished)).then(() => { UI.comp = ''; pintar(); document.querySelector('.fechas .cmp').focus({ preventScroll: true }); }, () => {});
}, true);
/* Costos y gastos en dona. El anillo completo es la suma de los cuatro, y los porcentajes enteros suman 100. */
const DONA = D === 3;
const enCien = (xs) => { const t = suma(xs, (x) => x) || 1, r = xs.map((x) => (x / t) * 100), e = r.map(Math.floor), f = Math.round(suma(r, (x) => x)) - suma(e, (x) => x);
  [...r.keys()].sort((i, j) => r[j] - e[j] - (r[i] - e[i])).slice(0, f).forEach((i) => e[i]++); return e; };
console.assert(suma(enCien([62800, 27700, 9900, 3700]), (x) => x) === 100, 'dona suma 100');
const dona = (a) => { const t = suma(a.sal, (x) => x), nueva = UI.dona !== a.t; UI.dona = a.t; let ini = 0;
  return `<div class="dona ${nueva ? 'gira' : ''}"><svg viewBox="0 0 120 120" aria-hidden="true">${a.sal.map((v, k) => { const w = t ? (v / t) * 100 : 0, h = `<circle class="s${k}" cx="60" cy="60" r="49" pathLength="100" stroke-dasharray="${Math.max(w - .8, 0)} 100" stroke-dashoffset="${-ini}" style="--k:${k}"/>`; ini += w; return h; }).join('')}</svg><p><span>Total</span><b ${p0(t).length > 8 ? 'class="lar"' : ''}>${p0(t)}</b></p></div>`; };
PAGS.finanzas = () => { const S = serie(), { a, b, u } = S, c = b?.hay ? b : null, eq = (k) => c && (igual(a, c) ? c.sal[k] : (c.sal[k] / c.n) * a.n), ms = Math.max(...a.sal, ...(c ? SALE.map((_, k) => eq(k)) : []));
  const pto = (x) => Math.round((x.g / x.v) * 100), dm = c && pto(a) - pto(c), de = (x, y) => difV(x, a, y, c), tx = (x, y) => difT(de(x, y), a, c), parte = (v) => Math.round((v / a.v) * 100) + '%';
  const cifs = [['Utilidad', p0(a.g), c && [p0(c.g), tx(a.g, c.g), colG(de(a.g, c.g))]], ['Ventas', p0(a.v), c && [p0(c.v), tx(a.v, c.v)]], ['Costos y gastos', p0(a.salen), c && [p0(c.salen), tx(a.salen, c.salen)]], ['Margen', pto(a) + '%', c && [pto(c) + '%', dm ? `${dm > 0 ? '+' : '−'}${Math.abs(dm)} ${Math.abs(dm) === 1 ? 'punto' : 'puntos'}` : 'Igual']]];
  return pagD('Finanzas', cab('Finanzas', sucursal() + b1(ic('mas1') + 'Nuevo gasto', 'neg', abre('gasto'))) + sub(FIN1, 'Resumen') + barraF() + `<div class="tab1">
    <article class="papel kpis ${a.v >= 1e8 ? 'lar' : ''}"><dl>${cifs.map(([t, x, p]) => `<div><dt>${t}</dt><dd>${t === 'Utilidad' ? `<button type="button" ${abre('ganancia')} aria-label="Utilidad ${x}, ver la cuenta">${x}${ic('der', 26)}</button>` : x}</dd>${p ? `<dd class="ant"><span>Contra ${p[0]}</span><b class="${p[2] || ''}">${p[1]}</b></dd>` : ''}</div>`).join('')}</dl></article>
    <article class="papel"><header><h2>Ventas y utilidad por ${u}</h2>${c ? `<p class="ley"><span><i></i>Ventas, ${c.t}</span></p>` : ''}</header>${grafica1(S)}</article>
    <article class="papel"><header><h2>Costos y gastos</h2></header>${DONA ? dona(a) : ''}<ul class="cg ${DONA ? 'cd' : ''}">${SALE.map((n, k) => `<li><button type="button" ${abre('salida:' + k)}><span>${n}</span><b>${p0(a.sal[k])}</b><i class="bv s${k}" aria-hidden="true" style="--w:${a.sal[k] / ms}">${c ? `<i class="ray" style="left:${(eq(k) / ms) * 100}%"></i>` : ''}</i><small>${DONA ? enCien(a.sal)[k] + '% del total' : parte(a.sal[k]) + ' de ventas'}</small>${c ? `<small class="an">Contra ${p0(c.sal[k])}<b>${tx(a.sal[k], c.sal[k])}</b></small>` : ''}</button></li>`).join('')}</ul></article></div>`); };

/* ===== Reportes: arriba qué periodo; dentro de la hoja, cómo se agrupan sus ventas ===== */
/* Reparte un total con las proporciones de la semana conocida; el último renglón cuadra la suma. */
const reparte = (xs, tot, paso = 1) => { const S = suma(xs, (x) => x); let va = 0, van = 0; return xs.map((x) => { va += x; const y = Math.round((tot * va) / S / paso) * paso, r = y - van; van = y; return r; }); };
const cortesP = () => { const p = PA(); return p.del === '2026-12-07' && p.al === '2026-12-13' ? CORTES : Array.from({ length: p.n }, (_, k) => { const f = mas(p.del, k), b = CORTES[cuantosD('2026-12-07', f) - 1], v = DIAS[f].v; if (b) return { ...b, id: k };
  const ef = Math.round((v * 0.42) / 10000) * 10000, d = +f.slice(8), dif = d % 9 === 4 ? -3000 : d % 13 === 6 ? 2000 : 0; return { id: k, f: `${nDia(f)} ${d} ${nMes(f)}`, q: k % 3 === 2 ? 'Ana' : 'Beto', v, fondo: 100000, ef, esp: 100000 + ef, dif, cont: 100000 + ef + dif }; }); };
const filasR = (k, p) => {
  if (k === 'dia') { const u = unidad(p.n); return trozos(p, u).map((x) => [u === 'semana' ? x.t : x.eti, x.u, x.v]); }
  const xs = REP[k][2], us = reparte(xs.map((x) => x[1]), p.u);
  if (k === 'platillo') { const ps = COSTOS.map((c) => { const n = Math.floor((c.u * p.v) / FIN.ventas); return [c.n, n, n * c.p]; }).sort((a, b) => b[2] - a[2]); return [...ps, ['Otros platillos', Math.floor((121 * p.v) / FIN.ventas), p.v - suma(ps, (x) => x[2])]]; }
  if (k === 'forma') { const ef = suma(cortesP(), (c) => c.ef), [t, r] = reparte([xs[0][2], xs[2][2]], p.v - ef); return [t, ef, r].map((v, i) => [xs[i][0], us[i], v]); }
  const vs = reparte(xs.map((x) => x[2]), p.v, 10000); return xs.map((x, i) => [x[0], us[i], vs[i]]);
};
/* Lo de arriba y sus dos gráficas: cuántas cuentas hubo y de cuánto fue cada una. */
const resumenR = () => { const S = serie(), { a, b } = S, c = b?.hay ? b : null, dt = c && a.tp - c.tp, du = c && difV(a.u, a, c.u, c), sig = (d, f) => (d ? (d > 0 ? '+' : '−') + f(Math.abs(d)) : 'Igual');
  const cifs = [['Ventas', pesos(a.v), c && pesos(c.v), c && difT(difV(a.v, a, c.v, c), a, c)], ['Cuentas', nEnt(a.u), c && nEnt(c.u), c && sig(du, nEnt) + (du && !igual(a, c) ? ' por día' : '')], ['Ticket promedio', pesos(a.tp), c && pesos(c.tp), c && sig(dt, pesos)]];
  const una = (cl, k, n, f) => `<article class="papel una ${cl}"><header><h2>${n}</h2>${c ? `<p class="ley"><span><i></i>${c.t}</span></p>` : ''}</header>${grafica1(S, [[k, n, f]])}</article>`;
  return `<article class="papel"><dl class="celdas gr">${cifs.map(([t, x, y, d]) => `<div><dt>${t}</dt><dd>${x}</dd>${c ? `<dd class="ant"><span>Contra ${y}</span><b>${d}</b></dd>` : ''}</div>`).join('')}</dl></article><div class="par">${una('gct', 'u', 'Cuentas', nEnt)}${una('gtk', 'tp', 'Ticket promedio', p0)}</div>`; };
PAGS.reportes = () => { const p = PA(), cor = UI.rep === 'cortes', dia = unidad(p.n), Dia = dia[0].toUpperCase() + dia.slice(1), xs = cor ? cortesP() : filasR(UI.rep, p);
  const uni = cor ? '' : REP[UI.rep][1], tit = UI.rep === 'dia' ? Dia : cor ? '' : REP[UI.rep][0], mx = cor ? 0 : Math.max(...xs.map((x) => x[2])), bv = (v) => `<i class="bv" aria-hidden="true" style="--w:${v / mx}"></i>`;
  const ap = (k, n, act) => `<button type="button" data-acc="pon" data-v="rep:${k}:" ${act ? 'aria-current="page"' : ''}>${n}</button>`;
  return pagD('Reportes', cab('Reportes', sucursal()) + `<nav class="subn" aria-label="Apartados">${ap('dia', 'Ventas', !cor)}${ap('cortes', 'Cortes', cor)}</nav>` + barraF(!cor) + `<div class="hoja1">${cor ? '' : resumenR()}<article class="papel">${cor
    ? tabla(['Corte', 'Fondo', 'Ventas en efectivo', 'Debía haber', 'Se contó', 'Resultado'], xs.map((c) => tr([`<button class="ln1" ${abre('corte:' + c.id)}>${c.f}<small>${c.q}</small></button>`, pesos(c.fondo), '+' + pesos(c.ef), pesos(c.esp), pesos(c.cont), difC(c.dif)])), tr(['Total', '', pesos(suma(xs, (c) => c.ef)), '', '', difC(suma(xs, (c) => c.dif))], 'res'))
    : `<div class="por1" role="group" aria-labelledby="por1"><h2 id="por1">Ventas por</h2><div class="pild">${[['dia', Dia], ['hora', 'Hora'], ['platillo', 'Platillo'], ['mesero', 'Mesero'], ['forma', 'Forma de pago']].map(([k, n]) => `<button ${pon('rep', k)}>${n}</button>`).join('')}</div></div>`
      + tabla([tit, '<span class="vh">Proporción</span>', uni, 'Ventas'], xs.map(([n, u, v]) => tr([n + bv(v), bv(v), u.toLocaleString('es-MX'), `<b>${pesos(v)}</b>`])), tr(['Total', '', suma(xs, (x) => x[1]).toLocaleString('es-MX'), pesos(p.v)], 'res'))}</article></div>`); };
{ const antes = UI.per; [['2026-12-07', '2026-12-13'], [HOY_ISO, HOY_ISO], ['2025-01-01', HOY_ISO], ['2026-11-01', '2026-11-30']].forEach((x) => { UI.per = x; const p = PA(); Object.keys(REP).forEach((k) => { const xs = filasR(k, p); console.assert(suma(xs, (r) => r[2]) === p.v && xs.every((r) => r[2] > 0 && r[1] >= 0) && (REP[k][1] !== 'Cuentas' || suma(xs, (r) => r[1]) === p.u), `reporte ${k} ${x}`); if (x[0] === '2026-12-07') console.assert(xs.every((r, i) => r[2] === REP[k][2][i][2] && r[1] === REP[k][2][i][1]), 'semana fija ' + k); }); }); UI.per = antes; }
