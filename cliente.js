// Vista del comitente: simple y de solo lectura. Inicio, Portafolio y Calendario de pagos, con
// selector de moneda (ARS / USD MEP / USD CCL). La usa el cliente al entrar y el productor
// con "Ver como cliente". Los montos salen de la misma posición que informa Gallo.

const clienteVista = { id: null, tab: "inicio", staff: false, cal: null, moneda: "ARS" };
try { clienteVista.moneda = sessionStorage.getItem("monedaCli") || "ARS"; } catch (e) { /* sin storage */ }
// Estado de las pantallas nuevas: filtros del calendario, modo del cashflow y filtros de Actividad.
Object.assign(clienteVista, { calTipo: "Todos", cashModo: "grafico", cashTicker: "", dia: null, act: { q: "", tipo: "Todos", desde: "", hasta: "", n: 25 }, rend: { periodo: "mes", desde: "", hasta: "" } });

let ACT = null;                   // movimientos del comitente: [{ f, a, m, t, c, q, p, n }]
let ACT_ESTADO = "pendiente";      // pendiente | cargando | listo

let COBROS = null;                 // rentas y amortizaciones YA cobradas (filas RTA de Gallo): [{ id, f, t, e, m, i }]
let COBROS_ESTADO = "pendiente";   // pendiente | cargando | listo | error
let COBROS_ERROR = "";             // por qué no se pudieron cargar (se muestra en los calendarios)
let COBROS_INTENTO = 0;            // hora del último intento fallido (se reintenta pasados 15 s)

async function cargarCobros() {
  if (COBROS_ESTADO === "error" && Date.now() - COBROS_INTENTO > 15000) COBROS_ESTADO = "pendiente"; // reintenta al volver a abrir el calendario
  if (COBROS_ESTADO !== "pendiente") return;
  COBROS_ESTADO = "cargando";
  let lista = null, error = "";
  if (!(sesion && sesion.token)) error = ""; // sin sesión en vivo (demo): no hay cobros reales y no es un error
  else {
    try {
      const r = await fetch("/api/cobros", { headers: { Authorization: "Bearer " + sesion.token } });
      if (r.status === 404) error = "El servidor todavía no tiene la ruta de cobros: reinicialo (iniciar.bat) para que tome la actualización.";
      else {
        const j = await r.json();
        if (j.ok) lista = j.cobros; else error = j.error || "El servidor no pudo traer los cobros.";
      }
    } catch (e) { error = "No se pudo consultar el servidor de cobros."; }
  }
  if (error) { COBROS_ESTADO = "error"; COBROS_ERROR = error; COBROS_INTENTO = Date.now(); COBROS = []; }
  else { COBROS = lista || []; COBROS_ESTADO = "listo"; COBROS_ERROR = ""; }
  if (clienteVista.id) renderCliente();
  else if (typeof vistaActual !== "undefined" && vistaActual === "calendario") renderCalendario(getClientes());
}

// Gallo nombra la misma especie con sufijo D/C/O según la plaza (AL30, AL30D): para cruzar cobros y cronograma se compara la base.
const baseTicker = t => { const T = String(t).toUpperCase(); return "DCO".includes(T.slice(-1)) && !/\d/.test(T.slice(-1)) ? T.slice(0, -1) : T; };

// Lo ya cobrado por la cuenta, como eventos del calendario. El monto en dólares se pasa a pesos al tipo de cambio de hoy (solo para sumar y mostrar).
function eventosCobrados(cli) {
  const tc = cli.tc || 0, hoy = todayStr(), tiene = {};
  posicionesCliente(cli).forEach(p => { tiene[baseTicker(p.t)] = p; });
  return (COBROS || []).filter(c => c.id === cli.id && c.f <= hoy).map(c => {
    const p = tiene[baseTicker(c.t)];
    return { t: c.t, n: p ? p.n : String(c.e || "").replace(/^[A-Z0-9]{2,8}\s*-\s*/, ""), fecha: c.f, tipo: "Cobrado", cobrado: true, mon: c.m, orig: c.i, ars: c.m === "USD" ? c.i * tc : c.i, vn: null, clase: p ? claseActivo(p) : "Bono" };
  });
}

let PAGOS = null;            // { bonistas: { SIMBOLO: [[fecha, cupon, amort, moneda]] }, ons: { BASE: { moneda, flujos } } }
let PAGOS_ESTADO = "pendiente"; // pendiente | cargando | listo | error

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const PALETA = ["#0e3852", "#4ab0ce", "#221d58", "#17567a", "#93a3b0", "#b3dcea", "#7a8cc7", "#44606e", "#c7d9ff"]; // paleta de marca Equanima

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// ---------- Monedas ----------

// Todo se calcula en pesos y se convierte al final. MEP = tipo de cambio de Gallo para esta cuenta;
// CCL = ese mismo tipo de cambio ajustado por la brecha CCL/MEP del día (dolarapi).
function tasasCliente(cli) {
  const tc = cli.tc || 0;
  const bolsa = MERCADO.dolares.find(d => d.casa === "bolsa");
  const ccl = MERCADO.dolares.find(d => d.casa === "contadoconliqui");
  const cclRate = tc && bolsa && ccl && bolsa.venta ? tc * ccl.venta / bolsa.venta : tc;
  return { ARS: 1, MEP: tc, CCL: cclRate };
}

function monedaEfectiva(cli) {
  const t = tasasCliente(cli);
  return t[clienteVista.moneda] ? clienteVista.moneda : "ARS";
}

function convertir(cli, ars) {
  const m = monedaEfectiva(cli);
  return ars / tasasCliente(cli)[m];
}

function fmtMon(cli, ars, opts = {}) {
  const m = monedaEfectiva(cli);
  const v = convertir(cli, ars);
  const dec = opts.dec !== undefined ? opts.dec : (m === "ARS" ? (Math.abs(v) < 100 ? 2 : 0) : 2);
  return (v < 0 ? "-" : "") + (m === "ARS" ? "$ " : "USD ") + fmtMoney(Math.abs(v), dec);
}

// ---------- Posiciones y pagos ----------

// Efectivo en dólares por cuenta de Gallo: USD MEP y USD cable (cada una con su tipo de cambio).
// `ars` es lo que informa Gallo en pesos (exacto); sin el desglose (datos de ejemplo) todo se toma como MEP.
function saldosDolares(cli) {
  const d = cli.dolares || {}, tc = cli.tc || 0;
  if (d.mep || d.cable) {
    const m = d.mep || {}, c = d.cable || {};
    return { mep: m.efectivoUSD || 0, cable: c.efectivoUSD || 0, mepARS: m.efectivoARS || 0, cableARS: c.efectivoARS || 0,
      ars: (m.efectivoARS || 0) + (c.efectivoARS || 0), tieneCable: !!(c.efectivoUSD || c.valorARS) };
  }
  const usd = d.cuentaCorrienteUSD || 0;
  return { mep: usd, cable: 0, mepARS: usd * tc, cableARS: 0, ars: usd * tc, tieneCable: false };
}

function posicionesCliente(cli) {
  const lista = [];
  [["ARS", cli.detallePesos], ["USD", cli.detalleDolares]].forEach(([mon, arr]) => (arr || []).forEach(p => {
    const c = calcPosicion(p);
    const fx = mon === "USD" ? (p.tcPos || cli.tc || 0) : 1;
    lista.push({ ...p, mon, importe: c.importe, varPct: c.varPct, ars: c.importe * fx });
  }));
  return lista.filter(p => Math.abs(p.ars) > 0.5).sort((a, b) => b.ars - a.ars);
}

async function cargarPagosCliente() {
  cargarCobros();
  if (PAGOS_ESTADO !== "pendiente") return;
  PAGOS_ESTADO = "cargando";
  let data = null;
  try {
    if (sesion && sesion.token) {
      const r = await fetch("/api/pagos", { headers: { Authorization: "Bearer " + sesion.token } });
      const j = await r.json();
      if (j.ok && (j.bonistas || j.ons)) data = j;
    }
  } catch (e) { /* sin backend: se usa la copia estática */ }
  if (!data) {
    try { const r = await fetch("pagos.json"); if (r.ok) data = await r.json(); } catch (e) { /* sin copia */ }
  }
  PAGOS = data;
  PAGOS_ESTADO = data ? "listo" : "error";
  if (clienteVista.id) renderCliente();
}

// Cronograma por 100 VN de una especie. Gallo usa sufijo D/C/O según la plaza (MEP/CCL/pesos), el
// cronograma es el mismo, así que se prueba el ticker exacto y después la base con cada sufijo.
function flujosDe(t) {
  if (!PAGOS) return null;
  const T = String(t).toUpperCase();
  const base = "DCO".includes(T.slice(-1)) && !/\d/.test(T.slice(-1)) ? T.slice(0, -1) : T;
  const b = PAGOS.bonistas || {}, o = PAGOS.ons || {};
  const deBonistas = arr => arr.map(f => ({ fecha: f[0], cupon: f[1], amort: f[2], mon: f[3] }));
  const deOns = x => x.flujos.map(f => ({ fecha: f[0], cupon: f[1], amort: f[2], mon: x.moneda }));
  if (b[T]) return deBonistas(b[T]);
  // Bopreal: Gallo los llama BPOD7, bonistas BPD7D.
  const bop = T.replace(/^BPO([A-D]\d)$/, "BP$1D");
  if (bop !== T && b[bop]) return deBonistas(b[bop]);
  if (o[base]) return deOns(o[base]);
  for (const s of ["D", "C", "O"]) if (b[base + s]) return deBonistas(b[base + s]);
  if (o[T]) return deOns(o[T]);
  return null;
}

// Pagos de bonos que ya vencieron (los guarda el servidor: el feed de bonistas los saca apenas pasan).
function flujosPasadosDe(t) {
  const P = (PAGOS && PAGOS.pasados) || {}, T = String(t).toUpperCase(), base = baseTicker(T);
  const bop = T.replace(/^BPO([A-D]\d)$/, "BP$1D");
  for (const k of [T, bop, base + "D", base + "C", base + "O"]) if (P[k]) return P[k].map(f => ({ fecha: f[0], cupon: f[1], amort: f[2], mon: f[3] }));
  return [];
}

// Días hacia atrás en los que un pago vencido sin cobro acreditado sigue en el calendario como "a confirmar".
const DIAS_A_CONFIRMAR = 30;

