/* Lo sencillo se abre en un panel encima de la página y, al guardar, la página de abajo ya cambió.
   Primero Inventario; después gasto, nómina, costo fijo y detalle de un costo. */
const PROVS = {
  'Carnes Selectas del Bajío': ['Bistec de res', 'Carne al pastor (adobada)', 'Suadero'],
  'Verduras La Central': ['Aguacate Hass', 'Ajo', 'Cebolla blanca', 'Chile serrano', 'Cilantro', 'Limón', 'Piña', 'Tomate verde'],
  'Tortillería San Juan': ['Tortilla de harina', 'Tortilla de maíz'],
  'Abarrotes del Centro': ['Leche entera', 'Queso Oaxaca', 'Arroz', 'Azúcar', 'Sal'],
  'Distribuidora del Norte': ['Cerveza Corona 355 ml'],
};
/* ped: lo que se pidió; ls: lo que falta por recibir; rec: lo que ya llegó. */
const PEDIDOS = [
  { id: 1, prov: 'Carnes Selectas del Bajío', dia: '18 dic', ped: { 'Carne al pastor (adobada)': 8000, Suadero: 10000 }, ls: {}, rec: { 'Carne al pastor (adobada)': 8000, Suadero: 10000 } },
  { id: 2, prov: 'Tortillería San Juan', dia: '20 dic', ped: { 'Tortilla de maíz': 3000 }, ls: { 'Tortilla de maíz': 3000 }, rec: {} },
];
const elPedido = () => PEDIDOS.find((p) => p.id === UI.ped);
const estPed = (p) => (p.cancelado ? 'Cancelado' : Object.keys(p.ls).length ? 'Por recibir' : 'Recibido');
const elInsumo = (n) => INSUMOS.find((i) => i.n === n);
const fac = (u) => (u === 'pza' ? 1 : 1000);
const porRecibir = (i) => suma(PEDIDOS, (p) => p.ls[i.n] || 0);
const enUnidad = (q, u) => String(+(q / fac(u)).toFixed(3));
/* Lo capturado, en unidad base: g, ml o pza. */
const leido = (n) => Math.round((+UI.q[n] || 0) * fac(elInsumo(n).u) * 100) / 100;
const capturados = (ns) => ns.map((n) => [n, leido(n)]).filter(([, q]) => q > 0);

/* Unidades de un insumo. Una presentación (caja, costal) pide cuánto trae y se guarda en esa medida: las recetas gastan g, ml o pza, no cajas.
   shortcut: la presentación no se recuerda después de guardar; al construir, es la unidad de compra del insumo. */
