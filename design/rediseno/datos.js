/* Datos y piezas para el resto de las páginas. Mismo restaurante ficticio. */
const hacia = (s) => `data-acc="ir" data-v="d${D}.html#${s}"`;
const pon = (k, v) => `type="button" data-acc="pon" data-v="${k}:${v}" aria-pressed="${String(UI[k]) === String(v)}"`;
const esc = (t) => String(t).replace(/[&<>"]/g, (x) => `&#${x.charCodeAt(0)};`);

/* ---- piezas de formulario ---- */
const campo = (l, v = '', o = {}) => `<label class="campo ${o.c || ''}"><span>${l}</span>${o.pre ? `<span class="pre"><i>${o.pre}</i>` : ''}<input type="${o.t || 'text'}" value="${esc(v)}" ${o.ph ? `placeholder="${esc(o.ph)}"` : ''} ${o.den != null ? `data-den="${o.den}"` : ''} ${o.num ? 'inputmode="decimal"' : ''} autocomplete="off">${o.pre ? '</span>' : ''}${o.ay ? `<small>${o.ay}</small>` : ''}</label>`;
const lista = (l, ops, act, o = {}) => `<label class="campo ${o.c || ''}"><span>${l}</span><select>${ops.map((x) => `<option ${x === act ? 'selected' : ''}>${x}</option>`).join('')}</select>${o.ay ? `<small>${o.ay}</small>` : ''}</label>`;
const teclas = (k, izq = '00') => `<div class="teclas">${[1, 2, 3, 4, 5, 6, 7, 8, 9, izq, 0, 'x'].map((t) => t === '' ? '<span></span>' : `<button data-acc="tecla" data-v="${k}:${t}" ${t === 'x' ? `aria-label="Borrar"` : ''}>${t === 'x' ? ic('borrar', 26) : t}</button>`).join('')}</div>`;
/* QR de muestra: sólo se ve como un QR, no lleva a ningún lado. */
const qr = (t = 260, col = 'currentColor') => { let s = 7, r = ''; const n = 29, ojo = (x, y) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([a, b]) => x >= a - 1 && x <= a + 7 && y >= b - 1 && y <= b + 7);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { s = (s * 1103515245 + 12345) % 2147483648; if (!ojo(x, y) && s / 2147483648 > 0.52) r += `M${x} ${y}h1v1h-1z`; }
  for (const [a, b] of [[0, 0], [n - 7, 0], [0, n - 7]]) r += `M${a} ${b}h7v7h-7zM${a + 1} ${b + 1}v5h5v-5zM${a + 2} ${b + 2}h3v3h-3z`;
  return `<svg class="qr" width="${t}" height="${t}" viewBox="0 0 ${n} ${n}" fill="${col}" fill-rule="evenodd" role="img" aria-label="Código QR de muestra"><path d="${r}"/></svg>`; };

/* ---- navegación del dueño ---- */
const NAVD = [['mesas', 'Mesas'], ['caja', 'Caja'], ['reportes', 'Reportes'], ['inventario', 'Inventario'], ['compras', 'Compras'], ['costos', 'Costos'], ['finanzas', 'Finanzas'], ['libro', 'Menú'], ['gente', 'Personal'], ['mas', 'Más']];
const LUGAR = { Mesas: 'mesas', Caja: 'caja', 'Mi turno': 'miturno', Impresoras: 'impresoras', Inventario: 'inventario', Costos: 'costos', Finanzas: 'finanzas', Menú: 'menu', Personal: 'personal', Dispositivos: 'dispositivos', Ajustes: 'ajustes' };
const navDe = (act, xs = NAVD) => (xs.some(([, n]) => n === act) ? xs : [...xs.slice(0, -1), [{ Dispositivos: 'tableta', Ajustes: 'ajustes', Impresoras: 'imprimir' }[act] || 'mas', act]]);
const irA = (n) => (LUGAR[n] ? hacia(LUGAR[n]) : '');
const SUBMENU = [['Platillos', 'menu'], ['Modificadores', 'modificadores'], ['Salón y mesas', 'zonas'], ['Estaciones', 'estaciones']];
/* Lo que se configura una vez vive en Más y Menú se queda con lo que se vende. */
const LOCAL = D === 3 ? SUBMENU.splice(2) : [];
Object.assign(LUGAR, Object.fromEntries(LOCAL));
const SUBGASTO = [['Gastos', 'gastos'], ['Costos fijos', 'fijos'], ['Nómina', 'nomina'], ['El mes', 'mes']];
const SUBFIN = [['Resumen', 'finanzas'], ['Desglose', 'desglose'], ['Gastos y nómina', 'gastos']];

/* ---- personas y tabletas ---- */
const GENTE = [['Marisol', 'Gerente'], ['Beto', 'Caja'], ['Ana', 'Mesero'], ['Chuy', 'Cocina'], ['Lupita', 'Mesero', true]].map(([n, r, sin]) => ({ n, r, sin }));
const CONPIN = GENTE.filter((g) => !g.sin);
const ROLES = ['Dueño', 'Admin', 'Gerente', 'Caja', 'Mesero', 'Cocina'];
const TABLETAS = [['Caja', 'Windows', '1 nov 2026, 09:00', 'hace un momento', 1], ['Salón', 'Android', '1 nov 2026, 09:12', 'hace 2 minutos', 1], ['Terraza', 'Android', '3 nov 2026, 17:40', 'hace 6 días', 0]].map(([n, so, v, c, ok]) => ({ n, so, v, c, ok }));

/* ---- caja: el turno de Beto ---- */
const TURNO = { fondo: 100000, movs: [['11:15', 'Salida', 'Pago a proveedor', -45000], ['12:30', 'Entrada', 'Cambio en monedas', 50000], ['13:05', 'Retiro', 'A la caja fuerte', -150000]].map(([h, t, m, v]) => ({ h, t, m, v })) };
const CORTE = { neta: 1248000, desc: 14000, cort: 4500, canc: 9500, nCanc: 2, prop: 84000, cerradas: 41, canceladas: 1, reabiertas: 0, formas: [['Efectivo', 523000], ['Tarjeta', 601000], ['Transferencia', 124000]] };
CORTE.iva = CORTE.neta - Math.round(CORTE.neta / 1.16);
CORTE.esperado = TURNO.fondo + CORTE.formas[0][1] + suma(TURNO.movs, (m) => m.v);
const DEN = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50];
UI.conteo = [0, 5, 6, 7, 5, 4, 2, 1, 2, 1, 0];
const contado = () => suma(DEN, (d) => d * UI.conteo[DEN.indexOf(d)]);
const difer = () => contado() - CORTE.esperado;

