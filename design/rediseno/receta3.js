/* Un platillo y su costo son un mismo panel, con dos pestañas (Datos y Receta).
   Menú lo abre en Datos y Costos en Receta. Reemplaza PANEL.plato y PANEL.costo de paneles1.js.
   shortcut: la cantidad es la comprada (con merma) y las preparaciones no tienen receta propia; al construir, merma por insumo y subrecetas. */
const FAM = { kg: ['g', 'kg'], L: ['ml', 'L'], pza: ['pza'] };
/* Precio de compra en centavos por kg, L o pza. Un insumo sin precio deja el costo incompleto. */
const CATALOGO = Object.fromEntries(INSUMOS.map((i) => [i.n, { u: i.u, p: null }]));
Object.values(RECETAS).flat().forEach(([n, , t]) => { const [, p, u] = t.match(/\$([\d.,]+) \/ (\w+)/); CATALOGO[n] = { u, p: Math.round(p * 100) }; });
const recSemilla = (n) => RECETAS[n] && { por: '1', ls: RECETAS[n].map(([i, c]) => { const [q, u] = c.split(' '); return { n: i, q, u }; }) };

/* Menú y Costos traían listas distintas: aquí son los mismos platillos. */
PLATILLO.cerveza.nombre = 'Cerveza Corona';
MENU.splice(1, 0, { cat: 'Especialidades', items: [] });
COSTOS.forEach((c) => { if (MENU.some((m) => m.items.some((x) => x.nombre === c.n))) return;
  const p = { id: 'c' + Object.keys(PLATILLO).length, nombre: c.n, precio: c.p, agotado: '' }; PLATILLO[p.id] = p; (MENU.find((m) => m.cat === c.cat) ?? MENU[1]).items.push(p); });
Object.values(PLATILLO).forEach((p) => { p.rec = recSemilla(p.nombre) || null; });

const TASA = { 'IVA 8 %': 1.08, 'Sin IVA (0 %)': 1 }, netoP = (precio, iva) => Math.round(precio / (TASA[iva] ?? 1.16));
const precioDe = (n, borr = {}) => (borr[n] !== undefined ? (+borr[n] > 0 ? Math.round(borr[n] * 100) : null) : CATALOGO[n].p);
/* Centavos de un renglón; null si falta el precio o la cantidad. */
const costoLin = (l, borr) => { const p = precioDe(l.n, borr); return p == null || !(+l.q > 0) ? null : Math.round((l.q * p) / (['g', 'ml'].includes(l.u) ? 1000 : 1)); };
/* Costo por porción. Si a un renglón le falta algo no se enseña un costo a medias: parecería utilidad que no existe. */
const costoRec = (r, borr) => { if (!r?.ls.length) return { c: null }; const cs = r.ls.map((l) => costoLin(l, borr)); return cs.includes(null) || !(+r.por > 0) ? { c: null, falta: true } : { c: Math.round(suma(cs, (x) => x) / r.por) }; };
const alDia = () => {
  COSTOS.splice(0, COSTOS.length, ...MENU.flatMap((m) => m.items.map((p) => { const s = netoP(p.precio, p.iva), { c, falta } = costoRec(p.rec); return { id: p.id, n: p.nombre, cat: m.cat, p: p.precio, c, falta, iva: p.precio - s, deja: c == null ? null : s - c }; })));
  Object.assign(CUENTAP, { todo: COSTOS.length, sin: COSTOS.filter((c) => c.c == null).length });
};
const costos0 = Object.fromEntries(COSTOS.map((c) => [c.n, c.c]));
alDia();
COSTOS.forEach((c) => console.assert(costos0[c.n] == null || Math.abs(c.c - costos0[c.n]) <= 1, 'costo calculado', c.n, c.c, costos0[c.n]));
console.assert(costoRec({ por: '4', ls: [{ n: 'Suadero', q: '1', u: 'kg' }] }).c === 5550 && costoRec({ por: '1', ls: [{ n: 'Ajo', q: '5', u: 'g' }] }).falta, 'porciones e insumo sin precio');
const pintaAntes = pintar;
pintar = () => { alDia(); pintaAntes(); };

const llenaPlato = LLENA.plato, abrePanel = ACC.abre, guardaPlato = GUARDA.plato;
LLENA.plato = () => { llenaPlato(); const r = PLATILLO[UI.pl]?.rec; UI.rec = r ? { por: r.por, ls: r.ls.map((l) => ({ ...l })) } : { por: '1', ls: [] }; UI.borr = {}; UI.bus = ''; UI.nvo = null; };
ACC.abre = (v) => { const c = v.startsWith('costo:') && COSTOS.find((x) => x.n === v.slice(6)); UI.tabp = c ? 'receta' : 'datos'; abrePanel(c ? 'plato:' + c.id : v); UI.desde = v; };
ACC.tabp = (t) => { UI.tabp = t; };