const MEDIDA = { kg: [1000, 'kg'], g: [1, 'kg'], L: [1000, 'L'], ml: [1, 'L'], pza: [1, 'pza'] };
const PRESEN = { caja: 'cajas', paquete: 'paquetes', bolsa: 'bolsas', costal: 'costales', lata: 'latas', botella: 'botellas' };
const NUEVO = '+';
const facNuevo = (q) => (PRESEN[q.uni] ? q.trae * MEDIDA[q.traeU][0] : MEDIDA[q.uni][0]);
const LLENA = {
  pedir() { UI.q = Object.fromEntries(PROVS[UI.prov].map((n) => { const i = elInsumo(n), f = i.contar ? 0 : i.max - i.h - porRecibir(i); return [n, f > 0 ? enUnidad(f, i.u) : '']; })); },
  agregar() { const p = elPedido(); UI.q = p ? Object.fromEntries(Object.entries(p.ls).map(([n, q]) => [n, enUnidad(q, elInsumo(n).u)])) : {}; },
  insumo() { const i = elInsumo(UI.ins); UI.q = i ? { hay: i.contar ? '' : enUnidad(i.h, i.u), min: enUnidad(i.min, i.u), max: enUnidad(i.max, i.u) } : { nombre: '', uni: 'kg', alm: STOCK[0].l, prov: Object.keys(PROVS)[0], almN: '', provN: '', trae: '', traeU: 'pza', hay: '', min: '', max: '' }; },
  plato() { const p = PLATILLO[UI.pl], c = MENU.find((x) => x.items.includes(p)) ?? MENU[0];
    UI.q = { nombre: p?.nombre ?? '', cat: c.cat, catN: '', precio: p ? (p.precio / 100).toFixed(2) : '', iva: p?.iva ?? 'IVA 16 %', est: p?.est ?? (c.cat === 'Bebidas' ? 'Barra' : 'Cocina'), fuera: !!p?.agotado, ...Object.fromEntries(GRUPOS.map((g) => ['m' + g.n, p?.mods?.includes(g.n) ?? (!!p && !p.mods && c.cat === 'Tacos' && g.n === 'Tortilla')])) }; },
  gasto() { UI.catg = 'Insumos varios'; UI.forma = 'Efectivo'; UI.q = { monto: '', fecha: '2026-12-21', nota: '', prov: 'Sin proveedor', foto: '' }; },
  nomina() { UI.q = { monto: '', del: sinNom() ? '2026-12-14' : '', al: sinNom() ? '2026-12-20' : '' }; },
  fijo() { UI.catg = 'Luz, agua y gas'; UI.q = { monto: '', nombre: '', fecha: '2026-12-01' }; },
};
Object.assign(ACC, {
  abre(v) {
    const [p, n] = v.split(':');
    UI.panel = p; UI.desde = v; UI.aviso = '';
    if (p === 'pedir') UI.prov ??= 'Verduras La Central';
    if (p === 'agregar') UI.ped = 'lista';
    if (p === 'insumo') UI.ins = n;
    if (p === 'plato') UI.pl = n ?? '';
    if (p === 'costo') UI.plat = n;
    if (p === 'corte') UI.corte = +n;
    if (p === 'dia') UI.dia = +n;
    if (p === 'salida') UI.salida = +n;
    LLENA[p]?.();
  },
  cierra() { UI.panel = ''; },
  fuera() { UI.q.fuera = !UI.q.fuera; },
  duplica() { UI.pl = ''; UI.q.nombre += ' (copia)'; UI.q.fuera = false; },
  archiva() { const p = PLATILLO[UI.pl]; MENU.forEach((c) => { c.items = c.items.filter((x) => x !== p); }); UI.aviso = `${p.nombre} archivado`; UI.panel = ''; },
  lista(k) { UI.q[k] = { prov: Object.keys(PROVS)[0], alm: STOCK[0].l, cat: MENU[0].cat }[k]; UI.q[k + 'N'] = ''; },
  prov(p) { UI.prov = p; LLENA.pedir(); },
  ped(id) { if (id === 'nuevo') { UI.panel = 'insumo'; UI.ins = ''; LLENA.insumo(); return; } UI.ped = +id || id; LLENA.agregar(); },
  cancela() { const p = elPedido(); p.ls = {}; p.cancelado = true; UI.aviso = `Pedido a ${p.prov} cancelado`; UI.panel = ''; },
});
const GUARDA = {
  plato(f) {
    const q = UI.q, n = q.nombre.trim(), p0 = PLATILLO[UI.pl], v = Math.round(q.precio * 100), nueva = f.querySelector('[data-q=catN]');
    f.querySelector('[data-q=nombre]').setCustomValidity(!n ? 'Escribe el nombre' : MENU.some((c) => c.items.some((x) => x !== p0 && x.nombre.toLowerCase() === n.toLowerCase())) ? 'Ya existe un platillo con ese nombre' : '');
    f.querySelector('[data-q=precio]').setCustomValidity(v > 0 ? '' : 'Escribe el precio');
    nueva?.setCustomValidity(!q.catN.trim() ? 'Escribe el nombre' : MENU.some((c) => c.cat.toLowerCase() === q.catN.trim().toLowerCase()) ? 'Ya está en la lista' : '');
    if (!f.reportValidity()) return;
    const p = p0 ?? { id: 'n' + Object.keys(PLATILLO).length }, cat = nueva ? q.catN.trim() : q.cat, de = MENU.find((c) => c.items.includes(p));
    Object.assign(p, { nombre: n, precio: v, iva: q.iva, est: q.est, agotado: q.fuera ? 'Agotado' : '', mods: GRUPOS.filter((g) => q['m' + g.n]).map((g) => g.n) }); PLATILLO[p.id] = p;
    if (de?.cat !== cat) { if (de) de.items = de.items.filter((x) => x !== p); let a = MENU.find((c) => c.cat === cat); if (!a) MENU.push(a = { cat, items: [] }); a.items.push(p); }
    return `${n} guardado`;
  },
  pedir() {
    const ls = capturados(PROVS[UI.prov]);
    if (!ls.length) return;
    PEDIDOS.push({ id: PEDIDOS.length + 1, prov: UI.prov, dia: '21 dic', ped: Object.fromEntries(ls), ls: Object.fromEntries(ls), rec: {} });
    return `Pedido a ${UI.prov} guardado`;
  },
  agregar() {
    const p = elPedido(), ls = capturados(p ? Object.keys(p.ls) : INSUMOS.map((i) => i.n));
    if (!ls.length) return;
    ls.forEach(([n, q]) => { elInsumo(n).h += q; if (!p) return; p.rec[n] = (p.rec[n] || 0) + q; if ((p.ls[n] -= q) <= 0) delete p.ls[n]; });
    return ls.length === 1 ? `${ls[0][0]}: +${cantInv(ls[0][1], elInsumo(ls[0][0]).u)}` : `${ls.length} insumos agregados`;
  },
  insumo(f) {
    const q = UI.q, n = UI.ins || q.nombre.trim(), nombre = f.querySelector('[data-q=nombre]'), max = f.querySelector('[data-q=max]');
    nombre?.setCustomValidity(!n ? 'Escribe el nombre' : elInsumo(n) ? 'Ya existe un insumo con ese nombre' : '');
    max.setCustomValidity(+q.max > +q.min ? '' : 'El máximo debe ser mayor que el mínimo');
    const repite = (k, xs) => { const x = f.querySelector(`[data-q=${k}N]`), v = q[k + 'N']?.trim() ?? ''; x?.setCustomValidity(!v ? 'Escribe el nombre' : xs.some((o) => o.toLowerCase() === v.toLowerCase()) ? 'Ya está en la lista' : ''); };
    repite('prov', Object.keys(PROVS)); repite('alm', STOCK.map((s) => s.l));
    f.querySelector('[data-q=trae]')?.setCustomValidity(+q.trae > 0 ? '' : `Escribe cuánto trae cada ${q.uni}`);
    if (!f.reportValidity()) return;
    let i = elInsumo(n);
    if (!i) {
      i = insumo({ n, h: 0, min: 0, max: 1, u: MEDIDA[PRESEN[q.uni] ? q.traeU : q.uni][1], contar: true });
      const alm = q.alm === NUEVO ? q.almN.trim() : q.alm, prov = q.prov === NUEVO ? q.provN.trim() : q.prov;
      if (q.alm === NUEVO) STOCK.push({ l: alm, xs: [] });
      INSUMOS.push(i); STOCK.find((s) => s.l === alm).xs.push(i); (PROVS[prov] ??= []).push(n);
    }
    const x = UI.ins ? fac(i.u) : facNuevo(q);
    i.min = q.min * x; i.max = q.max * x;
    if (q.hay !== '') { i.h = q.hay * x; i.contar = false; }
    return `${n} guardado`;
  },
  gasto(f) {
    if (!f.reportValidity()) return;
    const q = UI.q, g = { f: fechaC(q.fecha), c: UI.catg, p: UI.forma, n: q.nota.trim(), v: centavos() };
    if (q.fecha.startsWith('2026-12')) { GASTOS.push(g); GASTOS.sort((a, b) => parseInt(b.f) - parseInt(a.f)); recalcula(); }
    return `Gasto de ${pesos(g.v)} guardado`;
  },
  nomina(f) {
    const { del, al } = UI.q, n = del && al ? semana(del, al) : '';
    f.querySelector('[data-q=al]').setCustomValidity(del && al && al < del ? 'La fecha final va después de la inicial' : NOMINA.some(([s]) => s === n) ? 'Esa semana ya está capturada' : '');
    if (!f.reportValidity()) return;
    NOMINA.unshift([n, centavos()]); recalcula();
    return `Nómina de ${pesos(centavos())} guardada`;
  },
  fijo(f) {
    const n = UI.q.nombre.trim();
    f.querySelector('[data-q=nombre]').setCustomValidity(!n ? 'Escribe el nombre' : FIJOS.some((g) => g.n === n) ? 'Ya existe un costo fijo con ese nombre' : '');
    if (!f.reportValidity()) return;
    FIJOS.push({ n, c: UI.catg, v: centavos(), d: `${fechaC(UI.q.fecha)} ${UI.q.fecha.slice(0, 4)}` }); recalcula();
    return `${n} guardado`;
  },
};
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fechaC = (f) => `${+f.slice(8)} ${MESES[f.slice(5, 7) - 1]}`;
const semana = (a, b) => `${a.slice(0, 7) === b.slice(0, 7) ? +a.slice(8) : fechaC(a)} al ${fechaC(b)} ${b.slice(0, 4)}`;
const centavos = () => Math.round(UI.q.monto * 100);