/* ---- cobro y división de la mesa 4 ---- */
Object.assign(UI, { pin: '33', metodo: 'Efectivo', prop: 10, rec: 100000, modo: 'platillo', partes: 3, ctas: [[2, 0, 1, 0, 0, 0], [0, 2, 1, 0, 1, 0], [1, 0, 1, 0, 0, 0]], act: 2, tort: '', extra: '', nota: '', cant: 1, monto: { capnomina: '2810000', capfijo: '89900', movimiento: '45000' }[PANTALLA] || '48000', catg: 'Insumos varios', forma: 'Efectivo', mov: 'Salida', filtro: 'todo' });
const METODOS = ['Efectivo', 'Tarjeta', 'Transferencia', 'Otro'];
const REFER = { Tarjeta: 'Últimos 4 dígitos o aprobación', Transferencia: 'Clave de rastreo', Otro: 'Concepto' };
const lineas = () => [...COMANDA.enviados, ...COMANDA.nuevos];
const propina = () => Math.round((total() * UI.prop) / 100);
const aCobrar = () => total() + propina();
const cambio = () => (UI.metodo === 'Efectivo' ? UI.rec - aCobrar() : 0);
const RAPIDOS = () => [aCobrar(), ...[10000, 50000, 100000].map((b) => Math.ceil(aCobrar() / b) * b)].filter((v, i, a) => a.indexOf(v) === i);
/* La cuenta se divide por pieza: ctas[k][i] es cuántas piezas de la línea i van en la cuenta k. Lo que falta sigue "por repartir". */
const conCant = (n) => lineas().map((l, i) => ({ ...l, i, cant: n(l, i) })).filter((l) => l.cant);
const deCuenta = (k) => conCant((_, i) => UI.ctas[k][i]);
const porRep = () => conCant((l, i) => l.cant - suma(UI.ctas, (c) => c[i]));
const monto = (ls) => suma(ls, (l) => l.cant * l.precio);
/* Partes iguales: los centavos que sobran van a la primera. */
const parte = (k) => Math.floor(total() / UI.partes) + (k === 0 ? total() % UI.partes : 0);
const vista = () => (UI.modo === 'platillo' ? UI.ctas.map((_, k) => ({ t: `Cuenta ${k + 1}`, m: monto(deCuenta(k)), ls: deCuenta(k) })) : Array.from({ length: UI.partes }, (_, k) => ({ t: `Parte ${k + 1}`, m: parte(k), ls: [] })));
const incompleta = () => UI.modo === 'platillo' && (porRep().length > 0 || UI.ctas.some((_, k) => !deCuenta(k).length));
const MAXCTAS = 8;
const TORT = [['Maíz', 0], ['Harina', 500]], EXTRA = [['Queso', 1500], ['Aguacate', 2000]], NOTAS = ['Sin cebolla', 'Sin cilantro', 'Sin salsa', 'Bien dorado', 'Empacar'];
const precioOp = () => UI.cant * (PLATILLO.bistec.precio + (UI.tort === 'Harina' ? 500 : 0) + (EXTRA.find((e) => e[0] === UI.extra)?.[1] || 0));
const mias = MESAS.filter((m) => m.quien === 'Ana');
const MIO = { ventas: 342000, cuentas: 9, mesas: 9 + mias.length, efectivo: 9600, tarjeta: 29000 };