const margenC = () => { const q = UI.q, precio = Math.round(q.precio * 100) || 0, s = netoP(precio, q.iva), r = costoRec(UI.rec, UI.borr); return { precio, s, ...r, deja: r.c == null || !precio ? null : s - r.c }; };
const conMenos = (v) => (v < 0 ? '−' + pesos(-v) : pesos(v));
const resumenC = () => { const a = margenC(), por = UI.rec.por !== '1' ? ' por porción' : '';
  return `${parte2({ c: a.deja == null ? null : a.c, deja: a.deja })}<dl><div><dt><span class="pto co">Costo${por}</span></dt><dd>${a.c == null ? (a.falta ? 'Incompleto' : 'Sin receta') : pesos(a.c)}</dd></div><div><dt><span class="pto ga">Utilidad${por}</span></dt><dd class="${a.deja < 0 ? 'mal' : ''}">${a.deja == null ? '—' : conMenos(a.deja)}</dd></div></dl>`; };
const precioC = () => { const a = margenC(); return pr('Precio con IVA', pesos(a.precio)) + pr('IVA', '−' + pesos(a.precio - a.s)) + pr('Precio sin IVA', pesos(a.s), 'n') + (a.deja == null ? '' : pr('Utilidad con tarjeta', conMenos(conTarjeta({ deja: a.deja, p: a.precio })))); };
const hallados = () => { const t = UI.bus.trim().toLowerCase(); return t ? Object.keys(CATALOGO).filter((n) => n.toLowerCase().includes(t) && !UI.rec.ls.some((l) => l.n === n)).sort((a, b) => a.localeCompare(b, 'es')) : []; };
const listaB = () => { const t = UI.bus.trim(), hay = (n) => n.toLowerCase() === t.toLowerCase(), xs = hallados().slice(0, 6); if (!t) return '';
  return xs.map((n) => `<li><button type="button" data-r="mete" data-n="${esc(n)}"><span>${esc(n)}</span><small>${CATALOGO[n].p == null ? 'Sin precio' : `${pesos(CATALOGO[n].p)} / ${CATALOGO[n].u}`}</small></button></li>`).join('')
    + (UI.rec.ls.some((l) => hay(l.n)) ? '<li><p>Ya está en la receta</p></li>' : Object.keys(CATALOGO).some(hay) ? '' : `<li><button type="button" data-r="crea"><span>${ic('mas1', 18)}Crear “${esc(t)}”</span></button></li>`); };
const renglonR = (l, k) => { const v = costoLin(l, UI.borr), { u, p } = CATALOGO[l.n];
  return `<li data-k="${k}"><b>${esc(l.n)}</b><button type="button" class="icn" data-r="quita" aria-label="Quitar ${esc(l.n)}">${ic('x', 18)}</button>
    <span class="cantr"><input type="number" min="0" step="any" inputmode="decimal" data-ri="q" value="${esc(l.q)}" aria-label="Cantidad de ${esc(l.n)}">${FAM[u].length > 1 ? `<select data-ri="u" aria-label="Unidad de ${esc(l.n)}">${FAM[u].map((x) => `<option ${x === l.u ? 'selected' : ''}>${x}</option>`).join('')}</select>` : `<span>${u}</span>`}</span>
    ${p == null ? `<label class="cantr pc"><span>$</span><input type="number" min="0" step="0.01" inputmode="decimal" data-ri="p" value="${esc(UI.borr[l.n] ?? '')}" placeholder="Precio" aria-label="Precio de ${esc(l.n)} por ${u}"><span>/ ${u}</span></label>` : `<small>${pesos(p)} / ${u}</small>`}
    <strong>${v == null ? '—' : pesos(v)}</strong></li>`; };
const nuevoI = () => `<div class="fic nvoi"><b>${esc(UI.nvo.n)}</b><div class="g21"><label class="campo"><span>Se compra por</span><select data-ri="nu">${Object.keys(FAM).map((u) => `<option ${u === UI.nvo.u ? 'selected' : ''}>${u}</option>`).join('')}</select></label><label class="campo"><span>Precio de compra</span><span class="pre"><i>$</i><input type="number" min="0" step="0.01" inputmode="decimal" data-ri="np" value="${esc(UI.nvo.p)}"></span></label></div><div class="fila"><button type="button" class="btn" data-r="nvo">Agregar a la receta</button><button type="button" class="btn liso" data-r="nono">Cancelar</button></div></div>`;
const datosP = PANEL.plato;
PANEL.plato = () => { const [t, cuerpo, ok] = datosP(), rec = UI.tabp === 'receta';
  return [t, `<div class="pild">${pil('tabp', 'datos', !rec, 'Datos')}${pil('tabp', 'receta', rec, 'Receta')}</div>${!rec ? cuerpo : `<div class="recp">
    ${UI.nvo ? nuevoI() : `<div><label class="campo rell busq"><span>Agregar insumo</span><input type="search" data-ri="bus" value="${esc(UI.bus)}" placeholder="Agregar insumo" autocomplete="off"></label><ul class="hall">${listaB()}</ul></div>`}
    ${UI.rec.ls.length ? `<ul class="ings recl">${UI.rec.ls.map(renglonR).join('')}</ul>` : ''}
    <label class="rinde"><span>Porciones que salen</span><input type="number" min="1" step="any" inputmode="decimal" data-ri="por" value="${esc(UI.rec.por)}"></label>
    <div><h3 class="sub">Precio</h3><div class="ctap" id="precioc">${precioC()}</div></div></div>`}`, ok, `<div class="resc" id="resc">${resumenC()}</div>`]; };