// Pagos de la cartera: cantidad (VN) x flujo por 100 VN. Por defecto, los que vienen; con pasadosDias, también los vencidos hace hasta esa cantidad de días.
function pagosCliente(cli, opc = {}) {
  const hoy = todayStr();
  const desde = opc.pasadosDias ? new Date(Date.now() - opc.pasadosDias * 86400000).toISOString().slice(0, 10) : hoy;
  const tc = cli.tc || 0;
  const salida = [];
  posicionesCliente(cli).forEach(p => {
    if (p.c <= 0) return;
    let fl = flujosDe(p.t) || [];
    if (opc.pasadosDias) { const ya = new Set(fl.map(f => f.fecha)); fl = fl.concat(flujosPasadosDe(p.t).filter(f => !ya.has(f.fecha))); }
    if (!fl.length) return;
    fl.filter(f => f.fecha >= desde && (f.cupon > 0 || f.amort > 0)).forEach(f => {
      const fx = f.mon === "USD" ? tc : 1;
      const cupon = p.c * f.cupon / 100 * fx, amort = p.c * f.amort / 100 * fx;
      salida.push({ t: p.t, n: p.n, fecha: f.fecha, cupon, amort, ars: cupon + amort, vn: p.c, mon: f.mon, cuponOrig: p.c * f.cupon / 100, amortOrig: p.c * f.amort / 100, clase: claseActivo(p), pasado: f.fecha < hoy });
    });
  });
  return salida.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.t.localeCompare(b.t));
}

// Pagos que ya vencieron y todavía no tienen su cobro acreditado en Gallo (se compara con los cobros reales de la cuenta, ±5 días).
function pagosPorConfirmar(cli, cobros) {
  const hay = (t, f) => (cobros || []).some(c => baseTicker(c.t) === baseTicker(t) && Math.abs(Date.parse(c.f) - Date.parse(f)) <= 5 * 86400000);
  return pagosCliente(cli, { pasadosDias: DIAS_A_CONFIRMAR }).filter(p => p.pasado && !hay(p.t, p.fecha));
}

function fmtFecha(f) {
  const [y, m, d] = f.split("-");
  return `${d}/${m}/${y}`;
}

function tipoPago(p) {
  if (p.cupon > 0 && p.amort > 0) return "Cupón y amortización";
  return p.amort > 0 ? "Amortización" : "Cupón";
}

// Clase de activo para mostrar (Docta: "Asset class"). Gallo en vivo trae el nombre; si no, se deduce.
function claseActivo(p) {
  const n = String(p.n || "").toUpperCase();
  if (/CEDEAR/.test(n)) return "Cedear";
  if (p.factorUnidad === 0.01 || (typeof BONOS !== "undefined" && BONOS.includes(p.t))) return "Bono";
  return "Acción";
}

// Cada pago se abre en eventos: un cupón y/o una amortización (así se filtra y se pinta por tipo).
function eventosPago(pagos, filtro) {
  const ev = [];
  pagos.forEach(p => {
    if (p.cupon > 0) ev.push({ ...p, tipo: "Cupón", ars: p.cupon, orig: p.cuponOrig });
    if (p.amort > 0) ev.push({ ...p, tipo: "Amortización", ars: p.amort, orig: p.amortOrig });
  });
  return (filtro && filtro !== "Todos" ? ev.filter(e => e.tipo === filtro) : ev)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.t.localeCompare(b.t) || a.tipo.localeCompare(b.tipo));
}

// Importe corto para celdas chicas: 438,7 k / 5,1 M, en la moneda elegida.
function fmtCorto(cli, ars) {
  const m = monedaEfectiva(cli), v = Math.abs(convertir(cli, ars));
  const pref = m === "ARS" ? "$ " : "USD ";
  if (v >= 1e9) return pref + (v / 1e9).toLocaleString("es-AR", { maximumFractionDigits: 2 }) + " B";
  if (v >= 1e6) return pref + (v / 1e6).toLocaleString("es-AR", { maximumFractionDigits: 2 }) + " M";
  if (v >= 1e3) return pref + (v / 1e3).toLocaleString("es-AR", { maximumFractionDigits: 1 }) + " k";
  return pref + v.toLocaleString("es-AR", { maximumFractionDigits: 0 });
}