/* ---- impresoras ---- */
const IMPRES = [['Cocina', '192.168.1.50:9100', 'Epson, 80 mm', 'Cocina'], ['Barra', '192.168.1.52:9100', 'Star (modo propio), 58 mm', 'Barra'], ['Caja', '192.168.1.51:9100', 'Epson, 80 mm', 'Cuenta y recibos']].map(([n, ip, m, de]) => ({ n, ip, m, de }));
const TRABAJOS = [['Comanda, mesa 6', '14:21', 'No se imprimió', 'Se acabó el papel.', 1], ['Cuenta, mesa 3', '14:18', 'Impreso', '', 0], ['Comanda, mesa 4', '13:43', 'Impreso', '', 0]].map(([t, h, e, por, mal]) => ({ t, h, e, por, mal }));

/* ---- menú del dueño ---- */
const CATS = MENU.map((c) => c.cat);
const GRUPOS = [['Tortilla', 'Obligatorio', 1, 1, TORT], ['Extras', 'Opcional', 0, 2, EXTRA], ['Tamaño', 'Obligatorio', 1, 1, [['Chica', 0], ['Grande', 1000]]]].map(([n, r, min, max, ops]) => ({ n, r, min, max, ops }));
const EDIT = PANTALLA === 'agotado' ? { ...PLATILLO.costilla, fuera: true } : { ...PLATILLO.pastor };
if (PANTALLA === 'agotado') PLATILLO.costilla.agotado = 'Agotado';
const ESTAC = [['Cocina', 'Cocina'], ['Barra', 'Barra']];
const MOT_CANC = ['El cliente cambió de opinión', 'Se capturó mal', 'Se acabó', 'Problema de calidad'], MOT_DESC = ['Cortesía de la casa', 'Queja del cliente', 'Comida de personal', 'Promoción'];