const enR = (s) => dlg.querySelector(s), cifrasC = () => { if (enR('#resc')) enR('#resc').innerHTML = resumenC(); if (enR('#precioc')) enR('#precioc').innerHTML = precioC(); };
const mete = (n) => { UI.rec.ls.unshift({ n, q: '', u: FAM[CATALOGO[n].u][0] }); UI.bus = ''; pintaPanel(); enR('.recl [data-ri=q]').focus(); };
const HAZ = {
  mete: (b) => mete(b.dataset.n),
  crea: () => { UI.nvo = { n: UI.bus.trim(), u: 'kg', p: '' }; pintaPanel(); enR('[data-ri=nu]').focus(); },
  nono: () => { UI.nvo = null; pintaPanel(); enR('[data-ri=bus]').focus(); },
  nvo: () => { const { n, u, p } = UI.nvo; CATALOGO[n] = { u, p: null }; if (p !== '') UI.borr[n] = p; UI.nvo = null; mete(n); },
  quita: (b) => { UI.rec.ls.splice(b.closest('li').dataset.k, 1); pintaPanel(); enR('[data-ri=bus]')?.focus(); },
};
dlg.addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) HAZ[b.dataset.r](b); });
dlg.addEventListener('input', (e) => {
  const x = e.target, k = x.dataset.ri; if (UI.panel !== 'plato') return;
  if (!k) { cifrasC(); return; }
  x.setCustomValidity('');
  if (k === 'bus') { UI.bus = x.value; enR('.hall').innerHTML = listaB(); return; }
  if (k === 'nu' || k === 'np') { UI.nvo[k[1]] = x.value; return; }
  if (k === 'por') UI.rec.por = x.value;
  else { const l = UI.rec.ls[x.closest('li').dataset.k]; if (k === 'p') UI.borr[l.n] = x.value; else l[k] = x.value; }
  const vs = UI.rec.ls.map((l) => costoLin(l, UI.borr));
  dlg.querySelectorAll('.recl li').forEach((li, i) => { li.querySelector('strong').textContent = vs[i] == null ? '—' : pesos(vs[i]); });
  cifrasC();
});
/* Enter captura de corrido: buscar, cantidad, buscar. */
dlg.addEventListener('keydown', (e) => { const k = e.target.dataset?.ri; if (e.key !== 'Enter' || !k) return; e.preventDefault();
  if (k === 'bus') enR('.hall button')?.click(); else if (k[0] === 'n') HAZ.nvo(); else enR('[data-ri=bus]')?.focus(); });
GUARDA.plato = () => {
  const tab = UI.tabp, ir = (t) => { if (UI.tabp !== t) { UI.tabp = t; pintaPanel(); } }, avisa = (x, m) => { x.setCustomValidity(m); x.reportValidity(); };
  const k = UI.rec.ls.findIndex((l) => !(+l.q > 0));
  if (k >= 0) { ir('receta'); avisa(dlg.querySelectorAll('.recl [data-ri=q]')[k], 'Escribe la cantidad'); return; }
  if (!(+UI.rec.por > 0)) { ir('receta'); avisa(enR('[data-ri=por]'), 'Escribe cuántas porciones salen'); return; }
  ir('datos');
  const hecho = guardaPlato(enR('form')); if (!hecho) return;
  MENU.flatMap((m) => m.items).find((x) => x.nombre === UI.q.nombre.trim()).rec = UI.rec.ls.length ? UI.rec : null;
  UI.rec.ls.forEach((l) => { const p = precioDe(l.n, UI.borr); if (p != null) CATALOGO[l.n].p = p; });
  ir(tab);
  return hecho;
};
CON_PANEL.costo[1] = 'costo:' + SUADERO.n;
if (CON_PANEL[PANTALLA]) ACC.abre(CON_PANEL[PANTALLA][1]);
pintar();