const DIAS_LARGOS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
function fechaLarga(f) {
  const d = new Date(f + "T00:00:00");
  const s = `${DIAS_LARGOS[d.getDay()]} ${d.getDate()} de ${MESES[d.getMonth()].toLowerCase()} de ${d.getFullYear()}`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------- Fecha de corte de los pagos ----------
// El cupón o la amortización lo cobra quien tiene el papel liquidado al cierre de la fecha de corte, que por convención de este mercado es el
// día hábil anterior a la fecha de pago (se verificó con los precios: GD35D y AL30D empiezan a cotizar sin el cupón el 08/01 para el pago
// del 09/01; YM34D el 16/07 para el 17/07). Con liquidación a 24 horas, para llegar liquidado al corte hay que comprar el hábil anterior al
// corte; en contado inmediato, el mismo día del corte. Cada emisión puede fijar otra fecha de registro en su aviso de pago: esto es la regla
// general, no el dato de cada prospecto.
// Feriados nacionales y días puente (los que cierran el mercado), cargados a mano. Hay que sumar los de 2028 y los puentes que se decreten.
const FERIADOS_AR = new Set([
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-03-23", "2026-03-24", "2026-04-02", "2026-04-03", "2026-05-01", "2026-05-25", "2026-06-15",
  "2026-07-09", "2026-07-10", "2026-08-17", "2026-10-12", "2026-11-23", "2026-12-07", "2026-12-08", "2026-12-25",
  "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-24", "2027-03-26", "2027-04-02", "2027-05-25", "2027-06-21", "2027-07-09", "2027-08-16",
  "2027-10-11", "2027-12-08",
]);
function esHabilAR(iso) { const w = new Date(iso + "T12:00:00Z").getUTCDay(); return w !== 0 && w !== 6 && !FERIADOS_AR.has(iso); }
function habilAnteriorAR(iso, n = 1) {
  let d = new Date(iso + "T12:00:00Z");
  while (n > 0) { d = new Date(d.getTime() - 864e5); if (esHabilAR(d.toISOString().slice(0, 10))) n--; }
  return d.toISOString().slice(0, 10);
}
const fechaCorte = pago => habilAnteriorAR(pago, 1);
const ultimaCompra24 = pago => habilAnteriorAR(fechaCorte(pago), 1);
// "miércoles 09/12/2026"
function fechaCortaDia(iso) { return `${DIAS_LARGOS[new Date(iso + "T12:00:00Z").getUTCDay()]} ${fmtFecha(iso)}`; }

async function cargarActividadCliente() {
  if (ACT_ESTADO !== "pendiente") return;
  ACT_ESTADO = "cargando";
  let lista = null;
  try {
    if (sesion && sesion.token) {
      const r = await fetch("/api/actividad/" + encodeURIComponent(clienteVista.id), { headers: { Authorization: "Bearer " + sesion.token } });
      const j = await r.json();
      if (j.ok) lista = j.movimientos;
    }
  } catch (e) { /* sin backend: no hay actividad que mostrar */ }
  if (!lista && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    // Prueba local sin backend: lee la copia local actividad.json (está en .gitignore, no se publica).
    try { const r = await fetch("actividad.json"); if (r.ok) lista = (await r.json())[clienteVista.id] || null; } catch (e) { /* sin copia */ }
  }
  ACT = lista || [];
  ACT_ESTADO = "listo";
  if (clienteVista.id) renderCliente();
}

// ---------- Navegación ----------

function abrirVistaCliente(id, staff) {
  clienteVista.id = id;
  clienteVista.staff = !!staff;
  clienteVista.tab = "inicio";
  clienteVista.cal = null;
  Object.assign(clienteVista, { calTipo: "Todos", cashModo: "grafico", cashTicker: "", dia: null, act: { q: "", tipo: "Todos", desde: "", hasta: "", n: 25 }, rend: { periodo: "mes", desde: "", hasta: "" } });
  ACT = null; ACT_ESTADO = "pendiente";
  document.getElementById("app").style.display = "none";
  document.getElementById("clienteApp").style.display = "block";
  document.body.style.background = "#edf1f4";
  window.scrollTo(0, 0);
  cargarPagosCliente();
  cargarActividadCliente();
  actualizarCuentaEnVivo(id);
  renderCliente();
}

function cerrarVistaCliente() {
  clienteVista.id = null;
  document.getElementById("clienteApp").style.display = "none";
  document.body.style.background = "";
  document.getElementById("app").style.display = "flex";
}

function cvTab(t) { clienteVista.tab = t; renderCliente(); window.scrollTo(0, 0); }
function cvMoneda(m) {
  clienteVista.moneda = m;
  try { sessionStorage.setItem("monedaCli", m); } catch (e) { /* sin storage */ }
  renderCliente();
}
function cvMes(delta) {
  const c = clienteVista.cal;
  const d = new Date(c.y, c.m + delta, 1);
  clienteVista.cal = { y: d.getFullYear(), m: d.getMonth() };
  renderCliente();
}
function cvIrMes(y, m) { clienteVista.cal = { y, m }; clienteVista.tab = "calendario"; renderCliente(); window.scrollTo(0, 0); }

// ---------- Render ----------

function renderCliente() {
  if (!clienteVista.id) return;
  const el = document.getElementById("clienteApp");
  const cli = getClientes().find(c => c.id === clienteVista.id);
  if (!cli) { el.innerHTML = `<p style="padding:30px">No se encontró la cuenta.</p>`; return; }
  const tasas = tasasCliente(cli);
  const mon = monedaEfectiva(cli);
  const tabs = [["inicio", "Inicio"], ["portafolio", "Portafolio"], ["rendimiento", "Rendimiento"], ["actividad", "Actividad"], ["calendario", "Calendario"]];
  const monedas = [["ARS", "ARS"], ["MEP", "USD MEP"], ["CCL", "USD CCL"]];

  let cuerpo = "";
  if (clienteVista.tab === "portafolio") cuerpo = cvPortafolio(cli);
  else if (clienteVista.tab === "rendimiento") cuerpo = cvRendimiento(cli);
  else if (clienteVista.tab === "actividad") cuerpo = cvActividad(cli);
  else if (clienteVista.tab === "calendario") cuerpo = cvCalendario(cli);
  else cuerpo = cvInicio(cli);

  el.innerHTML = `
    ${!clienteVista.staff && sesion && sesion.rolReal === "alyc" ? `<div class="cv-staff">Estás viendo la plataforma como cliente: ${esc(sesion.perfilNombre || "")} · <button onclick="cambiarPerfil()">Cambiar perfil</button></div>` : ""}
    ${clienteVista.staff ? `<div class="cv-staff">Estás viendo la cuenta como la ve el cliente · <button onclick="cerrarVistaCliente()">← Volver al panel</button></div>` : ""}
    <header class="cv-head">
      <a class="cv-brand" href="#" onclick="cvTab('inicio'); return false" aria-label="Equanima Securities, ir al inicio"><img class="ico" src="icono-equanima-blanco.svg" alt=""><img class="nom" src="logo-equanima-blanco.svg" alt="Equanima Securities"></a>
      ${!clienteVista.staff && sesion && sesion.comitenteIds && sesion.comitenteIds.length > 1 ? `<select class="cv-cta" onchange="abrirVistaCliente(this.value, false)" aria-label="Cuenta">${sesion.comitenteIds.map(id => { const c = getClientes().find(x => x.id === id); return `<option value="${esc(id)}" ${id === clienteVista.id ? "selected" : ""}>${esc(id)}${c ? " · " + esc(titulo(c.nombre || "")) : ""}</option>`; }).join("")}</select>` : ""}
      <nav class="cv-tabs">${tabs.map(([k, n]) => `<button class="${clienteVista.tab === k ? "on" : ""}" ${clienteVista.tab === k ? "aria-current=\"page\"" : ""} onclick="cvTab('${k}')">${n}</button>`).join("")}</nav>
      <div class="cv-right">
        <div class="cv-mon">${monedas.map(([k, n]) => `<button class="${mon === k ? "on" : ""}" ${tasas[k] ? "" : "disabled"} onclick="cvMoneda('${k}')">${n}</button>`).join("")}</div>
        <span class="cv-vivo vivo-estado">${esc(VIVO.texto)}</span><button class="cv-act" onclick="actualizarCuentaEnVivo(clienteVista.id, true)" title="Actualizar ahora" aria-label="Actualizar ahora">↻</button>
        ${clienteVista.staff ? "" : `<button class="cv-salir" onclick="logout()">Salir</button>`}
      </div>
    </header>
    <main class="cv-main">${cuerpo}</main>
    <footer class="cv-foot">Equanima Securities · ALyC, CNV matrícula N° 191. ${cli.actualizado ? " Posición al " + new Date(cli.actualizado).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short", hour12: false }) + "." : ""} Información de solo lectura, tomada de tu cuenta; los valores son indicativos y pueden diferir de las liquidaciones.${PAGOS_ESTADO === "error" ? " No se pudo cargar el cronograma de pagos." : ""}</footer>`;
  if (clienteVista.tab === "inicio") {
    pintarPanelPL(document.getElementById("plHost"), clienteVista.id, "claro");
    // Si el panel no está trayendo justo el resultado de hoy, se pide aparte para el resumen.
    if (!resultadoHoy(cli) && !(PL.cargando && PL.id === cli.id && PL.desde === PL.hasta && PL.hasta === isoLocal(new Date()))) cargarHoy(cli.id);
  }
}

function cvTarjeta(titulo, cuerpo, accion) {
  return `<section class="cv-card"><div class="cv-card-h"><h3>${titulo}</h3>${accion || ""}</div>${cuerpo}</section>`;
}

// Resultado de la cartera: no realizado (tenencias abiertas contra su costo promedio) y realizado
// (operaciones cerradas cargadas desde el Activity). Todo en pesos; se convierte al mostrar.
function resultadosCliente(cli) {
  const tc = cli.tc || 0;
  let noReal = 0, costoAbierto = 0;
  posicionesCliente(cli).forEach(p => {
    if (!(p.co > 0)) return; // sin costo en Gallo: no entra al rendimiento
    const fx = p.mon === "USD" ? (p.tcPos || tc) : 1;
    const factor = p.c * (p.factorUnidad !== undefined ? p.factorUnidad : (BONOS.includes(p.t) ? 0.01 : 1));
    noReal += (p.importe - factor * p.co) * fx;
    costoAbierto += factor * p.co * fx;
  });
  const gan = cli.ganancias || [];
  let real = 0, costoReal = 0;
  gan.forEach(g => {
    const fx = (g.moneda || "ARS") === "USD" ? tc : 1;
    const costo = (parseFloat(g.costo) || 0) * fx;
    real += ((parseFloat(g.ventaRescate) || 0) * fx) - costo;
    costoReal += costo;
  });
  const fechas = gan.map(g => g.fecha).filter(Boolean).sort();
  return { noReal, costoAbierto, noRealPct: costoAbierto ? noReal / costoAbierto * 100 : null,
    real, realPct: costoReal ? real / costoReal * 100 : null, nOps: gan.length, desde: fechas[0] || null, tieneHistorial: gan.length > 0 };
}

function cvSigno(v) { return v > 0 ? "+" : ""; }
// Verde/rojo solo para ganancias o pérdidas; el cero va en gris.
function cvClaseRes(v) { return v < 0 ? "cv-rojo" : v > 0 ? "cv-verde" : "cv-gris"; }
// "Bosch, Marcelo Mariano" -> "Marcelo". Sin coma (empresas, otros formatos) queda el nombre completo.
function nombrePila(s) {
  const t = String(s || "").trim(), i = t.indexOf(",");
  if (i < 0) return titulo(t);
  return titulo(t.slice(i + 1).trim().split(/\s+/)[0] || t.slice(0, i));
}

function cvResultados(cli) {
  const r = resultadosCliente(cli);
  const monto = ars => `<div class="cv-cifra ${cvClaseRes(ars)}">${cvSigno(ars)}${fmtMon(cli, ars)}</div>`;
  const pct = p => (p !== null && p !== undefined ? `${cvSigno(p)}${fmtPct(p)} · ` : "");
  const total = r.noReal + (r.tieneHistorial ? r.real : 0);
  return `
    <section class="cv-card cv-pl">
      <div class="cv-card-h"><h3>Resultado acumulado</h3></div>
      <div class="cv-cifras">
        <div><span class="cv-etq">No realizado</span>${monto(r.noReal)}<span class="cv-sub">${pct(r.noRealPct)}Tenencias actuales contra su costo</span></div>
        <div><span class="cv-etq">Realizado</span>${r.tieneHistorial ? monto(r.real) : '<div class="cv-cifra cv-gris">—</div>'}
          <span class="cv-sub">${r.tieneHistorial ? `${pct(r.realPct)}${r.nOps} operaciones cerradas desde ${fmtFecha(r.desde)}` : "Historial de operaciones todavía no cargado"}</span></div>
        <div><span class="cv-etq">Total${r.tieneHistorial ? "" : " (solo no realizado)"}</span>${monto(total)}<span class="cv-sub">Realizado + no realizado</span></div>
      </div>
    </section>`;
}

// Variación de hoy bajo el valor del portafolio: el mismo resultado que el panel "Resultado del período" con
// "Hoy" (cierre de ayer contra ahora, descontando aportes y retiros). Sin conexión a Gallo (datos de muestra)
// queda la cuenta vieja: precio actual contra el precio anterior de cada especie.
function cvHoyHtml(cli) {
  let v = null, pct = null;
  const r = resultadoHoy(cli);
  if (r) { v = r.resultado; pct = r.pct; }
  else if (!sesion || !sesion.token) {
    let dif = 0, total = 0;
    posicionesCliente(cli).forEach(p => { total += p.ars; dif += calcPosicion(p).resultadoDia * (p.mon === "USD" ? (p.tcPos || cli.tc || 0) : 1); });
    if (dif && total - dif) { v = dif; pct = dif / (total - dif) * 100; }
  }
  const txt = v === null ? "&nbsp;" : `${cvSigno(v)}${fmtMon(cli, v)}${pct !== null ? ` (${cvSigno(pct)}${fmtPct(pct)})` : ""} hoy`;
  return `<span id="cvHoy" class="cv-sub ${v === null ? "" : cvClaseRes(v)}">${txt}</span>`;
}
function pintarHoyResumen() {
  const el = document.getElementById("cvHoy");
  const cli = el && clienteVista.id && getClientes().find(c => c.id === clienteVista.id);
  if (cli) el.outerHTML = cvHoyHtml(cli);
}

function cvInicio(cli) {
  const pos = posicionesCliente(cli);
  const tc = cli.tc || 0;
  const saldoARS = (cli.pesos.cuentaCorriente || 0) + saldosDolares(cli).ars;
  const pagos = pagosCliente(cli);
  const proximos = pagos.slice(0, 4);
  const fecha = new Date().toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long" }).replace(",", "");
  const hora = new Date().getHours();
  const saludo = hora < 12 ? "Buenos días" : hora < 20 ? "Buenas tardes" : "Buenas noches";
  const totalPos = pos.reduce((a, p) => a + p.ars, 0);
  // Invertido + saldo = valor del portafolio, así las tres cifras cierran entre sí.
  const invertido = (cli.totalPortfolio || 0) - saldoARS;
  const partTxt = v => (cli.totalPortfolio > 0 && saldoARS >= 0 ? `${fmtPct(v / cli.totalPortfolio * 100)} del portafolio` : "&nbsp;");

  const mov = pos.map(p => ({ t: p.t, pct: calcPosicion(p).varDiaPct })).filter(x => isFinite(x.pct) && Math.abs(x.pct) > 0.004);
  const subas = mov.filter(x => x.pct > 0).sort((a, b) => b.pct - a.pct).slice(0, 3);
  const bajas = mov.filter(x => x.pct < 0).sort((a, b) => a.pct - b.pct).slice(0, 3);
  const filaMov = x => `<div class="cv-mov"><span>${esc(x.t)}</span><b class="${x.pct > 0 ? "cv-verde" : "cv-rojo"}">${x.pct > 0 ? "+" : ""}${fmtPct(x.pct)}</b></div>`;

  const tenencias = pos.slice(0, 3).map(p => `
    <div class="cv-fila">
      <div><b>${esc(p.t)}</b><span class="cv-sub">${totalPos ? fmtPct(p.ars / totalPos * 100) : "-"} del portafolio</span></div>
      <div class="cv-der"><b>${fmtMon(cli, p.ars)}</b><span class="cv-sub">${fmtMoney(p.c, 0)} ${p.factorUnidad === 0.01 ? "nominales" : "unidades"}</span>${notaPendiente(p)}</div>
    </div>`).join("");

  const filasPagos = proximos.map(p => `
    <div class="cv-fila">
      <div><b>${esc(p.t)}</b><span class="cv-sub">${tipoPago(p)} · ${fmtFecha(p.fecha)}</span></div>
      <div class="cv-der"><b class="cv-verde">${fmtMon(cli, p.ars)}</b></div>
    </div>`).join("");

  const vacioPagos = PAGOS_ESTADO === "cargando" || PAGOS_ESTADO === "pendiente" ? "Cargando el calendario…"
    : "No hay pagos de cupones ni amortizaciones próximos en esta cartera.";

  const cuerpoMov = (subas.length || bajas.length) ? `
    <div class="cv-movs">
      <div><span class="cv-etq">▲ Subas</span>${subas.map(filaMov).join("") || `<p class="cv-vacio">—</p>`}</div>
      <div><span class="cv-etq">▼ Bajas</span>${bajas.map(filaMov).join("") || `<p class="cv-vacio">—</p>`}</div>
    </div>` : `<p class="cv-vacio">Todavía no hay variación de precios hoy.</p>`;

  return `
    <div class="cv-hola">${saludo}, ${esc(nombrePila(cli.nombre))}</div>
    <div class="cv-fecha">${fecha.charAt(0).toUpperCase() + fecha.slice(1)}</div>
    <section class="cv-card cv-resumen">
      <div class="cv-cifras">
        <div>
          <span class="cv-etq">Valor del portafolio</span>
          <div class="cv-total">${fmtMon(cli, cli.totalPortfolio)}</div>
          ${cvHoyHtml(cli)}
        </div>
        <div>
          <span class="cv-etq">Invertido</span>
          <div class="cv-cifra">${fmtMon(cli, invertido)}</div>
          <span class="cv-sub">${partTxt(invertido)}</span>
        </div>
        <div>
          <span class="cv-etq">${saldoARS < 0 ? "Saldo en cuenta" : "Saldo disponible"}</span>
          <div class="cv-cifra ${saldoARS < 0 ? "cv-rojo" : ""}">${fmtMon(cli, saldoARS)}</div>
          <span class="cv-sub">${saldoARS < 0 ? "Saldo negativo (financiación)" : partTxt(saldoARS)}</span>
        </div>
      </div>
    </section>
    ${cvResultados(cli)}
    <div id="plHost"></div>
    <div class="cv-grid cv-grid3">
      ${cvTarjeta("Principales tenencias", tenencias || `<p class="cv-vacio">Sin posiciones.</p>`, `<button class="cv-link" onclick="cvTab('portafolio')">Ver todo →</button>`)}
      ${cvTarjeta("Movimientos del día", cuerpoMov)}
      ${cvTarjeta("Próximos pagos", filasPagos || `<p class="cv-vacio">${vacioPagos}</p>`, `<button class="cv-link" onclick="cvTab('calendario')">Calendario →</button>`)}
    </div>`;
}

// Importe de una posición en su propia moneda (pesos o dólares), nunca convertido con un tipo de cambio.
const mnPos = (p, v) => (v < 0 ? "-" : "") + (p.mon === "USD" ? "USD " : "$ ") + fmtMoney(Math.abs(v), p.mon === "USD" ? 2 : 0);

let CV_PDF = null; // últimos datos de Posiciones, para el PDF

// ---------- PDF de la posición ----------
// Mismo contenido que la pantalla Posiciones, con la identidad de Equanima: logo, azul profundo #0e3852, celeste #4ab0ce, Helvetica.
function cvDescargarPDF() {
  const D = CV_PDF;
  if (!D) return;
  if (!(window.jspdf && window.jspdf.jsPDF)) { alert("No se pudo generar el PDF"); return; }
  const { cli, pos, secciones, total, costo, pnlNoReal, realizado, pnlTotal, pnlPct, sPesos, sd, usdTxt } = D;
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40;
  const DEEP = [14, 56, 82], ACC = [74, 176, 206], SOFT = [237, 241, 244], MUTED = [68, 96, 110], VERDE = [20, 149, 107], ROJO = [217, 74, 74];
  const hoy = new Date(), fechaTxt = hoy.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" }), horaTxt = hoy.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  const color = v => (v < 0 ? ROJO : VERDE);
  const sg = v => (v > 0 ? "+" : "");
  const mon = v => fmtMon(cli, v);

  // encabezado: logo, título y datos del cliente
  try { doc.addImage(EQ_LOGO_PDF, "PNG", M, 28, 4.24 * 28, 28); } catch (e) { /* sin logo */ }
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...MUTED);
  doc.text("POSICIÓN DE CARTERA", W - M, 38, { align: "right" });
  doc.text(`Al ${fechaTxt} · ${horaTxt} hs`, W - M, 51, { align: "right" });
  doc.setDrawColor(...ACC); doc.setLineWidth(1.5); doc.line(M, 68, W - M, 68);
  doc.setFont("helvetica", "bold"); doc.setFontSize(17); doc.setTextColor(...DEEP);
  doc.text(String(cli.nombre || "").replace(/\s+/g, " ").trim(), M, 94);
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...MUTED);
  doc.text(`Comitente ${cli.id}${cli.productor ? " · Productor " + cli.productor : ""}`, M, 109);

  // tres cifras: valor, rendimiento y saldo
  const cajas = [
    ["VALOR DEL PORTAFOLIO", mon(cli.totalPortfolio), DEEP, `Costo base ${mon(costo)}   ·   Valor de mercado ${mon(total)}`],
    ["RENDIMIENTO (P&L)", `${sg(pnlTotal)}${mon(pnlTotal)}  (${sg(pnlPct)}${fmtPct(pnlPct)})`, color(pnlTotal), `No realizado ${sg(pnlNoReal)}${mon(pnlNoReal)}   ·   Realizado ${realizado ? sg(realizado) + mon(realizado) : "—"}`],
    ["SALDO EN CUENTA", mon(sPesos + sd.ars), sPesos + sd.ars < 0 ? ROJO : DEEP, `Pesos ${mon(sPesos)}   ·   USD MEP ${usdTxt(sd.mep)}${sd.tieneCable ? "   ·   USD cable " + usdTxt(sd.cable) : ""}`],
  ];
  const gap = 12, cw = (W - 2 * M - 2 * gap) / 3, y0 = 124, ch = 64;
  cajas.forEach(([etq, valor, col, det], i) => {
    const x = M + i * (cw + gap);
    doc.setFillColor(...SOFT); doc.rect(x, y0, cw, ch, "F");
    doc.setFillColor(...ACC); doc.rect(x, y0, 3, ch, "F");
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...MUTED); doc.text(etq, x + 12, y0 + 15);
    doc.setFont("helvetica", "bold"); doc.setFontSize(valor.length > 26 ? 12.5 : 16); doc.setTextColor(...col); doc.text(valor, x + 12, y0 + 38);
    doc.setFont("helvetica", "normal"); doc.setFontSize(7); doc.setTextColor(...MUTED); doc.text(det, x + 12, y0 + 54, { maxWidth: cw - 20 });
  });

  // tabla de posiciones, separada por moneda (pesos, dólar MEP, dólar cable)
  const num = { halign: "right" };
  const celda = (t, extra) => ({ content: t, styles: { ...num, ...(extra || {}) } });
  const fila = p => {
    const mn = v => (v < 0 ? "-" : "") + (p.mon === "USD" ? "USD " : "$ ") + fmtMoney(Math.abs(v), p.mon === "USD" ? 2 : 0);
    const pre = (p.mon === "USD" ? "USD " : "$ ") + fmtMoney(p.p, 2);
    const co = p.sinCosto ? "—" : (p.mon === "USD" ? "USD " : "$ ") + fmtMoney(p.co, 2) + (p.costoDeCompras ? "" : " *");
    return [
      { content: `${tickerMoneda(p)}\n${titulo(p.n || "")}`, styles: { fontStyle: "bold" } },
      p.clase, celda(pre), celda(fmtMoney(p.c, 0)), celda(co), celda(p.sinCosto ? "—" : mn(p.costoN)), celda(mn(p.valorN), { fontStyle: "bold" }),
      celda(p.sinCosto ? "—\nsin costo" : `${sg(p.pnlN)}${mn(p.pnlN)}\n${sg(p.varPct)}${fmtPct(p.varPct)}`, { textColor: p.sinCosto ? MUTED : color(p.pnlN) }),
    ];
  };
  const bloques = [];
  secciones.forEach(sec => {
    const body = [];
    const items = pos.filter(sec.sel);
    if (!items.length && !sec.saldo) return;
    const sum = k => items.reduce((a, p) => a + (p[k] || 0), 0);
    const mn = v => (v < 0 ? "-" : "") + (sec.mon === "USD" ? "USD " : "$ ") + fmtMoney(Math.abs(v), sec.mon === "USD" ? 2 : 0);
    body.push([{ content: `${sec.nombre.toUpperCase()}  ·  ${items.length} ${items.length === 1 ? "posición" : "posiciones"}`, colSpan: 8, styles: { fillColor: DEEP, textColor: 255, fontStyle: "bold", fontSize: 8 } }]);
    items.forEach(p => body.push(fila(p)));
    if (items.length) {
      const costoS = sum("costoN"), valorS = sum("valorN"), pnlS = sum("pnlN");
      body.push([{ content: `Subtotal posiciones en ${sec.mon === "USD" ? "dólares" : "pesos"}${sec.mon === "USD" && D.hayCable ? (sec.nombre === "Dólar cable" ? " (cable)" : " (MEP)") : ""}`, colSpan: 5, styles: { fontStyle: "bold", fillColor: SOFT } },
        celda(mn(costoS), { fontStyle: "bold", fillColor: SOFT }), celda(mn(valorS), { fontStyle: "bold", fillColor: SOFT }), celda(sg(pnlS) + mn(pnlS), { fontStyle: "bold", fillColor: SOFT, textColor: color(pnlS) })]);
    }
    const saldoTxt = sec.mon === "USD" ? usdTxt(sec.saldo) : mn(sec.saldo);
    body.push([{ content: sec.mon === "USD" ? (D.hayCable ? "Saldo en dólares " + (sec.nombre === "Dólar cable" ? "cable" : "MEP") : "Saldo en dólares") : "Saldo en pesos", colSpan: 6, styles: { fontStyle: "bold" } },
      { content: saldoTxt, colSpan: 2, styles: { halign: "right", fontStyle: "bold", textColor: sec.saldo < 0 ? ROJO : DEEP } }]);
    bloques.push(body);
  });
  if (!bloques.length) bloques.push([[{ content: "Sin posiciones.", colSpan: 8, styles: { halign: "center", textColor: MUTED } }]]);

  const cabecera = [["Ticker", "Clase", { content: "Precio actual", styles: num }, { content: "Cantidad", styles: num }, { content: "Precio prom. compra", styles: num }, { content: "Costo base", styles: num }, { content: "Valor de mercado", styles: num }, { content: "P&L no realizado", styles: num }]];
  const opcionesTabla = {
    head: cabecera,
    styles: { font: "helvetica", fontSize: 8, cellPadding: { top: 4, bottom: 4, left: 5, right: 5 }, lineColor: [219, 227, 232], lineWidth: 0.4, textColor: [14, 56, 82], valign: "middle" },
    headStyles: { fillColor: ACC, textColor: [6, 32, 51], fontStyle: "bold", fontSize: 8 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 0: { cellWidth: 200 }, 1: { cellWidth: 52 } },
    margin: { left: M, right: M, top: 60, bottom: 54 },
    didDrawPage: () => {
      if (doc.internal.getCurrentPageInfo().pageNumber > 1) {
        try { doc.addImage(EQ_LOGO_PDF, "PNG", M, 24, 4.24 * 18, 18); } catch (e) { /* sin logo */ }
        doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...MUTED);
        doc.text(`${cli.id} · ${String(cli.nombre || "").replace(/\s+/g, " ").trim()}`, W - M, 36, { align: "right" });
        doc.setDrawColor(...ACC); doc.setLineWidth(1); doc.line(M, 48, W - M, 48);
      }
    },
  };
  bloques.forEach((body, i) => {
    let startY = i === 0 ? y0 + ch + 18 : doc.lastAutoTable.finalY + 10;
    // si no entran el título de la moneda y al menos tres filas, la sección arranca en una página nueva
    if (i > 0 && startY + 90 > H - 54) { doc.addPage(); startY = 60; }
    doc.autoTable({ ...opcionesTabla, body, startY, showHead: i === 0 || startY === 60 ? "everyPage" : "never" });
  });

  // notas y pie con paginado
  let yn = doc.lastAutoTable.finalY + 14;
  const notas = [
    "P&L no realizado = precio actual contra el costo promedio de compra. El precio promedio de compra es el costo promedio ponderado por unidad; una venta parcial no lo modifica.",
    "* Costo informado por Gallo: el historial de la cuenta no tiene compras que coincidan con esta tenencia.",
    "Cada moneda se muestra en su propia moneda, sin conversión. Los valores se calculan con los precios de mercado a la fecha y hora de emisión y son informativos; no constituyen una recomendación de inversión.",
  ];
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(...MUTED);
  const lineas = notas.flatMap(t => doc.splitTextToSize(t, W - 2 * M));
  if (yn + lineas.length * 10 > H - 54) { doc.addPage(); yn = 70; }
  doc.text(lineas, M, yn, { lineHeightFactor: 1.3 });
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i);
    doc.setDrawColor(...DEEP); doc.setLineWidth(0.6); doc.line(M, H - 38, W - M, H - 38);
    doc.setFont("helvetica", "bold"); doc.setFontSize(8); doc.setTextColor(...DEEP); doc.text("Equanima Securities", M, H - 24);
    doc.setFont("helvetica", "normal"); doc.setTextColor(...MUTED);
    doc.text(`Posición de cartera · Comitente ${cli.id} · ${fechaTxt}`, W / 2, H - 24, { align: "center" });
    doc.text(`Página ${i} de ${paginas}`, W - M, H - 24, { align: "right" });
  }
  const limpio = String(cli.nombre || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  doc.save(`Posicion_${cli.id}_${limpio}_${hoy.toISOString().slice(0, 10)}.pdf`);
}