const num = (k, u, et, req = '') => `<span class="cq"><input type="number" min="0" step="any" inputmode="decimal" data-q="${esc(k)}" value="${esc(UI.q[k] ?? '')}" aria-label="${esc(et)}" ${req}><span>${u}</span></span>`;
const renglon = (n, det) => `<li data-n="${esc(n.toLowerCase())}"><span><b>${esc(n)}</b>${det ? `<small>${det}</small>` : ''}</span>${num(n, elInsumo(n).u, 'Cantidad de ' + n)}</li>`;
const pil = (acc, v, act, t) => `<button type="button" data-acc="${acc}" data-v="${esc(v)}" aria-pressed="${act}">${t}</button>`;
const opc = (k, l, xs) => `<label class="campo"><span>${l}</span><select data-q="${k}">${xs.map((x) => `<option ${x === UI.q[k] ? 'selected' : ''}>${x}</option>`).join('')}</select></label>`;
/* Lista con alta al final: al elegir "Nuevo", el campo se vuelve texto; la x regresa a la lista. */
const opcN = (k, l, xs, nue = 'Nuevo') => (UI.q[k] === NUEVO
  ? `<div class="campo"><span>${nue} ${l.toLowerCase()}</span><span class="cq"><input data-q="${k}N" value="${esc(UI.q[k + 'N'])}" aria-label="${nue} ${l.toLowerCase()}" required autocomplete="off"><button type="button" class="icn" data-acc="lista" data-v="${k}" aria-label="Elegir ${l.toLowerCase()} de la lista">${ic('x')}</button></span></div>`
  : `<label class="campo"><span>${l}</span><select data-q="${k}">${xs.map((x) => `<option ${x === UI.q[k] ? 'selected' : ''}>${esc(x)}</option>`).join('')}<option value="${NUEVO}">+ ${nue} ${l.toLowerCase()}</option></select></label>`);