/* ---- inventario: [insumo, hay, unidad base, mínimo, valor, texto de lo que hay, texto del mínimo] ---- */
const MAXINV = { 'Aguacate Hass': [8000, '8 kg'], Ajo: [1000, '1 kg'], 'Bistec de res': [10000, '10 kg'], 'Carne al pastor (adobada)': [15000, '15 kg'], 'Cebolla blanca': [6000, '6 kg'], 'Chile serrano': [1000, '1 kg'], Cilantro: [1500, '1.5 kg'], 'Leche entera': [12000, '12 L'], 'Limón': [4000, '4 kg'], 'Piña': [6000, '6 kg'], 'Queso Oaxaca': [6000, '6 kg'], 'Salsa verde (preparada)': [6000, '6 kg'], Suadero: [15000, '15 kg'], 'Tomate verde': [6000, '6 kg'], 'Tortilla de harina': [2000, '2 kg'], 'Tortilla de maíz': [8000, '8 kg'], 'Cerveza Corona 355 ml': [144, '144 pza'], Arroz: [10000, '10 kg'], 'Azúcar': [6000, '6 kg'], Sal: [5000, '5 kg'] };
const cantInv = (q, u) => (u === 'pza' ? `${q} pza` : q >= 1000 ? `${+(q / 1000).toFixed(2)} ${u}` : `${+q.toFixed(2)} ${u === 'L' ? 'ml' : 'g'}`);
/* Los textos y el estado salen de las cifras, para que cambien al pedir, recibir o contar. */
const insumo = (i) => Object.defineProperties(i, Object.fromEntries(Object.entries({
  ht: () => (i.contar ? '—' : cantInv(i.h, i.u)), mt: () => cantInv(i.min, i.u), xt: () => cantInv(i.max, i.u), est: () => (i.contar ? 'neg' : i.h < i.min ? 'bajo' : ''),
}).map(([k, get]) => [k, { get }])));
const STOCK = [
  ['Refrigerador de cocina', [['Aguacate Hass', 700, 3000, 6230, '700 g', '3 kg'], ['Ajo', 660, 300, 5940, '660 g', '300 g'], ['Bistec de res', 3940, 3000, 82740, '3.94 kg', '3 kg'], ['Carne al pastor (adobada)', 11750, 5000, 229204, '11.75 kg', '5 kg'], ['Cebolla blanca', 3050, 2000, 7327, '3.05 kg', '2 kg'], ['Chile serrano', 410, 300, 1845, '410 g', '300 g'], ['Cilantro', 737.61, 500, 2950, '737.61 g', '500 g'], ['Leche entera', 6000, 4000, 15600, '6 L', '4 L'], ['Limón', 2330, 1000, 8156, '2.33 kg', '1 kg'], ['Piña', -505, 1500, -1112, '−505.4 g', '1.5 kg'], ['Queso Oaxaca', 2850, 2000, 39900, '2.85 kg', '2 kg'], ['Salsa verde (preparada)', 4970, 2000, 13338, '4.97 kg', '2 kg'], ['Suadero', 13000, 2000, 288600, '13 kg', '2 kg'], ['Tomate verde', 3400, 2000, 8840, '3.4 kg', '2 kg'], ['Tortilla de harina', 1220, 600, 7320, '1.22 kg', '600 g'], ['Tortilla de maíz', 4710, 2000, 10371, '4.71 kg', '2 kg']]],
  ['Barra', [['Cerveza Corona 355 ml', 126, 48, 226800, '126 pza', '48 pza']]],
  ['Bodega', [['Arroz', 7000, 2000, 18200, '7 kg', '2 kg'], ['Azúcar', 4500, 2000, 12600, '4.5 kg', '2 kg'], ['Sal', 4170, 1000, 5002, '4.17 kg', '1 kg']]],
].map(([l, xs]) => ({ l, xs: xs.map(([n, h, min, v, ht, mt]) => insumo({ n, h, min, max: MAXINV[n][0], u: /pza$/.test(mt) ? 'pza' : /L$/.test(mt) ? 'L' : 'kg', contar: h < 0 })) }));
const INSUMOS = STOCK.flatMap((s) => s.xs);
/* Existencia negativa es un registro incompleto: no se enseña la cifra. */
const ESTINV = { neg: 'Por contar', bajo: 'Bajo mínimo' }, cuantos = (e) => INSUMOS.filter((i) => i.est === e).length;
const filInv = () => [['todo', `Todo (${INSUMOS.length})`], ['bajo', `Bajo mínimo (${cuantos('bajo')})`], ['neg', `Por contar (${cuantos('neg')})`]];
/* La barra llena es el máximo; la raya, el mínimo. */
const medInv = (i) => `--w:${i.contar ? 0 : Math.min(1, i.h / i.max)};--m:${i.min / i.max}`;
const stockVisible = () => STOCK.map((s) => ({ ...s, xs: s.xs.filter((i) => UI.filtro === 'todo' || i.est === UI.filtro) })).filter((s) => s.xs.length);

/* ---- costeo: [platillo, categoría, precio, costo] ---- */
const COSTOS = [['Coca-Cola', 'Bebidas', 3000, 1400], ['Torta de pastor', 'Especialidades', 8000, 3449], ['Alambre de res', 'Especialidades', 14500, 6136], ['Agua mineral', 'Bebidas', 3000, 1200], ['Cerveza Corona', 'Bebidas', 4500, 1800], ['Tacos de suadero', 'Tacos', 7000, 2735], ['Gringa de pastor', 'Tacos', 8500, 3155], ['Tacos de bistec', 'Tacos', 7500, 2532], ['Platillo del día', 'Sin categoría', 7500, 2532], ['Volcán de pastor', 'Tacos', 4500, 1462], ['Tacos al pastor', 'Tacos', 6500, 1840], ['Tacos campechanos', 'Tacos', 7500, 2085], ['Tacos de longaniza', 'Tacos', 6500, 1614], ['Quesadilla de queso', 'Especialidades', 4500, 1101], ['Agua de horchata', 'Bebidas', 3500, 517], ['Agua de jamaica', 'Bebidas', 3500, 314], ['Agua de tamarindo', 'Bebidas', 3500, null]]
  .map(([n, cat, p, c]) => { const s = Math.round(p / 1.16); return { n, cat, p, c, iva: p - s, deja: c == null ? null : s - c }; });