function cvPortafolio(cli) {
  const tc = cli.tc || 0;
  const pos = posicionesCliente(cli).map(p => {
    const c = calcPosicion(p), fx = p.mon === "USD" ? (p.tcPos || tc) : 1;
    return { ...p, clase: claseActivo(p), sinCosto: c.sinCosto, valorARS: c.importe * fx, costoARS: c.sinCosto ? 0 : (c.importe - c.resultados) * fx, pnlARS: c.resultados * fx,
      // Valores de la posición en SU moneda (sin pasar por tipo de cambio): son los que se muestran en la tabla.
      valorN: c.importe, costoN: c.sinCosto ? 0 : c.importe - c.resultados, pnlN: c.resultados };
  });
  const total = pos.reduce((a, p) => a + p.ars, 0);
  const costo = pos.reduce((a, p) => a + p.costoARS, 0), pnlNoReal = pos.reduce((a, p) => a + p.pnlARS, 0);
  const realizado = (cli.ganancias || []).reduce((a, g) => a + (g.ventaRescate - g.costo) * (g.moneda === "USD" ? tc : 1), 0);
  const pnlTotal = pnlNoReal + realizado, pnlPct = costo ? pnlNoReal / costo * 100 : 0;
  const sPesos = cli.pesos.cuentaCorriente || 0, sd = saldosDolares(cli);
  const saldoTot = sPesos + sd.ars;
  const usdTxt = v => (v < 0 ? "-" : "") + "USD " + fmtMoney(Math.abs(v), 2);

  const principales = pos.slice(0, 8), resto = pos.slice(8).reduce((a, p) => a + p.ars, 0);
  const trozos = principales.map((p, i) => ({ nombre: p.t, ars: p.ars, color: PALETA[i] }));
  if (resto > 0) trozos.push({ nombre: "Otros", ars: resto, color: PALETA[8] });
  let acum = 0;
  const gradiente = total > 0 ? trozos.map(t => { const ini = acum / total * 100; acum += t.ars; return `${t.color} ${ini}% ${acum / total * 100}%`; }).join(",") : "#e5e9f0 0 100%";

  const fila = p => `
    <tr>
      <td><b>${esc(tickerMoneda(p))}</b><span class="cv-sub">${esc(titulo(p.n))}</span></td>
      <td><span class="cv-pill claro">Abierto</span></td>
      <td class="n">${p.mon === "USD" ? "USD " : "$ "}${fmtMoney(p.p, 2)}</td>
      <td>${esc(p.clase)}</td>
      <td class="n">${fmtMoney(p.c, 0)}${notaPendiente(p)}</td>
      <td class="n">${p.sinCosto ? "—" : (p.mon === "USD" ? "USD " : "$ ") + fmtMoney(p.co, 2) + (p.costoDeCompras ? "" : ` <span class="cv-sub" style="display:inline" title="Costo informado por Gallo: no hay compras en el historial que coincidan con esta tenencia.">*</span>`)}</td>
      <td class="n">${p.sinCosto ? "—" : mnPos(p, p.costoN)}</td>
      <td class="n"><b>${mnPos(p, p.valorN)}</b></td>
      <td class="n ${p.pnlN < 0 ? "cv-rojo" : "cv-verde"}">${p.sinCosto ? "—" : (p.pnlN > 0 ? "+" : "") + mnPos(p, p.pnlN)}<span class="cv-sub">${p.sinCosto ? "sin costo" : (p.varPct > 0 ? "+" : "") + fmtPct(p.varPct)}</span></td>
    </tr>`;
  // Saldo en dólares: se muestra en dólares (lo que realmente es), con el equivalente en pesos al lado.
  const filaSaldoUsd = (nombre, usd, ars) => `<tr class="cv-saldo-fila"><td colspan="7"><b>${nombre}</b></td><td class="n ${usd < 0 ? "cv-rojo" : ""}"><b>${usdTxt(usd)}</b><span class="cv-sub">≈ ${ars < 0 ? "-" : ""}$ ${fmtMoney(Math.abs(ars), 0)}</span></td><td></td></tr>`;
  const filaSaldo = (nombre, ars) => `<tr class="cv-saldo-fila"><td colspan="7"><b>${nombre}</b></td><td class="n ${ars < 0 ? "cv-rojo" : ""}"><b>${ars < 0 ? "-" : ""}$ ${fmtMoney(Math.abs(ars), 0)}</b></td><td></td></tr>`;

  // Posiciones separadas por la moneda en la que están: pesos, dólar MEP y dólar cable. Cada sección lleva sus filas, el subtotal de
  // posiciones en esa moneda (sin pasar por tipo de cambio) y el saldo de la cuenta de esa moneda.
  const hayCable = sd.tieneCable || pos.some(p => p.mon === "USD" && p.cable);
  const secciones = [
    { nombre: "Pesos", mon: "ARS", sel: p => p.mon !== "USD", saldo: sPesos, fila: () => filaSaldo("Saldo en pesos", sPesos) },
    { nombre: hayCable ? "Dólar MEP" : "Dólares", mon: "USD", sel: p => p.mon === "USD" && !p.cable, saldo: sd.mep, fila: () => filaSaldoUsd(hayCable ? "Saldo en dólares MEP" : "Saldo en dólares", sd.mep, sd.mepARS) },
    ...(hayCable ? [{ nombre: "Dólar cable", mon: "USD", sel: p => p.mon === "USD" && p.cable, saldo: sd.tieneCable ? sd.cable : 0, fila: () => (sd.tieneCable ? filaSaldoUsd("Saldo en dólares cable", sd.cable, sd.cableARS) : "") }] : []),
  ];
  const seccion = s => {
    const items = pos.filter(s.sel);
    if (!items.length && !s.saldo) return "";
    const sum = k => items.reduce((a, p) => a + (p[k] || 0), 0), mn = v => (v < 0 ? "-" : "") + (s.mon === "USD" ? "USD " : "$ ") + fmtMoney(Math.abs(v), s.mon === "USD" ? 2 : 0);
    const costoS = sum("costoN"), valorS = sum("valorN"), pnlS = sum("pnlN");
    return `<tr class="cv-grupo-fila"><td colspan="9">${s.nombre} <span class="cv-sub" style="display:inline;font-weight:400">· ${items.length} ${items.length === 1 ? "posición" : "posiciones"}</span></td></tr>`
      + items.map(fila).join("")
      + (items.length ? `<tr class="cv-sub-fila"><td colspan="6">Subtotal posiciones en ${s.mon === "USD" ? "dólares" : "pesos"}${s.mon === "USD" && hayCable ? (s.nombre === "Dólar cable" ? " (cable)" : " (MEP)") : ""}</td><td class="n">${mn(costoS)}</td><td class="n"><b>${mn(valorS)}</b></td><td class="n ${pnlS < 0 ? "cv-rojo" : "cv-verde"}">${(pnlS > 0 ? "+" : "") + mn(pnlS)}</td></tr>` : "")
      + s.fila();
  };
  const cuerpoPosiciones = secciones.map(seccion).join("");
  CV_PDF = { cli, pos, secciones, total, costo, pnlNoReal, realizado, pnlTotal, pnlPct, sPesos, sd, hayCable, usdTxt };

  return `
    <div class="cv-grid cv-grid3">
      <section class="cv-card cv-kpi">
        <span class="cv-etq">Valor del portafolio</span>
        <div class="cv-kpi-n">${fmtMon(cli, cli.totalPortfolio)}</div>
        <div class="cv-kpi-p"><div><span class="cv-sub">Costo base</span>${fmtMon(cli, costo)}</div><div><span class="cv-sub">Valor de mercado</span>${fmtMon(cli, total)}</div></div>
      </section>
      <section class="cv-card cv-kpi">
        <span class="cv-etq">Rendimiento (P&amp;L)</span>
        <div class="cv-kpi-n ${pnlTotal < 0 ? "cv-rojo" : "cv-verde"}">${pnlTotal > 0 ? "+" : ""}${fmtMon(cli, pnlTotal)} <small>${pnlPct > 0 ? "+" : ""}${fmtPct(pnlPct)}</small></div>
        <div class="cv-kpi-p"><div><span class="cv-sub">No realizado</span><span class="${pnlNoReal < 0 ? "cv-rojo" : "cv-verde"}">${pnlNoReal > 0 ? "+" : ""}${fmtMon(cli, pnlNoReal)}</span></div><div><span class="cv-sub">Realizado</span>${realizado ? `<span class="${realizado < 0 ? "cv-rojo" : "cv-verde"}">${realizado > 0 ? "+" : ""}${fmtMon(cli, realizado)}</span>` : "—"}</div></div>
      </section>
      <section class="cv-card cv-kpi">
        <span class="cv-etq">Saldo en cuenta</span>
        <div class="cv-kpi-n ${saldoTot < 0 ? "cv-rojo" : ""}">${fmtMon(cli, saldoTot)}</div>
        <div class="cv-kpi-p"><div><span class="cv-sub">Pesos</span><span class="${sPesos < 0 ? "cv-rojo" : ""}">${fmtMon(cli, sPesos)}</span></div><div><span class="cv-sub">USD MEP</span><span class="${sd.mep < 0 ? "cv-rojo" : ""}">${usdTxt(sd.mep)}</span></div>${sd.tieneCable ? `<div><span class="cv-sub">USD Cable</span><span class="${sd.cable < 0 ? "cv-rojo" : ""}">${usdTxt(sd.cable)}</span></div>` : ""}</div>
      </section>
    </div>
    ${cvTarjeta("Posiciones", `
      <div class="cv-tabla"><table>
        <thead><tr><th>Ticker</th><th>Estado</th><th class="n">Precio actual</th><th>Clase</th><th class="n">Cantidad</th><th class="n">Precio prom. compra</th><th class="n">Costo base</th><th class="n">Valor de mercado</th><th class="n">P&amp;L no realizado</th></tr></thead>
        <tbody>${cuerpoPosiciones || `<tr><td colspan="9" class="cv-vacio">Sin posiciones.</td></tr>`}</tbody>
      </table></div>
      <p class="cv-nota">P&amp;L no realizado = precio actual contra el costo promedio. El precio promedio de compra es el costo promedio ponderado por unidad: cada compra lo promedia y una venta parcial no lo cambia (su ganancia o pérdida va aparte, en Realizado).${pos.some(p => !p.sinCosto && !p.costoDeCompras) ? " Con asterisco (*): costo informado por Gallo, porque en el historial no hay compras que coincidan con la tenencia." : ""} Cada posición se muestra en su propia moneda, sin pasar por tipo de cambio: la letra del ticker dice en cuál está (O pesos, D dólar MEP, C dólar cable). Los totales de arriba sí usan la moneda elegida.${pos.some(p => p.sinCosto) ? " Las posiciones que ingresaron a la cuenta sin costo informado no entran en el rendimiento." : ""}</p>`, `<button class="cv-link" onclick="cvDescargarPDF()">⬇ Descargar PDF</button>`)}
    ${cvTarjeta("Composición", `
      <div class="cv-donut-wrap">
        <div class="cv-donut" style="background:conic-gradient(${gradiente})"><div><span class="cv-sub">Total</span><b>${fmtMon(cli, total)}</b></div></div>
        <ul class="cv-leyenda">${trozos.map(t => `<li><i style="background:${t.color}"></i>${esc(t.nombre)}<span>${total ? fmtPct(t.ars / total * 100) : "-"}</span></li>`).join("")}</ul>
      </div>`)}`;
}

