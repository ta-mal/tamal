/* Datos ficticios (Taquería El Güero), estado y utilidades.
   El dinero va en centavos enteros. Las sumas se comprueban solas al final del archivo. */
let PANTALLA = location.hash.slice(1) || 'finanzas';
let navega = () => false; // puede cambiar de pestaña sin recargar
addEventListener('hashchange', () => navega(location.hash.slice(1)) || location.reload());
if (parent !== self) parent.postMessage({ pantalla: PANTALLA, vuelve: window.name }, '*'); // el visor sigue la navegación de adentro

const pesos = (c, dec = true) =>
  (c < 0 ? '−$' : '$') +
  (Math.abs(c) / 100).toLocaleString('es-MX', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 });
const p0 = (c) => pesos(c, false);
const pct = (a, b, d = 1) => ((a / b) * 100).toFixed(d) + '%';
const tiempo = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`);
const suma = (xs, f) => xs.reduce((a, x) => a + f(x), 0);

/* ---- menú ---- */
const MENU = [
  { cat: 'Tacos', items: [
    ['pastor', 'Tacos al pastor', 6500], ['bistec', 'Tacos de bistec', 7500], ['suadero', 'Tacos de suadero', 7000],
    ['campechanos', 'Tacos campechanos', 7500], ['longaniza', 'Tacos de longaniza', 6500], ['lengua', 'Tacos de lengua', 9500],
    ['tripa', 'Tacos de tripa', 8500, 'Agotado'], ['cachete', 'Tacos de cachete', 8000], ['costilla', 'Tacos de costilla', 8500],
    ['pollo', 'Tacos de pollo', 6500], ['gringa', 'Gringa de pastor', 8500], ['volcan', 'Volcán de bistec', 5500]] },
  { cat: 'Bebidas', items: [
    ['jamaica', 'Agua de jamaica', 3500], ['horchata', 'Agua de horchata', 3500], ['limon', 'Agua de limón', 3500],
    ['refresco', 'Refresco', 3500], ['cerveza', 'Cerveza', 4500], ['cafe', 'Café de olla', 3000]] },
  { cat: 'Postres', nota: '', items: [['flan', 'Flan napolitano', 4500], ['arroz', 'Arroz con leche', 4000], ['tresleches', 'Tres leches', 5500]] },
  { cat: 'Extras', nota: '', items: [['guacamole', 'Guacamole', 5500], ['queso', 'Queso fundido', 8500], ['cebollitas', 'Cebollitas', 3000], ['frijoles', 'Frijoles charros', 4000]] },
].map((c) => ({ ...c, items: c.items.map(([id, nombre, precio, agotado]) => ({ id, nombre, precio, agotado })) }));
const PLATILLO = Object.fromEntries(MENU.flatMap((c) => c.items).map((i) => [i.id, i]));

/* ---- comanda de la mesa 4 ---- */
const COMANDA = {
  folio: 'B-0017',
  enviados: [
    { cant: 4, nombre: 'Tacos al pastor', det: 'Maíz', precio: 6500, hora: '13:42' },
    { cant: 2, nombre: 'Tacos de bistec', det: 'Harina +$5.00 · Sin cebolla', precio: 8000, hora: '13:42' },
    { cant: 3, nombre: 'Agua de horchata', det: 'Grande +$10.00', precio: 4500, hora: '13:43' },
  ],
  nuevos: [
    { id: 'lengua', cant: 1, nombre: 'Tacos de lengua', det: 'Maíz', precio: 9500 },
    { id: 'jamaica', cant: 2, nombre: 'Agua de jamaica', det: '', precio: 3500 },
    { id: 'flan', cant: 1, nombre: 'Flan napolitano', det: '', precio: 4500 },
  ],
};
const total = () => suma([...COMANDA.enviados, ...COMANDA.nuevos], (l) => l.cant * l.precio);
const porEnviar = () => suma(COMANDA.nuevos, (l) => l.cant);
const sinIva = () => Math.round(total() / 1.16);

/* ---- mesas ---- est: libre | abierta | cuenta | pagando */
const MESAS = [
  { id: '1', area: 'Salón', lug: 2, est: 'abierta', quien: 'Ana', per: 2, min: 18, monto: 28500 },
  { id: '2', area: 'Salón', lug: 4, est: 'libre' },
  { id: '3', area: 'Salón', lug: 4, est: 'cuenta', quien: 'Ana', per: 4, min: 72, monto: 114000, hace: 6 },
  { id: '4', area: 'Salón', lug: 4, est: 'abierta', quien: 'Ana', per: 4, min: 42, monto: total(), sin: porEnviar() },
  { id: '5', area: 'Salón', lug: 4, est: 'libre' },
  { id: '6', area: 'Salón', lug: 6, est: 'abierta', quien: 'Beto', per: 6, min: 55, monto: 163000 },
  { id: '7', area: 'Salón', lug: 2, est: 'pagando', quien: 'Beto', per: 2, min: 48, monto: 39000, falta: 19500 },
  { id: '8', area: 'Salón', lug: 2, est: 'libre' },
  { id: 'T1', area: 'Terraza', lug: 2, est: 'abierta', quien: 'Beto', per: 2, min: 9, monto: 13000 },
  { id: 'T2', area: 'Terraza', lug: 4, est: 'cuenta', quien: 'Beto', per: 3, min: 65, monto: 74500, hace: 2 },
  { id: 'T3', area: 'Terraza', lug: 2, est: 'libre' },
  { id: 'T4', area: 'Terraza', lug: 4, est: 'libre' },
];
const LLEVAR = [
  { id: '31', min: 12, monto: 24500, est: 'lista' },
  { id: '32', min: 4, monto: 18000, est: 'preparando' },
];
const ocupadas = MESAS.filter((m) => m.est !== 'libre');
const libres = (a) => MESAS.filter((m) => m.area === a && m.est === 'libre').length;
/* Por cobrar descuenta lo que la mesa 7 ya pagó. */
const porCobrar = suma(ocupadas, (m) => m.falta ?? m.monto);
const ESTADO = { libre: 'Libre', abierta: 'Abierta', cuenta: 'Pidió la cuenta', pagando: 'Pagando' };

/* ---- finanzas: semana del 7 al 13 de diciembre ---- */
const FIN = {
  periodo: 'Del 7 al 13 de diciembre',
  ventas: 18450000,
  salidas: [
    { n: 'Insumos', v: 6280000 },
    { n: 'Nómina', v: 2770000 },
    { n: 'Gastos', v: 990000 },
    { n: 'Comisiones', v: 370000 },
  ],
  ganancia: 8040000,
  dias: [['Lun', 7, 1980000, 790000], ['Mar', 8, 2070000, 835000], ['Mié', 9, 2210000, 910000], ['Jue', 10, 2430000, 1025000],
    ['Vie', 11, 3240000, 1460000], ['Sáb', 12, 3790000, 1790000], ['Dom', 13, 2730000, 1230000]]
    .map(([d, f, v, g]) => ({ d, f, v, g })),
  platillos: [['Tacos al pastor', 312, 4600], ['Tacos de bistec', 210, 4800], ['Agua de horchata', 264, 2800], ['Tacos de lengua', 118, 5100], ['Gringa de pastor', 96, 5900]]
    .map(([n, u, c]) => ({ n, u, v: u * c })),
};

/* ---- íconos (trazo 2, 24×24) ---- */
const TRAZO = {
  tienda: '<path d="M4 10v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M3 10l2.2-6h13.6L21 10zM10 20v-5h4v5"/>',
  mesas: '<path d="M5 3.5v4.2a2.8 2.8 0 0 0 5.6 0V3.5M7.8 3.5v17M18.5 14V3.5c-2.6.6-4.2 3-4.2 6.5V14zM18.5 14v6.5"/>',
  caja: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  turno: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  reportes: '<path d="M3 3v16a2 2 0 0 0 2 2h16M8 17v-4M13 17V8M18 17V5"/>',
  inventario: '<path d="m21 8-9-5-9 5v8l9 5 9-5V8ZM3 8l9 5 9-5M12 13v8"/>',
  compras: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2 2h2l2.7 12.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L22 7H5"/>',
  finanzas: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
  alertas: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  mas: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  buscar: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  atras: '<path d="m15 18-6-6 6-6"/>', fuego: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>', der: '<path d="m9 18 6-6-6-6"/>', abajo: '<path d="m6 9 6 6 6-6"/>',
  enviar: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z"/>',
  bolsa: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4H6ZM3 6h18M16 10a4 4 0 0 1-8 0"/>',
  rayo: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>', candado: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  mas1: '<path d="M12 5v14M5 12h14"/>', menos: '<path d="M5 12h14"/>', check: '<path d="m5 12 5 5L20 7"/>',
  sube: '<path d="m22 7-8.5 8.5-5-5L2 17M16 7h6v6"/>', recibo: '<path d="M4 2v20l3-2 3 2 2-2 2 2 3-2 3 2V2l-3 2-3-2-2 2-2-2-3 2-3-2ZM8 9h8M8 14h5"/>',
  receta: '<path d="M4 19.5V5a2 2 0 0 1 2-2h14v18H6a2 2 0 0 1 0-4h14"/>', gente: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2M16 3.1a4 4 0 0 1 0 7.8M22 21v-2a4 4 0 0 0-3-3.9"/>',
  libro: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2ZM22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7Z"/>', costos: '<path d="M19 5 5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
  tableta: '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M11 18h2"/>', ajustes: '<path d="M3 6h10M17 6h4M3 12h4M11 12h10M3 18h12M19 18h2"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  imprimir: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6Z"/>', qr: '<path d="M3 3h6v6H3ZM15 3h6v6h-6ZM3 15h6v6H3ZM15 15h2v2h-2ZM21 15v6h-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>', arriba: '<path d="M12 19V5M5 12l7-7 7 7"/>', baja: '<path d="M12 5v14M19 12l-7 7-7-7"/>', borrar: '<path d="M9 5h12v14H9l-7-7ZM17 9l-5 6M12 9l5 6"/>', camara: '<path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/>', lapiz: '<path d="M4 20h4L20 8l-4-4L4 16Z"/>', aviso: '<path d="M12 3 2 20h20ZM12 10v4M12 17h.01"/>',
  billete: '<path d="M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
};
const ic = (n, t = 20) => `<svg width="${t}" height="${t}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TRAZO[n]}</svg>`;
const logo = (t = 32) => `<img src="logo.svg" width="${t}" height="${t}" alt="">`;