const SINREC = 24;
const SUADERO = { ...COSTOS[5], sin: 6034, margen: 3299, conCom: 3015, ing: [['Suadero', '105 g', '$222.00 / kg', 2331], ['Tortilla de maíz', '90 g', '$22.02 / kg', 198], ['Salsa verde (preparada)', '30 g', '$26.84 / kg', 81], ['Cebolla blanca', '20 g', '$24.02 / kg', 48], ['Cilantro', '10 g', '$40.00 / kg', 40], ['Limón', '10.6 g', '$35.00 / kg', 37]], hist: [['1 ago 2026', '$185.00 por kg', 'Factura'], ['1 dic 2026', '$222.00 por kg', 'Compra']], prov: 'Carnes Selectas del Bajío' };
/* Lo que lleva cada platillo, de las recetas del restaurante demo: ingrediente, cantidad comprada (con merma), precio de compra y costo en centavos. */
const RECETAS = {
  'Tacos al pastor': [['Carne al pastor (adobada)', '69.4 g', '$195.00 / kg', 1353], ['Tortilla de maíz', '75 g', '$22.00 / kg', 165], ['Piña', '46.7 g', '$22.00 / kg', 103], ['Salsa verde (preparada)', '30 g', '$26.86 / kg', 81], ['Limón', '20 g', '$35.00 / kg', 70], ['Cebolla blanca', '16.7 g', '$24.00 / kg', 40], ['Cilantro', '7.1 g', '$40.00 / kg', 28]],
  'Tacos de bistec': [['Bistec de res', '102.3 g', '$210.00 / kg', 2148], ['Tortilla de maíz', '75 g', '$22.00 / kg', 165], ['Salsa verde (preparada)', '30 g', '$26.86 / kg', 81], ['Limón', '20 g', '$35.00 / kg', 70], ['Cebolla blanca', '16.7 g', '$24.00 / kg', 40], ['Cilantro', '7.1 g', '$40.00 / kg', 28]],
  'Tacos de suadero': [['Suadero', '105.9 g', '$222.00 / kg', 2351], ['Tortilla de maíz', '75 g', '$22.00 / kg', 165], ['Salsa verde (preparada)', '30 g', '$26.86 / kg', 81], ['Limón', '20 g', '$35.00 / kg', 70], ['Cebolla blanca', '16.7 g', '$24.00 / kg', 40], ['Cilantro', '7.1 g', '$40.00 / kg', 28]],
  'Tacos campechanos': [['Bistec de res', '56.8 g', '$210.00 / kg', 1193], ['Longaniza', '44.4 g', '$130.00 / kg', 578], ['Tortilla de maíz', '75 g', '$22.00 / kg', 165], ['Salsa verde (preparada)', '30 g', '$26.86 / kg', 81], ['Cebolla blanca', '16.7 g', '$24.00 / kg', 40], ['Cilantro', '7.1 g', '$40.00 / kg', 28]],
  'Tacos de longaniza': [['Longaniza', '100 g', '$130.00 / kg', 1300], ['Tortilla de maíz', '75 g', '$22.00 / kg', 165], ['Salsa verde (preparada)', '30 g', '$26.86 / kg', 81], ['Cebolla blanca', '16.7 g', '$24.00 / kg', 40], ['Cilantro', '7.1 g', '$40.00 / kg', 28]],
  'Gringa de pastor': [['Carne al pastor (adobada)', '97.8 g', '$195.00 / kg', 1908], ['Queso Oaxaca', '50 g', '$140.00 / kg', 700], ['Tortilla de harina', '70 g', '$60.00 / kg', 420], ['Piña', '33.3 g', '$22.00 / kg', 73], ['Salsa verde (preparada)', '20 g', '$26.86 / kg', 54]],
  'Volcán de pastor': [['Carne al pastor (adobada)', '48.9 g', '$195.00 / kg', 954], ['Queso Oaxaca', '30 g', '$140.00 / kg', 420], ['Tortilla de maíz', '30 g', '$22.00 / kg', 66], ['Aceite vegetal', '5 ml', '$45.00 / L', 22]],
  'Quesadilla de queso': [['Queso Oaxaca', '60 g', '$140.00 / kg', 840], ['Masa de maíz', '90 g', '$18.00 / kg', 162], ['Salsa verde (preparada)', '20 g', '$26.86 / kg', 54], ['Aceite vegetal', '10 ml', '$45.00 / L', 45]],
  'Alambre de res': [['Bistec de res', '204.5 g', '$210.00 / kg', 4296], ['Queso Oaxaca', '60 g', '$140.00 / kg', 840], ['Chorizo', '44.4 g', '$120.00 / kg', 533], ['Tortilla de maíz', '100 g', '$22.00 / kg', 220], ['Cebolla blanca', '55.6 g', '$24.00 / kg', 133], ['Chile jalapeño', '30 g', '$38.00 / kg', 114]],
  'Torta de pastor': [['Carne al pastor (adobada)', '119.6 g', '$195.00 / kg', 2332], ['Aguacate Hass', '57.1 g', '$89.00 / kg', 509], ['Pan telera', '1 pza', '$4.00 / pza', 400], ['Jitomate', '31.6 g', '$28.00 / kg', 88], ['Frijol negro', '25 g', '$32.00 / kg', 80], ['Cebolla blanca', '16.7 g', '$24.00 / kg', 40]],
  'Agua de horchata': [['Leche entera', '120 ml', '$26.00 / L', 312], ['Arroz', '35 g', '$26.00 / kg', 91], ['Azúcar', '30 g', '$28.00 / kg', 84], ['Canela en raja', '1 g', '$300.00 / kg', 30]],
  'Agua de jamaica': [['Flor de jamaica', '12 g', '$180.00 / kg', 216], ['Azúcar', '35 g', '$28.00 / kg', 98]],
  'Coca-Cola': [['Coca-Cola 355 ml', '1 pza', '$14.00 / pza', 1400]],
  'Agua mineral': [['Agua mineral 355 ml', '1 pza', '$12.00 / pza', 1200]],
  'Cerveza Corona': [['Cerveza Corona 355 ml', '1 pza', '$18.00 / pza', 1800]],
};
RECETAS['Platillo del día'] = RECETAS['Tacos de bistec'];
COSTOS.forEach((c) => console.assert(c.c == null || RECETAS[c.n]?.reduce((t, x) => t + x[3], 0) === c.c, 'receta', c.n));
/* Piezas vendidas del 7 al 13 de diciembre, en el orden de COSTOS. */
[210, 92, 84, 64, 190, 265, 176, 310, 60, 95, 612, 180, 120, 88, 152, 140, 60].forEach((u, k) => { const c = COSTOS[k]; c.u = u; c.tot = c.deja == null ? null : u * c.deja; });
FIN.platillos = [...COSTOS].sort((a, b) => b.tot - a.tot).slice(0, 5).map(({ n, u, tot }) => ({ n, u, v: tot }));