// ---------- Rendimiento ----------
// Mismo contenido que la pantalla Rendimiento del manager (resultado del período, gráfico y operaciones cerradas
// con apertura, cierre y resultado); los cálculos de fechas y resultado son los de app.js.

const CV_REND_PERIODOS = [["hoy", "Hoy"], ["semana", "Semana"], ["mes", "Mes"], ["año", "Año"], ["total", "Total"]];
function cvRendPeriodo(p) { clienteVista.rend = { periodo: p, desde: "", hasta: "" }; renderCliente(); }
function cvRendFechas(k, v) {
  const r = clienteVista.rend;
  r[k] = v;
  if (r.desde && r.hasta && r.desde > r.hasta) [r.desde, r.hasta] = [r.hasta, r.desde];
  r.periodo = r.desde || r.hasta ? "custom" : "mes";
  renderCliente();
}

function cvRendimiento(cli) {
  const r = clienteVista.rend, { desde, hasta } = rangoRendimiento(r.periodo, r);
  const hoyStr = todayStr();
  const trades = (cli.ganancias || []).filter(g => g.fecha && (!desde || g.fecha >= desde) && g.fecha <= hasta).sort((a, b) => b.fecha.localeCompare(a.fecha));
  const pesos = trades.filter(g => (g.moneda || "ARS") === "ARS"), dolares = trades.filter(g => g.moneda === "USD");
  const totalPnl = pesos.reduce((a, g) => a + rendPnl(g), 0), totalCosto = pesos.reduce((a, g) => a + (parseFloat(g.costo) || 0), 0);
  const totalUsd = dolares.reduce((a, g) => a + rendPnl(g), 0);
  const pct = totalCosto ? totalPnl / totalCosto * 100 : null;
  const clase = v => (v < 0 ? "cv-rojo" : "cv-verde"), sg = v => (v > 0 ? "+" : "");
  const rotulo = desde ? `${rendDmy(desde)} al ${rendDmy(hasta)}` : `hasta el ${rendDmy(hasta)}`;

  const controles = `
    <div class="cv-filtros" style="justify-content:space-between">
      <div class="cv-mon">${CV_REND_PERIODOS.map(([k, n]) => `<button class="${r.periodo === k ? "on" : ""}" onclick="cvRendPeriodo('${k}')">${n}</button>`).join("")}</div>
      <div class="cv-filtros" style="margin:0"><span class="cv-sub">${r.periodo === "custom" ? "<b>Período elegido</b> · " : "Elegir fechas · "}Desde</span>
        <input type="date" style="min-width:0" value="${r.desde || (r.periodo === "custom" ? "" : desde || "")}" onchange="cvRendFechas('desde', this.value)">
        <span class="cv-sub">Hasta</span><input type="date" style="min-width:0" max="${hoyStr}" value="${r.hasta || (r.periodo === "custom" ? "" : hasta)}" onchange="cvRendFechas('hasta', this.value)"></div>
    </div>`;

  // Tarjetas: hoy muestra además el resultado del día de las tenencias.
  let kpis;
  if (r.periodo === "hoy") {
    const difPesos = (cli.detallePesos || []).reduce((a, p) => a + calcPosicion(p).resultadoDia, 0);
    const difUsd = (cli.detalleDolares || []).reduce((a, p) => a + calcPosicion(p).resultadoDia, 0);
    kpis = `
      <section class="cv-card cv-kpi"><span class="cv-etq">Resultado del día ($)</span><div class="cv-kpi-n ${clase(difPesos)}">${sg(difPesos)}$ ${fmtMoney(difPesos, 0)}</div></section>
      <section class="cv-card cv-kpi"><span class="cv-etq">Resultado del día (USD)</span><div class="cv-kpi-n ${clase(difUsd)}">${sg(difUsd)}USD ${fmtMoney(difUsd, 2)}</div></section>
      <section class="cv-card cv-kpi"><span class="cv-etq">Realizado hoy ($)</span><div class="cv-kpi-n ${clase(totalPnl)}">${sg(totalPnl)}$ ${fmtMoney(totalPnl, 0)}</div></section>`;
  } else {
    kpis = `
      <section class="cv-card cv-kpi"><span class="cv-etq">Ganancia realizada ($)</span><div class="cv-kpi-n ${clase(totalPnl)}">${sg(totalPnl)}$ ${fmtMoney(totalPnl, 0)}${pct !== null ? ` <small>${sg(pct)}${fmtPct(pct)}</small>` : ""}</div><span class="cv-sub">${rotulo}</span></section>
      ${dolares.length ? `<section class="cv-card cv-kpi"><span class="cv-etq">Ganancia realizada (USD)</span><div class="cv-kpi-n ${clase(totalUsd)}">${sg(totalUsd)}USD ${fmtMoney(totalUsd, 2)}</div><span class="cv-sub">${dolares.length} operaciones en dólares</span></section>` : ""}
      <section class="cv-card cv-kpi"><span class="cv-etq">Operaciones cerradas</span><div class="cv-kpi-n">${trades.length}</div><span class="cv-sub">${rotulo}</span></section>`;
  }

  // Gráfico: por día si el rango es corto, por mes si es largo (resultado en pesos).
  let grafico = "";
  if (r.periodo !== "hoy") {
    const primera = trades.length ? trades[trades.length - 1].fecha : hasta;
    const dur = Math.round((Date.parse(hasta + "T12:00:00Z") - Date.parse((desde || primera) + "T12:00:00Z")) / 86400000);
    const porDia = dur <= 62, grupos = {};
    pesos.forEach(g => { const k = porDia ? g.fecha : g.fecha.slice(0, 7); grupos[k] = (grupos[k] || 0) + rendPnl(g); });
    const claves = Object.keys(grupos).sort(), maxAbs = Math.max(1, ...claves.map(k => Math.abs(grupos[k])));
    const barras = claves.map(k => {
      const v = grupos[k], alto = Math.max(4, Math.abs(v) / maxAbs * 100);
      const etq = porDia ? `${k.slice(8)}/${k.slice(5, 7)}` : `${REND_MESES[+k.slice(5) - 1]} ${k.slice(2, 4)}`;
      return `<div class="cv-rb" style="width:${porDia ? 34 : 50}px" title="${porDia ? rendDmy(k) : etq}: ${sg(v)}$ ${fmtMoney(v, 0)}"><div class="cv-rb-w"><i class="${v < 0 ? "neg" : "pos"}" style="height:${alto}%"></i></div><span>${etq}</span></div>`;
    }).join("");
    grafico = cvTarjeta(`Rendimiento ${porDia ? "por día" : "por mes"} (en pesos)`, claves.length ? `<div class="cv-rb-barras">${barras}</div>` : `<p class="cv-vacio">No hay ganancias realizadas en pesos en este período.</p>`);
  }

  // Operaciones cerradas: cuándo se abrió la posición, cuándo se cerró y cuánto se ganó o perdió.
  const dias = (a, b) => (a && b ? Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000) : null);
  const filas = trades.slice(0, 500).map(g => {
    const pnl = rendPnl(g), costo = parseFloat(g.costo) || 0, sim = g.moneda === "USD" ? "USD " : "$ ", d = dias(g.apertura, g.fecha);
    return `<tr>
      <td><b>${esc(g.ticker)}</b></td><td>${g.moneda === "USD" ? "USD" : "ARS"}</td><td class="n">${fmtMoney(g.cantidad, 0)}</td>
      <td class="nw">${g.apertura ? rendDmy(g.apertura) : "—"}</td><td class="nw">${rendDmy(g.fecha)}</td><td class="n">${d === null ? "—" : d}</td>
      <td class="n">${sim}${fmtMoney(precioDe(g, "precioCompra", "costo"), 2)}</td><td class="n">${sim}${fmtMoney(precioDe(g, "precioVenta", "ventaRescate"), 2)}</td>
      <td class="n ${clase(pnl)}"><b>${sg(pnl)}${sim}${fmtMoney(pnl, g.moneda === "USD" ? 2 : 0)}</b></td>
      <td class="n ${clase(pnl)}">${costo ? sg(pnl) + fmtPct(pnl / costo * 100) : "—"}</td></tr>`;
  }).join("");
  const tabla = cvTarjeta(`Operaciones cerradas · ${rotulo}`, trades.length ? `
    <div class="cv-tabla"><table>
      <thead><tr><th>Activo</th><th>Mon.</th><th class="n">Cantidad</th><th>Apertura</th><th>Cierre</th><th class="n">Días</th><th class="n">Precio de compra</th><th class="n">Precio de venta</th><th class="n">Resultado</th><th class="n">%</th></tr></thead>
      <tbody>${filas}</tbody>
    </table></div>
    <p class="cv-nota">Cada fila es una venta. Apertura = fecha de la primera compra de esa posición; el precio de compra es el promedio ponderado de lo comprado hasta la venta. Solo incluye resultados realizados (posiciones cerradas); lo no realizado está en Portafolio.${trades.length > 500 ? ` Se muestran las 500 más recientes de ${trades.length}.` : ""}</p>`
    : `<p class="cv-vacio">No hay operaciones cerradas entre ${rotulo}.</p>`);

  return `${controles}<div class="cv-grid cv-grid3">${kpis}</div>${rendTarjetas(cli.id, trades, desde, hasta, "c")}${grafico}${rendHtmlFlujos(cli.id, trades, desde, hasta, "c")}${tabla}`;
}