const opcU = () => `<label class="campo"><span>Unidad</span><select data-q="uni">${[['Medida', Object.keys(MEDIDA)], ['Presentación', Object.keys(PRESEN)]].map(([g, us]) => `<optgroup label="${g}">${us.map((u) => `<option ${u === UI.q.uni ? 'selected' : ''}>${u}</option>`).join('')}</optgroup>`).join('')}</select></label>`;
const cn = (k, l, u, req) => `<div class="campo"><span>${l}</span>${num(k, u, l, req)}</div>`;
const ent = (k, l, t = 'text', mas = '') => `<label class="campo"><span>${l}</span><input type="${t}" data-q="${k}" value="${esc(UI.q[k])}" autocomplete="off" ${mas}></label>`;
const montoP = () => `<label class="campo gde"><span>Monto</span><span class="pre"><i>$</i><input type="number" min="0.01" step="0.01" inputmode="decimal" data-q="monto" value="${esc(UI.q.monto)}" required autofocus></span></label>`;
const pr = (a, b, c = '') => `<p class="${c}"><span>${a}</span><span>${b}</span></p>`;
const PANEL = {
  pedir: () => ['Pedir', `<div class="pild">${Object.keys(PROVS).map((p) => pil('prov', p, p === UI.prov, p)).join('')}</div><ul class="rq">${PROVS[UI.prov].map((n) => { const i = elInsumo(n), r = porRecibir(i); return renglon(n, `${i.contar ? 'Por contar' : 'Existencia ' + i.ht}, máximo ${i.xt}${r ? `, por recibir ${cantInv(r, i.u)}` : ''}`); }).join('')}</ul>`, 'Hacer pedido'],
  agregar: () => { const p = elPedido(), libre = UI.ped === 'libre';
    if (p) {
      const falta = Object.keys(p.ls).length > 0, ns = Object.keys(falta ? p.ls : p.ped);
      const det = (n) => `Pedido ${cantInv(p.ped[n], elInsumo(n).u)}${p.rec[n] ? `, recibido ${cantInv(p.rec[n], elInsumo(n).u)}` : ''}`;
      return [p.prov, `<button type="button" class="btn ch atr" data-acc="ped" data-v="lista">${ic('atras', 18)}Pedidos</button><dl class="celdas"><div><dt>Fecha</dt><dd>${p.dia}</dd></div><div><dt>Estado</dt><dd>${estPed(p)}</dd></div></dl><ul class="rq">${ns.map((n) => (falta ? renglon(n, det(n)) : `<li><span><b>${esc(n)}</b><small>${det(n)}</small></span></li>`)).join('')}</ul>`, falta ? 'Agregar al inventario' : '', falta ? b1('Cancelar pedido', '', 'type="button" data-acc="cancela"') : ''];
    }
    return ['Agregar', `<div class="pild">${pil('ped', 'lista', !libre, 'Pedidos')}${pil('ped', 'libre', libre, 'Sin pedido')}${pil('ped', 'nuevo', false, 'Nuevo insumo')}</div>${libre
      ? `<label class="campo rell busq"><span>Buscar insumo</span><input type="search" data-busca placeholder="Buscar insumo" autocomplete="off"></label><ul class="rq">${INSUMOS.map((i) => renglon(i.n, i.contar ? 'Por contar' : `Existencia ${i.ht}`)).join('')}</ul>`
      : `<ul class="rq peds">${[...PEDIDOS].reverse().map((x) => { const k = Object.keys(x.ped).length; return `<li><button type="button" data-acc="ped" data-v="${x.id}"><span><b>${esc(x.prov)}</b><small>${x.dia}, ${k} ${k === 1 ? 'insumo' : 'insumos'}</small></span><span class="${estPed(x) === 'Por recibir' ? 'pend' : ''}">${estPed(x)}</span>${ic('der', 18)}</button></li>`; }).join('')}</ul>`}`, libre ? 'Agregar al inventario' : '']; },
  insumo: () => { const i = elInsumo(UI.ins), q = UI.q, pre = !i && PRESEN[q.uni], u = i ? i.u : pre || q.uni, r = i && porRecibir(i), cant = cn('hay', 'Cantidad', u);
    return [i ? esc(i.n) : 'Nuevo insumo', `<div class="fic">${i ? cant : `<label class="campo"><span>Nombre</span><input data-q="nombre" value="${esc(q.nombre)}" required autocomplete="off"></label><div class="g21">${opcU()}${cant}</div>${pre ? `<div class="g21">${cn('trae', `Cada ${q.uni} trae`, '', 'required')}${opc('traeU', 'Medida', Object.keys(MEDIDA))}</div>` : ''}`}<div class="g21">${cn('min', 'Mínimo', u, 'required')}${cn('max', 'Máximo', u, 'required')}</div>${i ? '' : opcN('alm', 'Almacén', STOCK.map((s) => s.l)) + opcN('prov', 'Proveedor', Object.keys(PROVS))}${r ? `<p>Por recibir <b>${cantInv(r, u)}</b></p>` : ''}</div>`, 'Guardar']; },
  plato: () => { const q = UI.q, p = PLATILLO[UI.pl];
    return [p ? esc(p.nombre) : 'Nuevo platillo', `<div class="fic">${ent('nombre', 'Nombre', 'text', 'required')}<div class="g21">${opcN('cat', 'Categoría', MENU.map((c) => c.cat), 'Nueva')}<label class="campo"><span>Precio con IVA</span><span class="pre"><i>$</i><input type="number" min="0.01" step="0.01" inputmode="decimal" data-q="precio" value="${esc(q.precio)}" required></span></label></div>
      <div class="g21">${opc('iva', 'IVA', ['Como el restaurante', 'IVA 16 %', 'IVA 8 %', 'Sin IVA (0 %)'])}${opc('est', 'Estación', ['Cocina', 'Barra', 'Ninguna: no se imprime'])}</div>
      <fieldset><legend>Modificadores</legend>${GRUPOS.map((g) => `<label class="chk"><input type="checkbox" data-q="m${g.n}" ${q['m' + g.n] ? 'checked' : ''}><span>${g.n}</span><small>${g.ops.length} opciones</small></label>`).join('')}</fieldset>
      <div class="agot ${q.fuera ? 'si' : ''}"><b role="status">${q.fuera ? 'Agotado' : 'A la venta'}</b><button type="button" class="btn ch" data-acc="fuera">${q.fuera ? 'Volver a vender' : 'Marcar como agotado'}</button></div>${p ? `<div class="fila"><button type="button" class="btn liso" data-acc="duplica">Duplicar</button><button type="button" class="btn liso mal" data-acc="archiva">Archivar</button></div>` : ''}</div>`, 'Guardar']; },
  gasto: () => ['Nuevo gasto', `<div class="fic">${montoP()}${grupo('Categoría', pildoras('catg', CATGAS))}${grupo('Forma de pago', pildoras('forma', FORMAS))}<div class="g21">${ent('fecha', 'Fecha', 'date', 'required')}${opc('prov', 'Proveedor', ['Sin proveedor', ...Object.keys(PROVS)])}</div>${ent('nota', 'Nota')}<label class="btn foto">${ic('camara')}<span>${esc(UI.q.foto || 'Foto del ticket')}</span><input class="vh" type="file" accept="image/*" capture="environment" data-foto></label></div>`, 'Guardar'],
  nomina: () => ['Nueva nómina', `<div class="fic">${montoP()}<div class="g21">${ent('del', 'Del', 'date', 'required')}${ent('al', 'Al', 'date', 'required')}</div></div>`, 'Guardar'],
  fijo: () => ['Nuevo costo fijo', `<div class="fic">${montoP().replace('Monto', 'Monto al mes')}${ent('nombre', 'Nombre', 'text', 'required')}${grupo('Categoría', pildoras('catg', CATGAS))}${ent('fecha', 'Desde', 'date', 'required')}</div>`, 'Guardar'],
  ganancia: () => { const a = PA(), b = PB(), c = b?.hay ? b : null, f = (x) => [['Ventas', x.v], ['Insumos', x.sal[0]], ['Margen bruto', x.v - x.sal[0], 1], ['Gastos', x.sal[2]], ['Nómina', x.sal[1]], ['Comisiones', x.sal[3]], ['Utilidad', x.g, 1]], fc = c && f(c);
    return ['Utilidad', `<div class="gano chico"><span class="eti">${a.t}</span><strong>${p0(a.g)}</strong></div>${c
      ? `<div class="tcomp">${tabla(['Concepto', a.t, c.t, igual(a, c) ? 'Diferencia' : 'Diferencia por día'], f(a).map(([n, v, k], i) => tr([n, `${p0(v)}<small>Contra ${p0(fc[i][1])}</small>`, p0(fc[i][1]), difT(difV(v, a, fc[i][1], c), a, a)], k ? 'res bien-f' : '')))}</div>`
      : tabla(['Concepto', '% de ventas', 'Importe'], f(a).map(([n, v, k]) => tr([n, Math.round((v / a.v) * 100) + '%', (k || n === 'Ventas' ? '' : '−') + p0(v)], k ? 'res bien-f' : '')))}`]; },
  dia: () => { const { xa, xb } = serie(), d = xa[UI.dia], c = xb[UI.dia], nom = (x) => (x.n === 1 ? nDia(x.del) + ' ' : '') + x.t;
    return [nom(d), `<div class="gano chico"><span class="eti">Utilidad</span><strong>${p0(d.g)}</strong></div><div class="ctap">${pr('Ventas', p0(d.v))}${pr('Costos y gastos', '−' + p0(d.salen))}${pr('Utilidad', p0(d.g), 'n')}</div><div class="ctap">${pr('Cuentas', d.u.toLocaleString('es-MX'))}${pr('Ticket promedio', pesos(d.tp))}${c ? pr(`Ventas, ${nom(c)}`, p0(c.v)) + pr('Diferencia en ventas', difT(difV(d.v, d, c.v, c), d, c), 'n') : ''}</div>`]; },
  salida: () => { const a = PA(), n = SALE[UI.salida], v = a.sal[UI.salida], T = suma(DETSAL[n], (x) => x[1]), ls = DETSAL[n].map(([t, x]) => [t, Math.round((x / T) * v)]);
    ls[0][1] += v - suma(ls, (x) => x[1]);
    return [n, `<div class="gano chico"><span class="eti">${a.t}</span><strong>${p0(v)}</strong></div><div class="ctap">${ls.map(([t, x]) => pr(t, pesos(x))).join('')}${pr('Total', pesos(v), 'n')}</div>`]; },
  corte: () => { const c = cortesP()[UI.corte];
    return [`Corte, ${c.f}`, `<div class="gano chico"><span class="eti">Caja de ${c.q}</span><strong>${difC(c.dif)}</strong></div>
      <div class="ctap">${pr('Fondo al abrir', pesos(c.fondo))}${pr('Ventas en efectivo', '+' + pesos(c.ef))}${pr('Debía haber', pesos(c.esp), 'n')}${pr('Se contó', pesos(c.cont), 'n')}</div>
      <h3 class="sub">Ventas del día</h3><div class="ctap">${pr('Efectivo', pesos(c.ef))}${pr('Tarjeta y transferencia', pesos(c.v - c.ef))}${pr('Total', pesos(c.v), 'n')}</div>`]; },
  mas: () => ['Más', `<ul class="rq peds">${[...(innerWidth > 700 ? [] : [['libro', 'Menú'], ['gente', 'Personal'], ['tienda', 'Punto de venta', 'mesas']]), ...LOCAL.map(([n]) => [n === 'Estaciones' ? 'fuego' : 'mesas', n]), ['tableta', 'Dispositivos'], ['imprimir', 'Impresoras'], ['ajustes', 'Ajustes']].map(([i, n, p]) => `<li><button type="button" class="mm" ${p ? hacia(p) : irA(n)}>${ic(i, 22)}<b>${n}</b>${ic('der', 18)}</button></li>`).join('')}</ul>`],
  costo: () => { const c = COSTOS.find((x) => x.n === UI.plat), ls = c.c == null ? [] : RECETAS[c.n];
    return [c.n, `<div class="gano chico"><span class="eti">Utilidad</span><strong>${c.c == null ? '—' : pesos(c.deja)}</strong></div><div>${parte2(c)}<p class="ley3">${PTO2.join('')}</p></div>
      <div><h3 class="sub">Ingredientes</h3>${ls.length ? `<ul class="ings">${ls.map(([n, q, u, v]) => `<li><span>${n}<small>${q} a ${u}</small></span><b>${pesos(v)}</b><i class="bv" aria-hidden="true" style="--w:${v / ls[0][3]}"></i></li>`).join('')}</ul>` : ''}<div class="ctap">${pr('Costo', c.c == null ? 'Sin receta' : pesos(c.c), 'n')}</div></div>
      <div><h3 class="sub">Precio</h3><div class="ctap">${pr('Precio con IVA', pesos(c.p))}${pr('IVA 16%', '−' + pesos(c.iva))}${pr('Precio sin IVA', pesos(c.p - c.iva), 'n')}${c.c == null ? '' : pr('Costo', '−' + pesos(c.c)) + pr('Utilidad', pesos(c.deja), 'n') + pr('Utilidad con tarjeta', pesos(conTarjeta(c)))}</div></div>${c.n === SUADERO.n ? `<div><h3 class="sub">Precios de suadero</h3><div class="ctap">${SUADERO.hist.map(([f, p, de]) => pr(`${f}<small>${de}, ${SUADERO.prov}</small>`, p)).join('')}</div></div>` : ''}`]; },
};
/* Comisión de 3.5 % más IVA sobre el precio. */
const conTarjeta = (c) => c.deja - Math.round(c.p * 0.0406);
console.assert(conTarjeta(COSTOS[5]) === SUADERO.conCom, 'ganancia con tarjeta');