/* ---- reportes: la misma semana y la misma venta, repartida de cinco formas: [nombre, cuentas o piezas, venta] ---- */
const REP = {
  dia: ['Día', 'Cuentas', FIN.dias.map((d, k) => [`${d.d} ${d.f}`, [71, 73, 75, 81, 102, 116, 86][k], d.v])],
  hora: ['Hora', 'Cuentas', [[46, 14200], [88, 26900], [80, 24300], [41, 12600], [24, 7400], [29, 8900], [52, 15800], [81, 24600], [85, 26100], [53, 16300], [25, 7400]].map(([u, v], k) => [`${13 + k}:00`, u, v * 100])],
  platillo: ['Platillo', 'Vendidos', COSTOS.map((c) => [c.n, c.u, c.u * c.p]).sort((a, b) => b[2] - a[2])],
  mesero: ['Mesero', 'Cuentas', [['Ana', 257, 7840000], ['Beto', 203, 6190000], ['Lupita', 144, 4420000]]],
  forma: ['Forma de pago', 'Cuentas', [['Tarjeta', 278, 8890000], ['Efectivo', 268, 7730000], ['Transferencia', 58, 1830000]]],
};
REP.platillo[2].push(['Otros platillos', 121, FIN.ventas - suma(REP.platillo[2], (x) => x[2])]);
const NCTAS = 604;
/* Un corte por día: fondo de $1,000 más el efectivo vendido, contra lo contado. */
const CORTES = FIN.dias.map((d, k) => { const ef = [8300, 8700, 9300, 10200, 13600, 15900, 11300][k] * 100, dif = [0, -2000, 0, 0, 5000, -15000, 0][k]; return { id: k, f: `${d.d} ${d.f} dic`, q: k % 3 === 2 ? 'Ana' : 'Beto', v: d.v, fondo: 100000, ef, esp: 100000 + ef, dif, cont: 100000 + ef + dif }; });
Object.entries(REP).forEach(([k, [, u, xs]]) => { console.assert(suma(xs, (x) => x[2]) === FIN.ventas && xs.every((x) => x[2] > 0), 'reporte por ' + k); if (u === 'Cuentas') console.assert(suma(xs, (x) => x[1]) === NCTAS, 'cuentas por ' + k); });
console.assert(suma(CORTES, (c) => c.ef) === REP.forma[2][1][2], 'efectivo de los cortes');
const costosVis = () => COSTOS.filter((c) => UI.filtro !== 'sin' || c.c == null).sort((a, b) => b.deja - a.deja);
console.assert(COSTOS[5].deja === SUADERO.margen, 'ganancia de suadero', COSTOS[5].deja);