// ---------- Actividad ----------

function cvActFiltro(k, v) {
  const a = clienteVista.act;
  a[k] = v; a.n = 25;
  if (a.desde && a.hasta && a.desde > a.hasta) [a.desde, a.hasta] = [a.hasta, a.desde];
  renderCliente();
  if (k === "q") { const i = document.getElementById("cvActQ"); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } }
}
function cvActMas() { clienteVista.act.n += 25; renderCliente(); }

function cvActividad(cli) {
  if (ACT_ESTADO !== "listo") return cvTarjeta("Actividad", `<p class="cv-vacio">Cargando los movimientos…</p>`);
  if (!ACT.length) return cvTarjeta("Actividad", `<p class="cv-vacio">Todavía no hay movimientos cargados para esta cuenta.</p>`);
  const f = clienteVista.act;
  const tipos = ["Todos", ...[...new Set(ACT.map(x => x.t))].sort()];
  let lista = ACT.slice().sort((a, b) => b.f.localeCompare(a.f) || (b.k || 0) - (a.k || 0));
  if (f.tipo !== "Todos") lista = lista.filter(x => x.t === f.tipo);
  if (f.desde) lista = lista.filter(x => x.f >= f.desde);
  if (f.hasta) lista = lista.filter(x => x.f <= f.hasta);
  if (f.q) { const q = f.q.toUpperCase(); lista = lista.filter(x => (x.a + " " + (x.d || "")).toUpperCase().includes(q)); }
  const clasePill = t => /^(Compra|Depósito)$/.test(t) ? "oscuro" : /^(Venta|Extracción|Retención)$/.test(t) ? "rojo" : "claro";
  const dmy = s => { const [y, m, d] = s.split("-"); return `${d}/${m}/${y.slice(2)}`; };
  const filas = lista.slice(0, f.n).map(x => `
    <tr>
      <td class="nw">${dmy(x.f)}</td>
      <td><b>${esc(x.a)}</b>${x.d ? `<span class="cv-sub">${esc(x.d)}</span>` : ""}</td>
      <td><span class="cv-pill claro">${esc(x.m)}</span></td>
      <td><span class="cv-pill ${clasePill(x.t)}">${esc(x.t)}</span></td>
      <td>${esc(x.c || "—")}</td>
      <td class="n">${x.q ? fmtMoney(x.q, Number.isInteger(x.q) ? 0 : 2) : "—"}</td>
      <td class="n">${x.p ? (x.m === "USD" ? "USD " : "ARS ") + fmtMoney(x.p, 2) : "—"}</td>
      <td class="n ${x.n < 0 ? "cv-rojo" : ""}"><b>${x.n == null ? "—" : (x.n < 0 ? "-" : "") + (x.m === "USD" ? "USD " : "ARS ") + fmtMoney(Math.abs(x.n), 2)}</b></td>
    </tr>`).join("");
  return cvTarjeta("Actividad", `
    <div class="cv-filtros">
      <input id="cvActQ" type="search" placeholder="Buscar activo…" value="${esc(f.q)}" oninput="cvActFiltro('q', this.value)">
      <select onchange="cvActFiltro('tipo', this.value)">${tipos.map(t => `<option ${t === f.tipo ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
      <span class="cv-sub">Desde</span><input type="date" style="min-width:0" value="${f.desde || ""}" max="${todayStr()}" onchange="cvActFiltro('desde', this.value)">
      <span class="cv-sub">Hasta</span><input type="date" style="min-width:0" value="${f.hasta || ""}" max="${todayStr()}" onchange="cvActFiltro('hasta', this.value)">
      ${f.desde || f.hasta ? `<button class="cv-link" onclick="cvActFiltro('desde', ''); cvActFiltro('hasta', '')">Quitar fechas</button>` : ""}
      <span class="cv-sub">${lista.length} movimientos</span>
    </div>
    <div class="cv-tabla"><table>
      <thead><tr><th>Fecha</th><th>Activo</th><th>Moneda</th><th>Tipo</th><th>Clase</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Monto neto</th></tr></thead>
      <tbody>${filas || `<tr><td colspan="8" class="cv-vacio">No hay movimientos con ese filtro.</td></tr>`}</tbody>
    </table></div>
    ${lista.length > f.n ? `<div class="cv-mas-wrap"><button class="cv-btn" onclick="cvActMas()">Mostrar más</button></div>` : ""}
    <p class="cv-nota">Movimientos de tu cuenta en pesos y en dólares: compras, ventas, dividendos, retenciones y movimientos de fondos. Los montos son netos de comisión y derechos.</p>`);
}

// ---------- Calendario ----------

function cvDia(f) { clienteVista.dia = f; renderCliente(); }
function cvCerrarDia(ev) { if (ev && ev.target !== ev.currentTarget) return; clienteVista.dia = null; renderCliente(); }
function cvCalTipo(v) { clienteVista.calTipo = v; renderCliente(); }
function cvCash(k, v) { clienteVista[k] = v; renderCliente(); }

function cvModalDia(cli, eventos) {
  const f = clienteVista.dia;
  const del = eventos.filter(e => e.fecha === f);
  if (!del.length) return "";
  const nCup = del.filter(e => e.tipo === "Cupón" && !e.confirmar).length, nAm = del.filter(e => e.tipo === "Amortización" && !e.confirmar).length, nCob = del.filter(e => e.cobrado).length, nConf = del.filter(e => e.confirmar).length;
  const total = del.reduce((a, e) => a + e.ars, 0);
  const porTicker = {};
  del.forEach(e => (porTicker[e.t] = porTicker[e.t] || []).push(e));
  const bloques = Object.entries(porTicker).map(([t, lista]) => `
    <div class="cv-mod-bloque">
      <div class="cv-mod-t"><b>${esc(t)}</b><span class="cv-sub">${esc(lista[0].clase)} · ${esc(titulo(lista[0].n))}</span></div>
      ${lista.map(e => e.confirmar ? `
        <div class="cv-mod-ev cob">
          <div class="cv-mod-h"><span><i class="cv-pt cob"></i>Pagó, a confirmar · ${e.tipo}</span><b>${fmtMon(cli, e.ars)}</b></div>
          <div class="cv-mod-d"><span>Venció y todavía no figura acreditado en tu cuenta</span><span></span></div>
          <div class="cv-mod-d"><span>Cantidad (VN)</span><span>${fmtMoney(e.vn, 0)}</span></div>
          ${e.mon === "USD" ? `<div class="cv-mod-d"><span>Monto original</span><span>USD ${fmtMoney(e.orig, 2)}</span></div>` : ""}
        </div>` : e.cobrado ? `
        <div class="cv-mod-ev cob">
          <div class="cv-mod-h"><span><i class="cv-pt cob"></i>Cobrado</span><b>${fmtMon(cli, e.ars)}</b></div>
          <div class="cv-mod-d"><span>Renta y amortización acreditadas en tu cuenta</span><span></span></div>
          ${e.mon === "USD" ? `<div class="cv-mod-d"><span>Monto original</span><span>USD ${fmtMoney(e.orig, 2)}</span></div>` : ""}
        </div>` : `
        <div class="cv-mod-ev">
          <div class="cv-mod-h"><span><i class="cv-pt ${e.tipo === "Cupón" ? "cup" : "am"}"></i>${e.tipo}</span><b>${fmtMon(cli, e.ars)}</b></div>
          <div class="cv-mod-d"><span>Cantidad (VN)</span><span>${fmtMoney(e.vn, 0)}</span></div>
          <div class="cv-mod-d" title="Cobra quien tiene el papel liquidado al cierre de la fecha de corte (hábil anterior al pago). Comprando a 24 horas hay que hacerlo hasta el ${fechaCortaDia(ultimaCompra24(e.fecha))}."><span>Fecha de corte</span><span>${fechaCortaDia(fechaCorte(e.fecha))}</span></div>
          ${e.mon === "USD" ? `<div class="cv-mod-d"><span>Monto original</span><span>USD ${fmtMoney(e.orig, 2)}</span></div>` : ""}
        </div>`).join("")}
    </div>`).join("");
  return `
    <div class="cv-modal-bg" onclick="cvCerrarDia(event)">
      <div class="cv-modal">
        <button class="cv-x" onclick="cvCerrarDia()" aria-label="Cerrar">×</button>
        <h3>${fechaLarga(f)}</h3>
        <div class="cv-mod-res">
          <span>${nCup ? `<span class="cv-tag cup">${nCup} Cupón</span>` : ""}${nAm ? `<span class="cv-tag am">${nAm} Amortización</span>` : ""}${nCob ? `<span class="cv-tag cob">✓ ${nCob} Cobrado</span>` : ""}${nConf ? `<span class="cv-tag cob">✓? ${nConf} a confirmar</span>` : ""}</span>
          <b>${fmtMon(cli, total)}</b>
        </div>
        ${bloques}
      </div>
    </div>`;
}

function cvCalendario(cli) {
  const hoy = new Date();
  const pagos = pagosCliente(cli);
  const hoyStr = todayStr();
  if (!clienteVista.cal) {
    // Abre en el mes actual, o en el del próximo pago si este mes no hay ninguno.
    const mesHoy = hoyStr.slice(0, 7);
    const ref = pagos.length && !pagos.some(p => p.fecha.startsWith(mesHoy)) ? pagos[0].fecha : mesHoy + "-01";
    clienteVista.cal = { y: +ref.slice(0, 4), m: +ref.slice(5, 7) - 1 };
  }
  const { y, m } = clienteVista.cal;

  if (PAGOS_ESTADO === "cargando" || PAGOS_ESTADO === "pendiente") return cvTarjeta("Calendario de eventos", `<p class="cv-vacio">Cargando el calendario…</p>`);
  if (PAGOS_ESTADO === "error") return cvTarjeta("Calendario de eventos", `<p class="cv-vacio">No se pudo cargar el cronograma de pagos. Probá de nuevo más tarde.</p>`);

  // Lo que viene (cronograma) y lo ya cobrado (lo que Gallo acreditó). Si hoy ya figura cobrado, no se repite el cronograma de hoy.
  const cobrados = eventosCobrados(cli);
  const clavesCobro = new Set(cobrados.map(e => baseTicker(e.t) + "|" + e.fecha));
  const futuros = eventosPago(pagos, "Todos").filter(e => !clavesCobro.has(baseTicker(e.t) + "|" + e.fecha));
  const ordenar = lista => lista.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.t.localeCompare(b.t));
  const confirmar = eventosPago(pagosPorConfirmar(cli, (COBROS || []).filter(c => c.id === cli.id)), "Todos").map(e => ({ ...e, confirmar: true }));
  const todos = ordenar([...futuros, ...cobrados, ...confirmar]);
  const filtro = clienteVista.calTipo;
  const eventos = filtro === "Cobrados" ? [...cobrados, ...confirmar] : filtro === "Todos" ? todos : futuros.filter(e => e.tipo === filtro);
  const prefijo = `${y}-${String(m + 1).padStart(2, "0")}`;
  const delMes = eventos.filter(e => e.fecha.startsWith(prefijo));
  const porDia = {};
  delMes.forEach(e => (porDia[+e.fecha.slice(8)] = porDia[+e.fecha.slice(8)] || []).push(e));

  const offset = (new Date(y, m, 1).getDay() + 6) % 7; // semana desde el lunes
  const diasMes = new Date(y, m + 1, 0).getDate();
  let celdas = "";
  for (let i = 0; i < offset; i++) celdas += `<div class="cv-dia vacio"></div>`;
  for (let d = 1; d <= diasMes; d++) {
    const lista = porDia[d] || [];
    const fecha = `${prefijo}-${String(d).padStart(2, "0")}`;
    const nCup = lista.filter(e => e.tipo === "Cupón" && !e.confirmar).length, nAm = lista.filter(e => e.tipo === "Amortización" && !e.confirmar).length, nCob = lista.filter(e => e.cobrado).length, nConf = lista.filter(e => e.confirmar).length;
    const suma = lista.reduce((a, e) => a + e.ars, 0);
    const tags = (nCup ? `<span class="cv-tag cup">•${nCup}</span>` : "") + (nAm ? `<span class="cv-tag am">•${nAm}</span>` : "") + (nCob ? `<span class="cv-tag cob">✓${nCob}</span>` : "") + (nConf ? `<span class="cv-tag cob" title="Venció y todavía no figura acreditado en tu cuenta">✓?${nConf}</span>` : "");
    celdas += `<div class="cv-dia ${fecha === hoyStr ? "hoy" : ""} ${lista.length ? "con" : ""} ${lista.length && lista.every(e => e.cobrado || e.confirmar) ? "pasado" : ""}" ${lista.length ? `onclick="cvDia('${fecha}')" role="button" tabindex="0"` : ""}>
      <span class="cv-num">${d}</span>${tags ? `<div class="cv-tags">${tags}</div>` : ""}${lista.length ? `<span class="cv-dtot">${fmtCorto(cli, suma)}</span>` : ""}</div>`;
  }
  const totalMes = delMes.reduce((a, e) => a + e.ars, 0), cobradoMes = delMes.filter(e => e.cobrado || e.confirmar).reduce((a, e) => a + e.ars, 0);

  // Cashflow de la cartera por mes: lo cobrado y lo que falta cobrar.
  const tickers = [...new Set(todos.map(e => e.t))].sort();
  const cf = clienteVista.cashTicker ? todos.filter(e => e.t === clienteVista.cashTicker) : todos;
  let cuerpoCf = "";
  if (!cf.length) cuerpoCf = `<p class="cv-vacio">No hay pagos${clienteVista.cashTicker ? " para ese activo" : " cobrados ni por cobrar en esta cartera"}.</p>`;
  else if (clienteVista.cashModo === "tabla") {
    // Primero lo que falta cobrar (de la fecha más próxima), después lo cobrado (lo más reciente arriba).
    const fila = [...cf.filter(e => !e.cobrado && !e.confirmar), ...cf.filter(e => e.cobrado || e.confirmar).sort((a, b) => b.fecha.localeCompare(a.fecha))];
    cuerpoCf = `<div class="cv-tabla"><table>
      <thead><tr><th>Fecha</th><th>Ticker</th><th>Estado</th><th class="n">Cantidad (VN)</th><th class="n">Monto</th></tr></thead>
      <tbody>${fila.slice(0, 80).map(e => `<tr class="${e.cobrado || e.confirmar ? "cv-cobrado" : ""}"><td class="nw">${fmtFecha(e.fecha)}</td><td><b>${esc(e.t)}</b></td><td>${e.confirmar ? `<i class="cv-pt cob"></i>Pagó, a confirmar` : e.cobrado ? `<i class="cv-pt cob"></i>Cobrado` : `<i class="cv-pt ${e.tipo === "Cupón" ? "cup" : "am"}"></i>${e.tipo}`}</td><td class="n">${e.vn == null ? "—" : fmtMoney(e.vn, 0)}</td><td class="n"><b>${fmtMon(cli, e.ars)}</b></td></tr>`).join("")}</tbody>
    </table></div>${fila.length > 80 ? `<p class="cv-nota">Se muestran los primeros 80 pagos de ${fila.length}.</p>` : ""}`;
  } else {
    const porMes = {};
    cf.forEach(e => { const k = e.fecha.slice(0, 7); const x = porMes[k] || (porMes[k] = { cup: 0, am: 0, cob: 0 }); if (e.cobrado || e.confirmar) x.cob += e.ars; else if (e.tipo === "Cupón") x.cup += e.ars; else x.am += e.ars; });
    const claves = Object.keys(porMes).sort();
    const meses = []; // línea de tiempo continua, con los meses sin pagos vacíos
    for (let [yy, mm] = claves[0].split("-").map(Number); `${yy}-${String(mm).padStart(2, "0")}` <= claves[claves.length - 1];) { meses.push(`${yy}-${String(mm).padStart(2, "0")}`); mm++; if (mm > 12) { mm = 1; yy++; } }
    const mx = Math.max(...meses.map(k => (porMes[k] ? porMes[k].cup + porMes[k].am + porMes[k].cob : 0)), 1);
    cuerpoCf = `<div class="cv-cf"><div class="cv-cf-barras">${meses.map(k => {
      const x = porMes[k] || { cup: 0, am: 0, cob: 0 }, tot = x.cup + x.am + x.cob, [yy, mm] = k.split("-");
      const tip = `${MESES[+mm - 1]} ${yy}: ${fmtMon(cli, tot)}${tot ? (x.cob ? " (cobrado)" : ` (amortización ${fmtMon(cli, x.am)}, interés ${fmtMon(cli, x.cup)})`) : ""}`;
      return `<div class="cv-cf-b ${x.cob ? "pasado" : ""}" title="${esc(tip)}"><div class="cv-cf-col"><i class="cup" style="height:${x.cup / mx * 100}%"></i><i class="am" style="height:${x.am / mx * 100}%"></i><i class="cob" style="height:${x.cob / mx * 100}%"></i></div><span>${+mm === 1 || k === meses[0] ? `${MESES[+mm - 1].slice(0, 3)} ${yy.slice(2)}` : MESES[+mm - 1].slice(0, 1)}</span></div>`;
    }).join("")}</div></div>
    <div class="cv-leyenda-h"><span><i class="cv-pt cfam"></i>Amortización</span><span><i class="cv-pt cfint"></i>Interés</span><span><i class="cv-pt cfcob"></i>Cobrado</span><span class="cv-sub">Pasá el mouse por una barra para ver el detalle</span></div>`;
  }

  return `
    ${cvTarjeta(`${MESES[m]} ${y}`, `
      <div class="cv-cal-barra">
        <div class="cv-leyenda-h"><span><i class="cv-pt cup"></i>Cupón</span><span><i class="cv-pt am"></i>Amortización</span><span><i class="cv-pt cob"></i>Cobrado</span></div>
        <div class="cv-cal-der">
          ${delMes.length ? `<span class="cv-sub">Total del mes <b>${fmtMon(cli, totalMes)}</b>${cobradoMes ? ` · cobrado <b>${fmtMon(cli, cobradoMes)}</b>` : ""}</span>` : ""}
          <select onchange="cvCalTipo(this.value)">${["Todos", "Cupón", "Amortización", "Cobrados"].map(t => `<option value="${t}" ${t === clienteVista.calTipo ? "selected" : ""}>${t === "Todos" ? "Todos los tipos" : t}</option>`).join("")}</select>
        </div>
      </div>
      <div class="cv-semana">${["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].map(d => `<span>${d}</span>`).join("")}</div>
      <div class="cv-mes">${celdas}</div>
      <p class="cv-nota">Tocá un día con pagos para ver el detalle. Lo cobrado sale de lo que se acreditó en tu cuenta.</p>${COBROS_ESTADO === "error" ? `<p class="cv-nota cv-rojo">No se pudieron cargar los cobros ya acreditados. ${esc(COBROS_ERROR)}</p>` : ""}`,
      `<div class="cv-nav"><button onclick="cvMes(-1)" aria-label="Mes anterior">‹</button><button onclick="cvMes(1)" aria-label="Mes siguiente">›</button></div>`)}
    ${cvTarjeta("Cashflows", `
      <div class="cv-filtros">
        <div class="cv-seg"><button class="${clienteVista.cashModo === "tabla" ? "on" : ""}" onclick="cvCash('cashModo','tabla')">Tabla</button><button class="${clienteVista.cashModo !== "tabla" ? "on" : ""}" onclick="cvCash('cashModo','grafico')">Gráfico</button></div>
        <select onchange="cvCash('cashTicker', this.value)"><option value="">Todos los activos</option>${tickers.map(t => `<option ${t === clienteVista.cashTicker ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
      </div>
      ${cuerpoCf}
      <p class="cv-nota">Por cobrar: cupones y amortizaciones de los bonos, letras y obligaciones negociables de tu cartera, calculados sobre los nominales que tenés hoy. Cobrado: lo que se acreditó en tu cuenta (renta y amortización juntas). Los pagos en dólares se convierten al tipo de cambio actual de tu cuenta. Los dividendos de acciones no están incluidos.</p>`)}
    ${clienteVista.dia ? cvModalDia(cli, todos) : ""}`;
}