const dlg = document.body.appendChild(Object.assign(document.createElement('dialog'), { className: 'panel' }));
dlg.setAttribute('aria-labelledby', 'tit-panel');
const aviso = document.body.appendChild(Object.assign(document.createElement('p'), { className: 'aviso1' }));
aviso.setAttribute('role', 'status');
const CANT = ['pedir', 'agregar'];
const vacio = () => { const b = dlg.querySelector('[type=submit]'); if (b && CANT.includes(UI.panel)) b.disabled = !Object.keys(UI.q).some((n) => leido(n) > 0); };
/* El panel se va deslizando y solo entonces se cierra de verdad. Sin animación (movimiento reducido) cierra al momento. */
const salePanel = () => {
  if (!dlg.open || dlg.classList.contains('sale')) return;
  dlg.classList.add('sale');
  Promise.all(dlg.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => { if (dlg.classList.contains('sale')) dlg.close(); }, () => {});
};
const pintaPanel = () => {
  if (aviso.textContent !== (UI.aviso || '')) aviso.textContent = UI.aviso || '';
  if (!UI.panel) { salePanel(); return; }
  dlg.classList.remove('sale');
  const [t, cuerpo, ok, otro = ''] = PANEL[UI.panel]();
  const y = dlg.dataset.p === UI.panel && dlg.open ? dlg.querySelector('.cpo').scrollTop : 0;
  dlg.dataset.p = UI.panel;
  dlg.innerHTML = `<form novalidate><header><h2 class="tit" id="tit-panel">${t}</h2><button type="button" class="btn ch" data-acc="cierra">${ic('x')}Cerrar</button></header><div class="cpo">${cuerpo}</div>${ok ? `<footer>${otro}<button class="btn neg g" type="submit">${ok}</button></footer>` : ''}</form>`;
  vacio();
  if (!dlg.open) dlg.showModal();
  dlg.querySelector('.cpo').scrollTop = y;
  if (!dlg.contains(document.activeElement)) dlg.querySelector('.cpo button')?.focus();
};
dlg.addEventListener('input', (e) => {
  const { q, busca } = e.target.dataset;
  if (busca != null) { const t = e.target.value.trim().toLowerCase(); dlg.querySelectorAll('.rq li').forEach((l) => { l.hidden = !l.dataset.n.includes(t); }); return; }
  if (e.target.dataset.foto != null) { UI.q.foto = e.target.files[0]?.name || ''; e.target.previousElementSibling.textContent = UI.q.foto || 'Foto del ticket'; return; }
  if (q == null) return;
  dlg.querySelectorAll('[data-q]').forEach((x) => x.setCustomValidity(''));
  UI.q[q] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  if (q === 'uni' || e.target.value === NUEVO && ['alm', 'prov', 'cat'].includes(q)) { pintaPanel(); dlg.querySelector(`[data-q=${q === 'uni' ? q : q + 'N'}]`).focus(); }
  vacio();
});
dlg.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!UI.panel) return;
  if (CANT.includes(UI.panel) && !e.target.reportValidity()) return;
  const hecho = GUARDA[UI.panel](e.target);
  if (!hecho) return;
  UI.panel = ''; UI.aviso = hecho;
  pintar();
});
/* Al cerrar (botón, Esc o guardar), el foco vuelve a donde se abrió. */
dlg.addEventListener('cancel', (e) => { if (e.target !== dlg) return; e.preventDefault(); UI.panel = ''; salePanel(); });
dlg.addEventListener('close', () => { dlg.classList.remove('sale'); UI.panel = ''; [...document.querySelectorAll('[data-acc=abre]')].find((b) => b.dataset.v === UI.desde)?.focus({ preventScroll: true }); });