/* ---- desglose de la semana ---- */
const [INS, NOM, GAS, COM] = FIN.salidas.map((s) => s.v), SALEN = suma(FIN.salidas, (s) => s.v), PRIMO = INS + NOM;
const cien = (v) => Math.round((v / FIN.ventas) * 100) + '%';
const mm = (c, dec) => (c > 0 ? '+' : '') + pesos(c, !!dec);

/* ---- gastos de diciembre, vistos el lunes 21 ---- */
const GASTOS = [['18 dic', 'Insumos varios', 'Efectivo', 'Hielo', 35000], ['16 dic', 'Limpieza', 'Efectivo', 'Jabón, cloro y bolsas', 62000], ['12 dic', 'Mantenimiento', 'Tarjeta', 'Reparación del refrigerador', 150000], ['10 dic', 'Insumos varios', 'Efectivo', 'Hielo', 35000], ['4 dic', 'Mantenimiento', 'Efectivo', 'Fumigación', 50000], ['1 dic', 'Insumos varios', 'Efectivo', 'Hielo', 35000]].map(([f, c, p, n, v]) => ({ f, c, p, n, v }));
const FIJOS = [['Renta del local', 'Renta', 2900000], ['Luz', 'Luz, agua y gas', 665000]].map(([n, c, v]) => ({ n, c, v }));
const NOMINA = [['7 al 13 dic 2026', 2770000], ['30 nov al 6 dic 2026', 2450000], ['23 al 29 nov 2026', 2590000]];
let TGAS, TFIJ, FIJO_HOY, TNOM, RESMES, TMES;
const nomDic = () => NOMINA.filter(([s]) => s.includes(' dic '));
const recalcula = () => {
  TGAS = suma(GASTOS, (g) => g.v); TFIJ = suma(FIJOS, (g) => g.v); FIJO_HOY = Math.round((TFIJ / 31) * 20); TNOM = suma(nomDic(), (x) => x[1]);
  RESMES = [['Gastos', TGAS], ['Costos fijos, 20 de 31 días', FIJO_HOY], ['Nómina', TNOM]]; TMES = suma(RESMES, (x) => x[1]);
};
recalcula();
/* Los gastos de la semana del 7 al 13: siete días de los fijos y lo que se pagó esos días. */
const GASTOSEM = [...FIJOS.map((g) => [g.c, (g.v / 31) * 7]), ...['Mantenimiento', 'Insumos varios'].map((c) => [c, suma(GASTOS.filter((g) => g.c === c && parseInt(g.f) >= 7 && parseInt(g.f) <= 13), (g) => g.v)])];
const ESTADOR = [['Ventas', FIN.ventas], ['Insumos', INS], ['Margen bruto', FIN.ventas - INS, 'f'], ['Gastos', GAS], ...GASTOSEM.map(([n, v]) => [n, v, 'd']), ['Nómina', NOM], ['Comisiones', COM], ['Utilidad', FIN.ganancia, 'f']].map(([n, v, k = '']) => ({ n, v, k }));
/* De qué se compone cada salida de la semana. */
const DETSAL = {
  Insumos: [['Carnes Selectas del Bajío', 3490000], ['Verduras La Central', 960000], ['Distribuidora del Norte', 740000], ['Tortillería San Juan', 620000], ['Abarrotes del Centro', 470000]],
  Nómina: [['Cocina', 1240000], ['Meseros', 980000], ['Caja', 550000]],
  Gastos: GASTOSEM,
  Comisiones: [['Terminal de tarjeta', 370000]],
};
FIN.salidas.forEach((x) => console.assert(Math.round(suma(DETSAL[x.n], (y) => y[1])) === x.v, 'detalle de ' + x.n));
/* Los gastos del mes como etiqueta y cifra. */
const CIFGAS = () => [['Gastos de diciembre', pesos(TGAS), `${GASTOS.length} gastos`, 1], ...['Mantenimiento', 'Insumos varios'].map((c) => [c, pesos(suma(GASTOS.filter((g) => g.c === c), (g) => g.v))])];
const CATGAS = ['Mantenimiento', 'Insumos varios', 'Limpieza', 'Renta', 'Luz, agua y gas', 'Otros'], FORMAS = ['Efectivo', 'Tarjeta', 'Transferencia'];