/* ---- interacción mínima: agregar, quitar, enviar, cambiar de categoría ---- */
const UI = { cat: 0 };
let pintar = () => {};
const ACC = {
  agrega(id) {
    const l = COMANDA.nuevos.find((x) => x.id === id && !x.nota);
    if (l) l.cant++;
    else { const p = PLATILLO[id]; COMANDA.nuevos.push({ id, cant: 1, nombre: p.nombre, det: MENU[0].items.includes(p) ? 'Maíz' : '', precio: p.precio }); }
  },
  mas(i) { COMANDA.nuevos[i].cant++; },
  menos(i) { if (--COMANDA.nuevos[i].cant === 0) COMANDA.nuevos.splice(i, 1); },
  nota(i) { const l = COMANDA.nuevos[i]; l.nota = !l.nota; l.det = l.nota ? [l.det, 'Sin cebolla'].filter(Boolean).join(' · ') : l.det.replace(/( · )?Sin cebolla/, ''); },
  enviar() { COMANDA.enviados.push(...COMANDA.nuevos.map((l) => ({ ...l, hora: '14:24' }))); COMANDA.nuevos = []; },
  cat(i) { UI.cat = +i; },
  ir(url) { location.href = url; },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-acc]');
  if (!b) return;
  const y = [...document.querySelectorAll('[data-scroll]')].map((n) => n.scrollTop);
  const { acc, v } = b.dataset;
  ACC[acc](v);
  if (acc === 'ir') return;
  pintar();
  document.querySelectorAll('[data-scroll]').forEach((n, i) => { n.scrollTop = y[i]; });
  if (acc === 'cat') document.getElementById('cat-' + v)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  document.querySelector(`[data-acc="${acc}"]${v != null ? `[data-v="${v}"]` : ''}`)?.focus({ preventScroll: true });
});
const aComanda = (d) => `data-acc="ir" data-v="d${d}.html#comanda"`;
const aMesas = (d) => `data-acc="ir" data-v="d${d}.html#mesas"`;

/* ---- la aritmética cuadra o la consola lo dice ---- */
console.assert(total() === 76500, 'comanda', total());
console.assert(FIN.ventas - suma(FIN.salidas, (s) => s.v) === FIN.ganancia, 'ganancia');
console.assert(suma(FIN.dias, (d) => d.v) === FIN.ventas && suma(FIN.dias, (d) => d.g) === FIN.ganancia, 'días');
console.assert(suma([...FIN.salidas.map((s) => s.v), FIN.ganancia], (v) => Math.round((v / FIN.ventas) * 100)) === 100, 'porcentajes');