/* Las direcciones de las páginas viejas abren la página de abajo con su panel puesto. */
const CON_PANEL = { desglose: ['finanzas', 'ganancia'], gasto: ['gastos', 'gasto'], capnomina: ['nomina', 'nomina'], capfijo: ['fijos', 'fijo'], costo: ['costos', 'costo:' + SUADERO.n], platillo: ['menu', 'plato:pastor'], agotado: ['menu', 'plato:costilla'] };
Object.entries(CON_PANEL).forEach(([p, [base]]) => { PAGS[p] = PAGS[base]; });
/* Las barras crecen al aparecer en pantalla. La página se redibuja con cada toque: la que ya estaba igual no se repite, y la que cambió parte de donde iba. */
const crece = new IntersectionObserver((es) => es.filter((e) => e.isIntersecting).forEach((e, k) => { crece.unobserve(e.target); e.target.getAnimations().forEach((a) => { a.effect.updateTiming({ delay: Math.min(k, 12) * 30 }); a.play(); }); }));
let barras = new Map();
new MutationObserver(() => {
  const antes = barras; barras = new Map();
  document.querySelectorAll('#app :is(.nivel,.bv)').forEach((x) => {
    if (!x.offsetWidth || x.closest('.sale1')) return;
    const f = x.closest('tr,li'), w = +x.style.getPropertyValue('--w'), c = f.querySelector('td,span'), k = (c.querySelector('button') || c).firstChild.data, w0 = antes.get(k) ?? 0;
    barras.set(k, w); if (w === w0 || quieto()) return;
    x.animate([{ backgroundSize: `${w0 * 100}% 100%` }, { backgroundSize: `${w * 100}% 100%` }], { duration: 700, easing: SUAVE, fill: 'backwards' }).pause(); crece.observe(x);
  });
}).observe(document.getElementById('app'), { childList: true, subtree: true });
arranca(PAGS);
const pintaPagina = pintar;
pintar = () => { const y = document.querySelector('.pag,.fin')?.scrollTop; pintaPagina(); if (CON_PANEL[PANTALLA]) document.getElementById('app').dataset.pag = CON_PANEL[PANTALLA][0]; const p = document.querySelector('.pag,.fin'); if (p && y) p.scrollTop = y; const on = p?.querySelector('main>.pild [aria-pressed=true]'); if (on) on.parentNode.scrollLeft = on.offsetLeft - on.parentNode.offsetLeft - 60; pintaPanel(); };
/* Cambiar de opción desliza lo que depende de ella, como cambiar de escritorio en una Mac: hacia la derecha si la opción está a la derecha. Lo que es igual antes y después no se mueve. */
const DESL = { duration: 460, easing: SUAVE, fill: 'backwards' };
const siguen = (x) => { const r = []; while ((x = x.nextElementSibling)) if (!x.classList.contains('sale1')) r.push(x); return r; };
/* Qué cambia con cada menú. Los demás (forma de pago, categoría) solo mueven su pastilla: son un dato que se captura, no otra vista. */
const depende = (n) => { const una = (q) => [...document.querySelectorAll(q)].slice(0, 1), p = document.getElementById('app').dataset.pag;
  if (n.matches('main>.subn,.cpo>.pild')) return siguen(n);
  if (n.matches('[data-pag=dividir] .ctrl>.pild:first-child')) return siguen(n.parentNode);
  if (n.matches('.por1>.pild')) return una('.hoja1 .tb');
  if (p === 'inventario' && n.matches('main>.pild') || p === 'costos' && n.matches('.ctrl>.pild')) return una('main>.papel>.tb');
  return n.matches('[data-pag=personal] .cabp .pild') ? una('.lisw>.lisp') : []; };