Object.assign(ACC, {
  pon(kv) { const [k, v] = kv.split(':'); if (v === 'otra') return; UI[k] = String(UI[k]) === v && ['extra', 'nota', 'tort'].includes(k) ? '' : /^\d+$/.test(v) && k !== 'monto' ? +v : v; if (k === 'prop' && UI.rec < aCobrar()) UI.rec = RAPIDOS().at(-1); },
  tecla(kv) { const [k, t] = kv.split(':'), max = k === 'pin' ? 4 : 9; if (t === 'x') UI[k] = UI[k].slice(0, -1); else if ((UI[k] + t).length <= max) UI[k] += t; if (k === 'monto') UI[k] = String(+UI[k]); },
  toma(i) { if (porRep().some((l) => l.i === +i)) UI.ctas[UI.act][i]++; },
  suelta(v) { const [i, k] = v.split(':'); if (UI.ctas[k][i]) UI.ctas[k][i]--; UI.act = +k; },
  resto() { porRep().forEach((l) => { UI.ctas[UI.act][l.i] += l.cant; }); },
  activa(k) { UI.act = +k; },
  nueva() { if (UI.ctas.length < MAXCTAS) UI.act = UI.ctas.push(lineas().map(() => 0)) - 1; },
  quita(k) { UI.ctas.splice(k, 1); UI.act = Math.min(UI.act, UI.ctas.length - 1); },
  suma(k) { UI[k]++; }, resta(k) { UI[k] = Math.max(k === 'partes' ? 2 : 1, UI[k] - 1); },
});
document.addEventListener('change', (e) => { const d = e.target.dataset.den; if (d == null) return; UI.conteo[d] = Math.max(0, parseInt(e.target.value, 10) || 0); pintar(); });
if (['cobro', 'dividir'].includes(PANTALLA)) ACC.enviar();
if (['menu', 'platillo', 'agotado'].includes(PANTALLA)) PLATILLO.tripa.agotado = 'Agotado';

/* Las páginas se registran aquí y se pinta la que pide la URL. */
const arranca = (pags) => { pintar = () => { document.getElementById('app').innerHTML = pags[PANTALLA](); document.getElementById('app').dataset.pag = PANTALLA; const t = document.querySelector('#app nav:not([aria-label="Secciones"]) [aria-current=page]'), n = t && t.closest('nav'); if (n && n.scrollWidth > n.clientWidth) n.scrollLeft = t.offsetLeft - n.offsetLeft - 60; }; pintar(); };

console.assert(CORTE.esperado === 478000 && suma(CORTE.formas, (f) => f[1]) === CORTE.neta && contado() === 476000, 'corte', CORTE.esperado, contado());
console.assert(suma(vista(), (c) => c.m) + monto(porRep()) === total(), 'división');
console.assert(INSUMOS.every((i) => i.min < i.max && i.h <= i.max), 'máximos de inventario');
console.assert(suma(SUADERO.ing, (i) => i[3]) === SUADERO.c && SUADERO.sin - SUADERO.c === SUADERO.margen, 'costo', suma(SUADERO.ing, (i) => i[3]));
console.assert(Math.round(suma(GASTOSEM, (g) => g[1])) === GAS, 'gastos de la semana');
console.assert(TMES === 7887000, 'mes', TMES);