const menus = () => new Map([...document.querySelectorAll('#app :is(.nav,.abajo,.subn,.pild,.cats),.panel[open] .pild')].filter((n) => n.offsetWidth && !n.closest('.sale1')).map((n) => {
  const bs = [...n.querySelectorAll(':scope>button')], c = bs.findIndex((b) => b.getAttribute('aria-current') || b.getAttribute('aria-pressed') === 'true'), tras = depende(n);
  return [bs.map((b) => b.textContent).join(), { n, bs, c, w: bs[c]?.offsetWidth, sx: n.scrollLeft, y: n.getBoundingClientRect().top, tras, cajas: tras.map((x) => x.getBoundingClientRect()), alto: tras[0]?.parentNode.offsetHeight }]; }));
/* La pastilla viaja: una copia del menú, toda marcada, que solo se ve por una ventana que va de una opción a la otra. */
const viaja = (a, z) => {
  const { n, bs } = z, b = bs[z.c], m = document.createElement('div'), H = n.scrollHeight, W = n.scrollWidth, rg = getComputedStyle(n).getPropertyValue('--rg') || '99px', v = (x, w) => `inset(${x.offsetTop}px ${W - x.offsetLeft - w}px ${H - x.offsetTop - x.offsetHeight}px ${x.offsetLeft}px round ${rg})`, marca = b.getAttribute('aria-current') ? ['aria-current', 'page'] : ['aria-pressed', 'true'];
  m.className = 'guia'; m.inert = true; m.style.cssText = `width:${W}px;height:${H}px`;
  m.append(...bs.map((x) => { const k = x.cloneNode(true); delete k.dataset.acc; delete k.dataset.v; k.setAttribute(...marca); k.style.cssText = `left:${x.offsetLeft}px;top:${x.offsetTop}px;width:${x.offsetWidth}px;height:${x.offsetHeight}px`; return k; }));
  n.append(m); b.classList.add('aun');
  m.animate([{ clipPath: v(bs[a.c], a.w) }, { clipPath: v(b, b.offsetWidth) }], { ...DESL, duration: n.matches('.nav,.abajo') ? 300 : 460, fill: 'both' }).onfinish = () => { m.remove(); b.classList.remove('aun'); };
};
const desliza = (a, z, pagA) => {
  let i = 0; while (a.tras[i] && z.tras[i] && a.tras[i].outerHTML === z.tras[i].outerHTML) i++;
  const viejos = a.tras.slice(i), nuevos = z.tras.slice(i); if (!viejos.length && !nuevos.length) return;
  const padre = (nuevos[0] || z.n).parentNode, hoja = padre.matches('.papel,.lisw'), host = padre.matches('main') ? padre.parentNode : padre, P = host.getBoundingClientRect(), W = host.clientWidth, s = z.c > a.c ? 1 : -1, dy = hoja ? 0 : a.y - z.y, caja = a.cajas[i];
  host.classList.add('desl');
  if (caja) {
    const g = document.createElement('div'); g.className = 'sale1'; g.inert = true; g.dataset.pag = pagA; g.append(...viejos);
    g.style.cssText = `top:${(hoja ? nuevos[0].getBoundingClientRect() : caja).top - P.top + host.scrollTop}px;left:${caja.left - P.left}px;width:${caja.width}px;gap:${getComputedStyle(padre).rowGap}`;
    host.append(g); g.animate([{ transform: 'none' }, { transform: `translateX(${-s * W}px)` }], { ...DESL, fill: 'both' }).onfinish = () => { g.remove(); host.classList.remove('desl'); };
  }
  nuevos.forEach((x) => x.animate([{ transform: `translate(${s * W}px,${dy}px)` }, { transform: 'none' }], DESL));
  if (dy) [z.n, ...z.tras.slice(0, i)].forEach((x) => x.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], DESL));
  if (hoja && a.alto !== padre.offsetHeight) padre.animate([{ height: a.alto + 'px' }, { height: padre.offsetHeight + 'px' }], DESL);
};
const pintaTodo = pintar;
pintar = () => {
  const antes = menus(), pagA = document.getElementById('app').dataset.pag, cabA = document.querySelector('.cabp')?.outerHTML;
  pintaTodo();
  let ya = false;
  menus().forEach((z, k) => {
    const a = antes.get(k); if (!a) return;
    const fin = z.n.matches('.subn') ? z.n.scrollLeft : Math.max(0, z.bs[z.c]?.offsetLeft - 60 || 0); if (z.n.scrollWidth > z.n.clientWidth) z.n.scrollLeft = a.sx;
    if (a.c === z.c || a.c < 0 || z.c < 0) return;
    if (z.n.scrollWidth > z.n.clientWidth) z.n.scrollTo({ left: fin, behavior: quieto() ? 'auto' : 'smooth' });
    if (quieto()) return;
    viaja(a, z);
    if (ya || z.n.matches('.nav,.abajo')) return; ya = true; desliza(a, z, pagA);
    const cab = document.querySelector('.cabp'); if (z.n.matches('.subn') && cab.outerHTML !== cabA) cab.querySelector('.fila').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
  });
};
/* Cambiar de sección en el menú principal es más corto que cambiar de pestaña: la página nueva entra 24 px y aparece. Las que cambian datos al abrirse (cobro, dividir…) siguen recargando. */
const SECCION = { ...Object.fromEntries(Object.entries(LUGAR).map(([n, p]) => [p, n])), ...Object.fromEntries(FIN1.map(([, p]) => [p, 'Finanzas'])), ...Object.fromEntries(SUBMENU.map(([, p]) => [p, 'Menú'])) };
const ORDEN = [...NAV1, 'Mesas', 'Caja', 'Mi turno'], orden = (p) => { const n = SECCION[p]; return ORDEN.indexOf(ORDEN.includes(n) ? n : 'Más'); };
const LIMPIO = { filtro: 'todo', rep: 'dia', gente: 'act', comp: '', con: null, per: [...UI.per], gf: GF0, nmes: 'dic 2026' };
navega = (p) => {
  if (!SECCION[p] || !SECCION[PANTALLA] || p === PANTALLA) return false;
  const otra = SECCION[p] !== SECCION[PANTALLA], s = orden(p) < orden(PANTALLA) ? -1 : 1;
  if (p === 'menu') PLATILLO.tripa.agotado = 'Agotado';
  Object.assign(UI, { panel: '', aviso: '', graf: null }, otra ? LIMPIO : {}); PANTALLA = p; pintar();
  if (otra) {
    const x = document.querySelector('#app>:is(.pag,.piso)'), [n1, n2] = document.querySelectorAll('.nav>button'), eje = n1.offsetWidth && n1.offsetLeft === n2.offsetLeft ? 'Y' : 'X'; x.scrollTop = 0;
    if (!quieto()) { const app = x.parentNode; app.classList.add('entra1'); x.animate([{ opacity: 0, transform: `translate${eje}(${s * 24}px)` }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,0,0,1)' }).onfinish = () => app.classList.remove('entra1'); }
  }
  [...document.querySelectorAll(otra ? ':is(.nav,.abajo)>[aria-current]' : '.subn>[aria-current]')].find((b) => b.offsetWidth)?.focus({ preventScroll: true });
  if (parent !== self) parent.postMessage({ pantalla: p, sigue: true, vuelve: window.name }, '*');
  return true;
};
if (CON_PANEL[PANTALLA]) { ACC.abre(CON_PANEL[PANTALLA][1]); pintar(); }
