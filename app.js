// Lógica de la app: cálculo de posiciones, cauciones, carry trade y persistencia local.

const LS_KEY = "posiciones_clientes_v1";
const PASSWORD = "091218"; // cambiar acá si querés otra clave

// Si el servidor ya no reconoce la sesión (la borró o venció), la página no se queda vacía: vuelve al login.
(() => {
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const r = await original(...args);
    try {
      const url = String(args[0] && args[0].url || args[0]);
      if (r.status === 401 && url.startsWith("/api/") && !url.startsWith("/api/login") && sessionStorage.getItem("sesion")) {
        sessionStorage.removeItem("sesion");
        location.reload();
      }
    } catch (e) { /* sin storage */ }
    return r;
  };
})();

function fmtMoney(n, decimals = 2) {
  if (n === null || n === undefined || isNaN(n)) return "-";
  return n.toLocaleString("es-AR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtPct(n) {
  if (n === null || n === undefined || isNaN(n)) return "-";
  return n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";
}

function loadOverrides() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || "{}");
  } catch (e) {
    return {};
  }
}

function saveOverrides(data) {
  localStorage.setItem(LS_KEY, JSON.stringify(data));
}

// Combina los datos base (en vivo de Gallo si hay backend, si no data.js) con lo editado a
// mano y guardado en el navegador.
function getClientes() {
  const overrides = loadOverrides();
  let fuente = LIVE_CLIENTES || CLIENTES;
  // La ALyC mirando como un manager ve solo los comitentes de ese manager.
  if (sesion && sesion.rolReal === "alyc" && sesion.rol === "productor" && sesion.managerId) fuente = fuente.filter(c => c.managerId === sesion.managerId);
  return fuente.map(base => {
    const ov = overrides[base.id];
    if (!ov) return JSON.parse(JSON.stringify(base));
    const cli = JSON.parse(JSON.stringify(base));
    if (ov.pesos) Object.assign(cli.pesos, ov.pesos);
    if (ov.dolares) Object.assign(cli.dolares, ov.dolares);
    if (ov.caucion) Object.assign(cli.caucion, ov.caucion);
    if (ov.ganancias) cli.ganancias = ov.ganancias;
    if (ov.detallePesos) cli.detallePesos = ov.detallePesos;
    if (ov.detalleDolares) cli.detalleDolares = ov.detalleDolares;
    if (ov.mepActualCarry !== undefined) cli.mepActualCarry = ov.mepActualCarry;
    return cli;
  });
}

function updateClienteField(id, path, value) {
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  const cliActual = getClientes().find(c => c.id === id);
  const keys = path.split(".");
  let src = cliActual, dstParent = overrides[id];
  for (let i = 0; i < keys.length - 1; i++) {
    if (!dstParent[keys[i]]) dstParent[keys[i]] = JSON.parse(JSON.stringify(src[keys[i]]));
    dstParent = dstParent[keys[i]];
    src = src[keys[i]];
  }
  dstParent[keys[keys.length - 1]] = value;
  saveOverrides(overrides);
}

// Ticker según la moneda en la que está la posición: en pesos queda el de Gallo (las ONs ya terminan en O: YM34O), en dólares MEP
// lleva D (YM34D, AL30D) y en dólares cable lleva C (YM34C, GD30C). Los fondos comunes y los Bopreal (que ya traen la letra en el
// medio, BPOD7/BPOC7) quedan como vienen.
function tickerMoneda(p, mon) {
  const t = String(p.t || ""), m = mon || p.mon || "ARS";
  if (m !== "USD" || p.factorUnidad === 0.001 || /^BPO/.test(t) || /[DC]$/.test(t)) return t;
  const base = t.length >= 4 && /O$/.test(t) ? t.slice(0, -1) : t;
  return base + (p.cable ? "C" : "D");
}

// Marca de lo ya concertado que todavía no liquidó (ej. "+200 a liquidar el 01/12"): la cantidad que se muestra ya lo incluye.
function notaPendiente(p) {
  if (!p || !p.pendiente || !p.pendiente.neto) return "";
  const n = p.pendiente.neto, f = String(p.pendiente.fl || "").split("-");
  return `<span class="cv-sub" style="display:block;font-size:11px" title="Incluye operaciones de hoy que liquidan después: la cantidad ya las cuenta">${n > 0 ? "+" : "-"}${fmtMoney(Math.abs(n), 0)} a liquidar${f.length === 3 ? " el " + f[2] + "/" + f[1] : ""}</span>`;
}

function calcPosicion(pos) {
  // pos.factorUnidad viene de Gallo cuando el dato es en vivo (derivado del propio "importe"
  // que manda Gallo, no adivinado por ticker) — con eso alcanza para cualquier bono/ON/letra
  // sin mantener una lista fija. Si no viene (datos estáticos de demo), se usa el array BONOS.
  const factorUnidad = pos.factorUnidad !== undefined ? pos.factorUnidad : (BONOS.includes(pos.t) ? 0.01 : 1);
  const factor = pos.c * factorUnidad;
  const importe = factor * pos.p;
  // Gallo trae costo en cero o negativo en posiciones que ingresaron sin costo (transferencias, canjes): no hay
  // rendimiento que calcular, y tomarlo como "todo ganancia" inflaba el P&L (hasta -2.266%). Esas quedan afuera.
  const sinCosto = !(pos.co > 0);
  const resultados = sinCosto ? 0 : factor * (pos.p - pos.co);
  const varPct = sinCosto ? 0 : ((pos.p - pos.co) / pos.co) * 100;
  const resultadoDia = factor * (pos.p - pos.pa);
  const varDiaPct = pos.pa ? ((pos.p - pos.pa) / pos.pa) * 100 : 0;
  return { importe, resultados, varPct, resultadoDia, varDiaPct, sinCosto };
}

function diasEntre(fechaInicioStr) {
  if (!fechaInicioStr) return 0;
  const inicio = new Date(fechaInicioStr + "T00:00:00");
  const hoy = new Date();
  const dias = Math.floor((hoy - inicio) / 86400000);
  return Math.max(dias, 0);
}

function calcInteres(saldo, tasaTNA, fechaInicioStr) {
  if (saldo >= 0) return { dias: 0, interes: 0 };
  const dias = diasEntre(fechaInicioStr);
  const interes = Math.abs(saldo) * (tasaTNA / 365) * dias;
  return { dias, interes };
}

// Carry trade: monto en pesos invertido en la letra, convertido a USD al MEP de entrada,
// comparado contra el valor actual convertido al MEP de hoy.
function calcCarry(pos, mepEntrada, mepActual) {
  const factorUnidad = pos.factorUnidad !== undefined ? pos.factorUnidad : 0.01;
  const montoPesos = pos.c * factorUnidad * pos.co;
  const valorActualPesos = pos.c * factorUnidad * pos.p;
  const usdInvertido = mepEntrada ? montoPesos / mepEntrada : null;
  const valorActualUSD = mepActual && usdInvertido !== null ? valorActualPesos / mepActual : null;
  const rendUSD = usdInvertido && valorActualUSD !== null ? (valorActualUSD / usdInvertido - 1) * 100 : null;
  const mepBreakeven = usdInvertido ? valorActualPesos / usdInvertido : null;
  return { montoPesos, valorActualPesos, usdInvertido, valorActualUSD, rendUSD, mepBreakeven };
}

// ---------- Navegación ----------

let vistaActual = "dashboard";
let clienteActualId = null;

const VISTAS_CON_SELECTOR = ["dashboardCliente", "posiciones", "rendimiento"];

function irAVista(vista) {
  vistaActual = vista;
  document.querySelectorAll(".navbtn").forEach(b => b.classList.toggle("active", b.dataset.view === vista));
  document.querySelectorAll(".view").forEach(v => v.style.display = v.id === "view-" + vista ? "block" : "none");
  if (esAdmin()) {
    document.getElementById("selectorWrap").style.display = VISTAS_CON_SELECTOR.includes(vista) ? "flex" : "none";
  }
  render();
}

// Buscador del cliente de arriba: escribir y filtra por nombre, número de comitente o ticker que tenga en cartera. El <select> oculto sigue
// siendo el que guarda cuál es el cliente actual (lo leen y lo escriben varias pantallas); este cuadro solo lo muestra y lo cambia.
const bNorm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const tickersDe = c => [...(c.detallePesos || []), ...(c.detalleDolares || [])].map(p => String(p.t || "").toUpperCase());
let buscadorSel = -1, buscadorItems = [];
function etiquetaCliente(c) { return c ? c.id + " " + titulo(c.nombre || "") : ""; }
function sincronizarBuscador() {
  const inp = document.getElementById("comitenteBuscar"), sel = document.getElementById("comitenteSelect");
  if (!inp || !sel || document.activeElement === inp) return;
  inp.value = etiquetaCliente(getClientes().find(c => c.id === sel.value));
}
function buscarClientes(txt) {
  const q = bNorm(txt).trim(), clientes = getClientes();
  if (!q) return clientes.slice(0, 40).map(c => ({ c, tk: "" }));
  const tokens = q.split(/\s+/), T = q.toUpperCase().replace(/\s+/g, "");
  const porTicker = T.length >= 2 && !/^\d+$/.test(T);
  const res = [];
  for (const c of clientes) {
    const base = bNorm(c.id + " " + c.nombre + " " + (c.email || ""));
    const nombre = tokens.every(t => base.includes(t));
    let tk = "";
    if (porTicker) { const m = tickersDe(c).find(t => t === T || t.replace(/[DCO]$/, "") === T.replace(/[DCO]$/, "") || t.startsWith(T)); if (m) tk = m; }
    if (nombre || tk) res.push({ c, tk, orden: c.id === q ? -3 : tk && tk.replace(/[DCO]$/, "") === T.replace(/[DCO]$/, "") ? -2 : nombre ? 0 : 1 });
      }
  return res.sort((x, y) => x.orden - y.orden).slice(0, 40);
}
function pintarBuscador() {
  const inp = document.getElementById("comitenteBuscar"), lista = document.getElementById("comitenteLista");
  if (!inp || !lista) return;
  buscadorItems = buscarClientes(inp.dataset.q === "1" ? inp.value : "");
  buscadorSel = buscadorItems.length ? 0 : -1;
  lista.innerHTML = buscadorItems.length
    ? buscadorItems.map((x, i) => `<div class="cbx-op ${i === buscadorSel ? "sel" : ""}" role="option" data-i="${i}"><span>${esc(etiquetaCliente(x.c))}</span>${x.tk ? `<small>tiene ${esc(x.tk)}</small>` : ""}</div>`).join("")
    : '<div class="cbx-vacio">Ningún cliente coincide.</div>';
  lista.classList.add("on");
}
function elegirClienteBuscador(i) {
  const x = buscadorItems[i], sel = document.getElementById("comitenteSelect"), lista = document.getElementById("comitenteLista"), inp = document.getElementById("comitenteBuscar");
  if (!x || !sel) return;
  lista.classList.remove("on");
  sel.value = x.c.id;
  inp.dataset.q = "0"; inp.blur();
  sel.dispatchEvent(new Event("change"));
  sincronizarBuscador();
}
function iniciarBuscadorCliente() {
  const inp = document.getElementById("comitenteBuscar"), lista = document.getElementById("comitenteLista");
  if (!inp || inp.dataset.listo) return;
  inp.dataset.listo = "1";
  inp.addEventListener("focus", () => { inp.dataset.q = "0"; inp.select(); pintarBuscador(); });
  inp.addEventListener("input", () => { inp.dataset.q = "1"; pintarBuscador(); });
  inp.addEventListener("blur", () => { lista.classList.remove("on"); inp.dataset.q = "0"; sincronizarBuscador(); });
  inp.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!buscadorItems.length) return;
      buscadorSel = (buscadorSel + (e.key === "ArrowDown" ? 1 : -1) + buscadorItems.length) % buscadorItems.length;
      lista.querySelectorAll(".cbx-op").forEach((el, i) => el.classList.toggle("sel", i === buscadorSel));
      const el = lista.querySelectorAll(".cbx-op")[buscadorSel]; if (el) el.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") { e.preventDefault(); if (buscadorSel >= 0) elegirClienteBuscador(buscadorSel); }
    else if (e.key === "Escape") inp.blur();
  });
  lista.addEventListener("mousedown", e => { const op = e.target.closest(".cbx-op"); if (op) { e.preventDefault(); elegirClienteBuscador(+op.dataset.i); } });
}

function render() {
  const clientes = getClientes();
  // Un cliente (no admin) solo puede ver su propia cuenta, nunca la de otros comitentes.
  const clientesVisibles = esAdmin() ? clientes : clientes.filter(c => c.id === sesion.comitenteId);
  const sel = document.getElementById("comitenteSelect");
  if (!sel.dataset.built) {
    clientes.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${c.id} ${c.nombre}`;
      sel.appendChild(opt);
    });
    sel.dataset.built = "1";
    sel.value = clienteActualId || clientes[0].id;
  }
  clienteActualId = esAdmin() ? sel.value : sesion.comitenteId;
  sincronizarBuscador();
  if (esAdmin() && VISTAS_CON_SELECTOR.includes(vistaActual) && clienteActualId) actualizarCuentaEnVivo(clienteActualId);
  const cli = clientesVisibles.find(c => c.id === clienteActualId);

  if (vistaActual === "alyc") renderAlyc(clientesVisibles);
  else if (vistaActual === "inicio") renderInicioManager(clientesVisibles);
  else if (vistaActual === "general") renderDashboard(clientesVisibles);
  else if (vistaActual === "dashboardCliente") renderDashboardCliente(cli);
  else if (vistaActual === "posiciones") renderPosiciones(cli);
  else if (vistaActual === "rendimiento") renderRendimiento(cli);
  else if (vistaActual === "cauciones") renderCaucionesGlobal(clientesVisibles);
  else if (vistaActual === "carry") renderCarryTrade(clientesVisibles);
  else if (vistaActual === "comitentes") renderVistaGeneral(clientesVisibles);
  else if (vistaActual === "mercado") renderMercadoContado();
  else if (vistaActual === "mapa") renderMapa();
  else if (vistaActual === "fondos") renderFondos();
  else if (vistaActual === "calendario") renderCalendario(clientesVisibles);
  else if (vistaActual === "mails") renderMails();
  renderTicker();
}

// ---------- Dashboard ----------

function renderDashboard(clientes) {
  const el = document.getElementById("view-general");
  const totalCartera = clientes.reduce((a, c) => a + (c.totalPortfolio || 0), 0);
  const enCaucionPesos = clientes.filter(c => c.pesos.cuentaCorriente < 0);
  const enCaucionUSD = clientes.filter(c => c.dolares.cuentaCorrienteUSD < 0);
  const totalCaucionPesos = enCaucionPesos.reduce((a, c) => a + Math.abs(c.pesos.cuentaCorriente), 0);
  const totalCaucionUSD = enCaucionUSD.reduce((a, c) => a + Math.abs(c.dolares.cuentaCorrienteUSD), 0);

  const filasCaucion = clientes.filter(c => c.pesos.cuentaCorriente < 0 || c.dolares.cuentaCorrienteUSD < 0).map(c => `
    <tr>
      <td>${c.id}</td><td>${c.nombre}</td>
      <td class="${c.pesos.cuentaCorriente < 0 ? "neg" : ""}">$ ${fmtMoney(c.pesos.cuentaCorriente)}</td>
      <td class="${c.dolares.cuentaCorrienteUSD < 0 ? "neg" : ""}">USD ${fmtMoney(c.dolares.cuentaCorrienteUSD)}</td>
    </tr>
  `).join("");

  el.innerHTML = `
    <div class="stats-row">
      <div class="stat-card">
        <span class="stat-label">Cartera total</span>
        <span class="stat-value">$ ${fmtMoney(totalCartera, 0)}</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Comitentes</span>
        <span class="stat-value">${clientes.length}</span>
      </div>
      <div class="stat-card ${totalCaucionPesos ? "warn" : ""}">
        <span class="stat-label">Caución en pesos</span>
        <span class="stat-value">$ ${fmtMoney(totalCaucionPesos, 0)}</span>
        <span class="stat-sub">${enCaucionPesos.length} cuenta(s)</span>
      </div>
      <div class="stat-card ${totalCaucionUSD ? "warn" : ""}">
        <span class="stat-label">Caución en USD</span>
        <span class="stat-value">USD ${fmtMoney(totalCaucionUSD, 0)}</span>
        <span class="stat-sub">${enCaucionUSD.length} cuenta(s)</span>
      </div>
    </div>
    <div class="panel">
      <h3>Cuentas con caución tomada</h3>
      ${filasCaucion ? `
        <table>
          <thead><tr><th>Comitente</th><th>Nombre</th><th>Cta cte $</th><th>Cta cte USD</th></tr></thead>
          <tbody>${filasCaucion}</tbody>
        </table>
      ` : `<p class="muted">Ninguna cuenta tiene caución tomada.</p>`}
    </div>
  `;
}

// ---------- Dashboard por comitente ----------

function renderDashboardCliente(cli) {
  const el = document.getElementById("view-dashboardCliente");

  const posPesos = (cli.detallePesos || []).map(p => ({ ...p, moneda: "ARS" }));
  const posDolares = (cli.detalleDolares || []).map(p => ({ ...p, moneda: "USD" }));
  const todas = [...posPesos, ...posDolares].map(p => ({ ...p, ...calcPosicion(p) }));

  let totalCostoARS = 0, totalResultadosARS = 0, totalValorARS = 0;
  todas.forEach(p => {
    const factorUnidad = p.factorUnidad !== undefined ? p.factorUnidad : (BONOS.includes(p.t) ? 0.01 : 1);
    const factor = p.c * factorUnidad;
    const fx = p.moneda === "USD" ? (p.tcPos || cli.tc || 0) : 1;
    if (!p.sinCosto) totalCostoARS += factor * p.co * fx;
    totalResultadosARS += p.resultados * fx;
    totalValorARS += p.importe * fx;
  });
  const rendimientoPct = totalCostoARS ? (totalResultadosARS / totalCostoARS) * 100 : null;

  let mejor = null, peor = null;
  todas.forEach(p => {
    if (p.sinCosto) return;
    if (!mejor || p.varPct > mejor.varPct) mejor = p;
    if (!peor || p.varPct < peor.varPct) peor = p;
  });

  const distFilas = todas
    .map(p => ({ ticker: p.t, valorARS: p.importe * (p.moneda === "USD" ? (p.tcPos || cli.tc || 0) : 1) }))
    .filter(p => p.valorARS > 0)
    .sort((a, b) => b.valorARS - a.valorARS);
  const distTop = distFilas.slice(0, 8);
  const distResto = distFilas.slice(8).reduce((a, p) => a + p.valorARS, 0);
  if (distResto > 0) distTop.push({ ticker: "Otros", valorARS: distResto });

  const saludo = esAdmin()
    ? `Cartera de <em>${titulo(cli.nombre)}.</em>`
    : `Hola, ${titulo(cli.nombre)}. <span class="soft">Esta es tu cartera.</span>`;
  const cauc = [];
  if (cli.pesos.cuentaCorriente < 0) cauc.push("$ " + fmtMoney(cli.pesos.cuentaCorriente, 0));
  if (cli.dolares.cuentaCorrienteUSD < 0) cauc.push("USD " + fmtMoney(cli.dolares.cuentaCorrienteUSD, 0));
  el.innerHTML = `
    <h1 class="hero-title">${saludo}</h1>
    <div class="hero-card">
      <div>
        <span class="pill">${LIVE_CLIENTES ? "Conectada a tu cuenta Equanima" : "Modo demo"}</span>
        <div class="stat-label" style="text-transform:none;font-size:13px">Capital actual</div>
        <h2 class="hero-big" style="border:0;padding:0;margin-bottom:8px">$ ${fmtMoney(cli.totalPortfolio, 0)}</h2>
        <p class="hero-sub">${todas.length} posiciones abiertas · T. cambio ${fmtMoney(cli.tc)}</p>
        <button class="btn-primary" onclick="irAVista('posiciones')">Ver posiciones →</button>
        <div class="hero-chips"><span>Solo lectura</span><span>${LIVE_CLIENTES ? "Datos desde Gallo" : "Datos de ejemplo"}</span></div>
      </div>
      <div class="mini-grid">
        <div class="mini ${rendimientoPct !== null && rendimientoPct < 0 ? "warn" : ""}"><span class="stat-label">Rendimiento</span>
          <b class="${rendimientoPct !== null ? (rendimientoPct < 0 ? "neg" : "pos") : ""}">${rendimientoPct !== null ? fmtPct(rendimientoPct) : "—"}</b><span class="stat-sub">Sobre costo actual</span></div>
        <div class="mini"><span class="stat-label">TIR anualizada</span><b>—</b><span class="stat-sub">Datos insuficientes</span></div>
        <div class="mini"><span class="stat-label">Mejor activo</span><b class="pos">${mejor ? mejor.t : "—"}</b><span class="stat-sub">${mejor ? fmtPct(mejor.varPct) : "Sin datos"}</span></div>
        <div class="mini"><span class="stat-label">Peor activo</span><b class="neg">${peor ? peor.t : "—"}</b><span class="stat-sub">${peor ? fmtPct(peor.varPct) : "Sin datos"}</span></div>
        ${cauc.length ? `<div class="mini warn" style="grid-column:span 2"><span class="stat-label">Caución tomada</span>
          <b>${cauc.join(" · ")}</b><span class="stat-sub">Saldo de cuenta corriente negativo</span></div>` : ""}
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <h3>Rendimiento del portfolio</h3>
        <p class="muted" style="text-align:center; padding: 30px 0;">
          Sin datos de evolución todavía — se arma con el histórico diario de operaciones.
        </p>
      </div>
      <div class="panel">
        <h3>Distribución de activos</h3>
        ${distTop.length ? distTop.map(p => `
          <div class="dist-row">
            <span class="dist-label">${p.ticker}</span>
            <div class="dist-bar-wrap"><div class="dist-bar" style="width:${totalValorARS ? (p.valorARS / totalValorARS * 100) : 0}%"></div></div>
            <span class="dist-pct">${totalValorARS ? fmtPct(p.valorARS / totalValorARS * 100) : "-"}</span>
          </div>
        `).join("") : `<p class="muted">Sin posiciones.</p>`}
      </div>
    </div>
  `;
  pintarPanelPL(el, cli.id, "");
}

// ---------- Posiciones (vista por comitente) ----------

let monedaPosiciones = "ARS";

function setMonedaPosiciones(m) {
  monedaPosiciones = m;
  render();
}

// Moneda en la que se expresa el resumen: la misma que elige el cliente en "Ver como cliente" (ARS / USD MEP / USD CCL).
function setMonedaResumen(m) {
  clienteVista.moneda = m;
  try { sessionStorage.setItem("monedaCli", m); } catch (e) { /* sin storage */ }
  render();
}

// Lo invertido y el cash de la cuenta, por moneda: "inv" y "cash" en la moneda original, "invARS" y "cashARS" en pesos para poder convertir.
function lineasCuenta(cli) {
  const d = cli.dolares || {}, p = cli.pesos || {};
  const lineas = [{ nombre: "Pesos", mon: "ARS", inv: p.valor || 0, invARS: p.valor || 0, cash: p.cuentaCorriente || 0, cashARS: p.cuentaCorriente || 0 }];
  if (d.mep && d.cable) {
    lineas.push({ nombre: "Dólar MEP", mon: "USD", inv: d.mep.valorUSD || 0, invARS: d.mep.valorARS || 0, cash: d.mep.efectivoUSD || 0, cashARS: d.mep.efectivoARS || 0 });
    lineas.push({ nombre: "Dólar cable", mon: "USD", inv: d.cable.valorUSD || 0, invARS: d.cable.valorARS || 0, cash: d.cable.efectivoUSD || 0, cashARS: d.cable.efectivoARS || 0 });
  } else lineas.push({ nombre: "Dólares", mon: "USD", inv: d.valorUSD || 0, invARS: d.valorARS || 0, cash: d.cuentaCorrienteUSD || 0, cashARS: d.cuentaCorrienteARS || 0 });
  return lineas.filter(l => Math.abs(l.inv) > 0.005 || Math.abs(l.cash) > 0.005);
}

function resumenCuentaHTML(cli) {
  const lineas = lineasCuenta(cli);
  const tasas = tasasCliente(cli), mon = monedaEfectiva(cli);
  const nombreMon = { ARS: "pesos", MEP: "dólares MEP", CCL: "dólares CCL" }[mon];
  const botones = [["ARS", "ARS"], ["MEP", "USD MEP"], ["CCL", "USD CCL"]].map(([k, n]) => `<button class="periodo-btn ${mon === k ? "active" : ""}" ${tasas[k] ? "" : "disabled"} onclick="setMonedaResumen('${k}')">${n}</button>`).join("");
  const invTot = lineas.reduce((a, l) => a + l.invARS, 0), cashTot = lineas.reduce((a, l) => a + l.cashARS, 0), total = invTot + cashTot;
  const orig = (v, m) => (m === "USD" ? "USD " : "$ ") + fmtMoney(v);
  const pct = v => (invTot > 0 && v > 0 ? fmtPct(v / invTot * 100) : "—");
  const filas = lineas.map(l => `
    <tr>
      <td><b>${l.nombre}</b></td>
      <td class="n">${Math.abs(l.inv) > 0.005 ? orig(l.inv, l.mon) : "—"}</td>
      <td class="n ${l.cash < 0 ? "neg" : ""}">${Math.abs(l.cash) > 0.005 ? orig(l.cash, l.mon) : "—"}</td>
      <td class="n"><b>${Math.abs(l.inv) > 0.005 ? fmtMon(cli, l.invARS) : "—"}</b></td>
      <td class="n ${l.cashARS < 0 ? "neg" : ""}"><b>${Math.abs(l.cash) > 0.005 ? fmtMon(cli, l.cashARS) : "—"}</b></td>
      <td class="n muted">${pct(l.invARS)}</td>
    </tr>`).join("");
  return `
    <div class="panel">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px">
        <h3 style="margin:0">Cuánto tiene invertido y cuánto en cash</h3>
        <div class="moneda-toggle" style="margin:0"><span class="muted" style="margin-right:8px">Ver todo en</span>${botones}</div>
      </div>
      <div class="stats-row">
        <div class="stat-card"><span class="stat-label">Invertido (posiciones)</span><span class="stat-value">${fmtMon(cli, invTot)}</span><span class="muted">${total > 0 && invTot > 0 ? fmtPct(invTot / (invTot + Math.max(cashTot, 0)) * 100) + " del patrimonio en posiciones" : ""}</span></div>
        <div class="stat-card ${cashTot < 0 ? "warn" : ""}"><span class="stat-label">Cash (cuenta corriente)</span><span class="stat-value ${cashTot < 0 ? "neg" : ""}">${fmtMon(cli, cashTot)}</span><span class="muted">${cashTot < 0 ? "saldo negativo: financiación (caución)" : "disponible"}</span></div>
        <div class="stat-card"><span class="stat-label">Valor de la cuenta</span><span class="stat-value">${fmtMon(cli, total)}</span><span class="muted">invertido + cash, en ${nombreMon}</span></div>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Moneda</th><th class="n">Invertido (orig.)</th><th class="n">Cash (orig.)</th><th class="n">Invertido en ${{ ARS: "ARS", MEP: "USD MEP", CCL: "USD CCL" }[mon]}</th><th class="n">Cash en ${{ ARS: "ARS", MEP: "USD MEP", CCL: "USD CCL" }[mon]}</th><th class="n">% de lo invertido</th></tr></thead>
        <tbody>${filas || `<tr><td colspan="6" class="muted">La cuenta no tiene posiciones ni saldos.</td></tr>`}</tbody>
        <tfoot><tr><td>Total</td><td></td><td></td><td class="n">${fmtMon(cli, invTot)}</td><td class="n ${cashTot < 0 ? "neg" : ""}">${fmtMon(cli, cashTot)}</td><td></td></tr></tfoot>
      </table></div>
      <p class="muted" style="margin-top:8px">Los dólares se pasan a la moneda elegida al tipo de cambio de la cuenta (MEP de Gallo; el CCL se ajusta por la brecha del día). Es la misma moneda que se usa en "Ver como cliente".</p>
      ${cli.alertas ? `<div class="alerta">${cli.alertas.map(a => `⚠️ ${a}`).join("<br>")}</div>` : ""}
    </div>`;
}

let clientePosicionesVisto = null; // al abrir otra cuenta se elige sola la pestaña (pesos o dólares) donde tiene más plata

function renderPosiciones(cli) {
  const el = document.getElementById("view-posiciones");
  if (clientePosicionesVisto !== cli.id) {
    clientePosicionesVisto = cli.id;
    const nP = (cli.detallePesos || []).length, nD = (cli.detalleDolares || []).length;
    if (nP || nD) monedaPosiciones = nD && (!nP || (cli.dolares.valorARS || 0) > (cli.pesos.valor || 0)) ? "USD" : "ARS";
  }
  const key = monedaPosiciones === "ARS" ? "detallePesos" : "detalleDolares";
  const simbolo = monedaPosiciones === "ARS" ? "$" : "USD";
  const posiciones = cli[key] || [];
  const ganancias = (cli.ganancias || []).filter(g => (g.moneda || "ARS") === monedaPosiciones);

  const totalNoRealizado = posiciones.reduce((a, p) => a + calcPosicion(p).resultados, 0);
  const totalRealizado = ganancias.reduce((a, g) => a + ((parseFloat(g.ventaRescate) || 0) - (parseFloat(g.costo) || 0)), 0);
  const totalTotal = totalNoRealizado + totalRealizado;

  el.innerHTML = `
    ${resumenCuentaHTML(cli)}

    <p class="muted" style="margin:14px 0 6px">Posiciones y resultados, según la moneda en la que cotiza cada activo:</p>
    <div class="moneda-toggle">
      <button class="periodo-btn ${monedaPosiciones === "ARS" ? "active" : ""}" onclick="setMonedaPosiciones('ARS')">Pesos</button>
      <button class="periodo-btn ${monedaPosiciones === "USD" ? "active" : ""}" onclick="setMonedaPosiciones('USD')">Dólares</button>
    </div>

    <div class="stats-row">
      <div class="stat-card">
        <span class="stat-label">Actuales</span>
        <span class="stat-value">${posiciones.length}</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Cerradas</span>
        <span class="stat-value">${ganancias.length}</span>
      </div>
      <div class="stat-card ${totalNoRealizado < 0 ? "warn" : ""}">
        <span class="stat-label">P&L no realizado</span>
        <span class="stat-value ${totalNoRealizado < 0 ? "neg" : "pos"}">${simbolo} ${fmtMoney(totalNoRealizado)}</span>
      </div>
      <div class="stat-card ${totalRealizado < 0 ? "warn" : ""}">
        <span class="stat-label">P&L realizado</span>
        <span class="stat-value ${totalRealizado < 0 ? "neg" : "pos"}">${simbolo} ${fmtMoney(totalRealizado)}</span>
      </div>
      <div class="stat-card ${totalTotal < 0 ? "warn" : ""}">
        <span class="stat-label">P&L total</span>
        <span class="stat-value ${totalTotal < 0 ? "neg" : "pos"}">${simbolo} ${fmtMoney(totalTotal)}</span>
      </div>
    </div>

    ${(cli.pesos.cuentaCorriente < 0 || cli.dolares.cuentaCorrienteUSD < 0) ? `
      <div class="panel"><h3>Caución de esta cuenta</h3><div id="caucionInline"></div></div>
    ` : ""}

    <div class="panel">
      <h3>Actuales</h3>
      <p class="muted">Valor, costo y P&L latente de posiciones abiertas. El costo promedio es el ponderado de las compras (una venta parcial no lo cambia; su resultado va aparte). Con asterisco (*): costo informado por Gallo, porque el historial no tiene compras que coincidan.</p>
      <div class="table-wrap" id="tablaActuales"></div>
    </div>

    <div class="panel">
      <h3>Cerradas</h3>
      <p class="muted">P&L realizado por activo. Cargá cantidad, costo y venta/rescate para cada posición cerrada.</p>
      <div class="table-wrap" id="tablaCerradas"></div>
    </div>
  `;

  if (document.getElementById("caucionInline")) renderCaucionCliente(cli, "caucionInline");
  renderActuales(cli, key, simbolo);
  renderCerradas(cli, monedaPosiciones, simbolo);
}

function renderCaucionCliente(cli, elId) {
  const el = document.getElementById(elId);
  const bloques = [];

  if (cli.pesos.cuentaCorriente < 0) {
    const fecha = cli.caucion.fechaInicioPesos || todayStr();
    const { dias, interes } = calcInteres(cli.pesos.cuentaCorriente, TASA_TNA_ARS, fecha);
    bloques.push(`
      <div class="caucion-box">
        <h4>Caución en pesos (24% TNA)</h4>
        <div class="row"><span>Saldo adeudado</span><b>$ ${fmtMoney(cli.pesos.cuentaCorriente)}</b></div>
        <div class="row"><span>Fecha inicio</span>
          ${esAdmin() ? `<input type="date" value="${fecha}" onchange="updateClienteField('${cli.id}','caucion.fechaInicioPesos', this.value); render();">` : `<b>${fecha}</b>`}
        </div>
        <div class="row"><span>Días transcurridos</span><b>${dias}</b></div>
        <div class="row"><span>Interés devengado</span><b>$ ${fmtMoney(interes)}</b></div>
        <div class="row"><span>Total adeudado hoy</span><b>$ ${fmtMoney(Math.abs(cli.pesos.cuentaCorriente) + interes)}</b></div>
      </div>
    `);
  }

  if (cli.dolares.cuentaCorrienteUSD < 0) {
    const fecha = cli.caucion.fechaInicioUSD || todayStr();
    const { dias, interes } = calcInteres(cli.dolares.cuentaCorrienteUSD, TASA_TNA_USD, fecha);
    bloques.push(`
      <div class="caucion-box">
        <h4>Caución en dólares (2% TNA)</h4>
        <div class="row"><span>Saldo adeudado</span><b>USD ${fmtMoney(cli.dolares.cuentaCorrienteUSD)}</b></div>
        <div class="row"><span>Fecha inicio</span>
          ${esAdmin() ? `<input type="date" value="${fecha}" onchange="updateClienteField('${cli.id}','caucion.fechaInicioUSD', this.value); render();">` : `<b>${fecha}</b>`}
        </div>
        <div class="row"><span>Días transcurridos</span><b>${dias}</b></div>
        <div class="row"><span>Interés devengado</span><b>USD ${fmtMoney(interes)}</b></div>
        <div class="row"><span>Total adeudado hoy</span><b>USD ${fmtMoney(Math.abs(cli.dolares.cuentaCorrienteUSD) + interes)}</b></div>
      </div>
    `);
  }

  el.innerHTML = `<div class="caucion-grid">${bloques.join("")}</div>`;
}

function renderActuales(cli, key, simbolo) {
  const el = document.getElementById("tablaActuales");
  const filas = cli[key] || [];
  if (!filas.length) {
    const otra = key === "detallePesos" ? "detalleDolares" : "detallePesos", nOtra = (cli[otra] || []).length;
    el.innerHTML = `<p class="muted">No hay posiciones abiertas en ${key === "detallePesos" ? "pesos" : "dólares"}.${nOtra ? ` La cuenta tiene ${nOtra} en ${otra === "detalleDolares" ? "dólares" : "pesos"}: <button onclick="setMonedaPosiciones('${otra === "detalleDolares" ? "USD" : "ARS"}')">Ver ${otra === "detalleDolares" ? "dólares" : "pesos"}</button>` : ""}</p>`;
    return;
  }
  const etqMon = { ARS: "ARS", MEP: "USD MEP", CCL: "USD CCL" }[monedaEfectiva(cli)];
  const enMon = (pos, importe) => fmtMon(cli, importe * (key === "detalleDolares" ? (pos.tcPos || cli.tc || 0) : 1));
  let totalARSMon = 0;
  let totalImporte = 0, totalResultados = 0;
  const filaHtml = (pos, i) => {
    const { importe, resultados } = calcPosicion(pos);
    totalImporte += importe; totalResultados += resultados; totalARSMon += importe * (key === "detalleDolares" ? (pos.tcPos || cli.tc || 0) : 1);
    const esBono = pos.factorUnidad !== undefined ? pos.factorUnidad === 0.01 : BONOS.includes(pos.t);
    const tipo = esBono ? "Bono/Letra" : "Acción/CEDEAR";
    return `
      <tr>
        <td>${tickerMoneda(pos, key === "detalleDolares" ? "USD" : "ARS")}<br><span class="muted" style="font-size:11px">${pos.n}</span></td>
        <td>${simbolo} ${fmtMoney(importe)}</td>
        <td><b>${enMon(pos, importe)}</b></td>
        <td>${esAdmin() ? `<input type="number" value="${pos.c}" step="any" onchange="editarPosicion('${cli.id}','${key}',${i},'c',this.value)">` : fmtMoney(pos.c, 0)}</td>
        <td>${esAdmin() ? `<input type="number" value="${pos.p}" step="any" onchange="editarPosicion('${cli.id}','${key}',${i},'p',this.value)">` : fmtMoney(pos.p)}</td>
        <td>${esAdmin() ? `<input type="number" value="${pos.co}" step="any" onchange="editarPosicion('${cli.id}','${key}',${i},'co',this.value)">` : fmtMoney(pos.co) + (pos.co > 0 && !pos.costoDeCompras ? ` <span class="muted" title="Costo informado por Gallo: el historial no tiene compras que coincidan con esta tenencia.">*</span>` : "")}</td>
        <td class="${resultados < 0 ? "neg" : "pos"}">${simbolo} ${fmtMoney(resultados)}</td>
        <td class="muted">-</td>
        <td>${tipo}</td>
        <td>Equanima</td>
        <td>${esAdmin() ? `<button onclick="borrarPosicion('${cli.id}','${key}',${i})">✕</button>` : ""}</td>
      </tr>
    `;
  };
  // En dólares las posiciones se separan en dólar MEP y dólar cable, cada una con su subtotal (se conserva el índice de cada fila
  // porque el admin edita por posición).
  const grupos = key === "detalleDolares" ? [["Dólar MEP", p => !p.cable], ["Dólar cable", p => !!p.cable]] : [["", () => true]];
  const filasHtml = grupos.map(([nombre, sel]) => {
    const idx = filas.map((p, i) => i).filter(i => sel(filas[i]));
    if (!idx.length) return "";
    const sub = idx.reduce((a, i) => { const c = calcPosicion(filas[i]); return { v: a.v + c.importe, r: a.r + c.resultados }; }, { v: 0, r: 0 });
    const cuerpo = idx.map(i => filaHtml(filas[i], i)).join("");
    if (grupos.length === 1 || (grupos.every(g => filas.some(g[1])) === false)) return cuerpo;
    return `<tr class="tn-grupo"><td colspan="11">${nombre} · ${idx.length} ${idx.length === 1 ? "posición" : "posiciones"}</td></tr>${cuerpo}
      <tr class="tn-sub"><td>Subtotal ${nombre}</td><td>${simbolo} ${fmtMoney(sub.v)}</td><td>${fmtMon(cli, idx.reduce((a, i) => a + calcPosicion(filas[i]).importe * (key === "detalleDolares" ? (filas[i].tcPos || cli.tc || 0) : 1), 0))}</td><td></td><td></td><td></td><td class="${sub.r < 0 ? "neg" : "pos"}">${simbolo} ${fmtMoney(sub.r)}</td><td></td><td></td><td></td><td></td></tr>`;
  }).join("");
  el.innerHTML = `
    <table>
      <thead>
        <tr><th>Activo</th><th>Valor</th><th>Valor en ${etqMon}</th><th>Cantidad</th><th>Precio</th><th>Costo Prom.</th>
        <th>P&L No Realiz.</th><th>P&L Realiz.</th><th>Tipo</th><th>Broker</th><th></th></tr>
      </thead>
      <tbody>${filasHtml}</tbody>
      <tfoot>
        <tr><td>Subtotal</td><td>${simbolo} ${fmtMoney(totalImporte)}</td><td><b>${fmtMon(cli, totalARSMon)}</b></td><td></td><td></td><td></td>
        <td class="${totalResultados < 0 ? "neg" : "pos"}">${simbolo} ${fmtMoney(totalResultados)}</td><td></td><td></td><td></td><td></td></tr>
      </tfoot>
    </table>
    ${esAdmin() ? `<button onclick="agregarPosicion('${cli.id}','${key}')">+ Agregar posición</button>` : ""}
  `;
}

function editarPosicion(id, key, idx, campo, valor) {
  const cli = getClientes().find(c => c.id === id);
  cli[key][idx][campo] = parseFloat(valor.toString().replace(",", ".")) || 0;
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id][key] = cli[key];
  saveOverrides(overrides);
  render();
}

function agregarPosicion(id, key) {
  const cli = getClientes().find(c => c.id === id);
  cli[key].push({ t: "NUEVO", n: "", c: 0, p: 0, co: 0, pa: 0 });
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id][key] = cli[key];
  saveOverrides(overrides);
  render();
}

function borrarPosicion(id, key, idx) {
  const cli = getClientes().find(c => c.id === id);
  cli[key].splice(idx, 1);
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id][key] = cli[key];
  saveOverrides(overrides);
  render();
}

function renderCerradas(cli, moneda, simbolo) {
  const el = document.getElementById("tablaCerradas");
  const todas = cli.ganancias || [];
  const indices = todas.map((g, i) => i).filter(i => (todas[i].moneda || "ARS") === moneda);
  if (!indices.length) {
    el.innerHTML = `<p class="muted">Todavía no hay posiciones cerradas con movimientos económicos.</p>`;
  } else {
    const filas = indices.map(i => {
      const g = todas[i];
      const costo = parseFloat(g.costo) || 0;
      const venta = parseFloat(g.ventaRescate) || 0;
      const pnl = venta - costo;
      const pct = costo ? (pnl / costo) * 100 : null;
      return `
        <tr>
          <td>${esAdmin() ? `<input value="${g.ticker}" onchange="editarGanancia('${cli.id}',${i},'ticker',this.value)">` : g.ticker}</td>
          <td>Equanima</td>
          <td>${esAdmin() ? `<input type="number" value="${g.cantidad || 0}" step="any" onchange="editarGanancia('${cli.id}',${i},'cantidad',this.value)">` : fmtMoney(g.cantidad || 0, 0)}</td>
          <td>${esAdmin() ? `<input type="number" value="${g.costo || 0}" step="any" onchange="editarGanancia('${cli.id}',${i},'costo',this.value)">` : fmtMoney(g.costo || 0)}</td>
          <td>${esAdmin() ? `<input type="number" value="${g.ventaRescate || 0}" step="any" onchange="editarGanancia('${cli.id}',${i},'ventaRescate',this.value)">` : fmtMoney(g.ventaRescate || 0)}</td>
          <td class="${pnl < 0 ? "neg" : "pos"}">${simbolo} ${fmtMoney(pnl)}</td>
          <td class="${pct !== null && pct < 0 ? "neg" : pct !== null ? "pos" : ""}">${pct !== null ? fmtPct(pct) : "-"}</td>
          <td>${esAdmin() ? `<input type="date" value="${g.fecha}" onchange="editarGanancia('${cli.id}',${i},'fecha',this.value)">` : g.fecha}</td>
          <td>${esAdmin() ? `<button onclick="borrarGanancia('${cli.id}',${i})">✕</button>` : ""}</td>
        </tr>
      `;
    }).join("");
    el.innerHTML = `
      <table>
        <thead><tr><th>Activo</th><th>Broker</th><th>Cantidad</th><th>Costo</th><th>Venta/Rescate</th>
        <th>P&L Realiz.</th><th>%</th><th>Período</th><th></th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
    `;
  }
  if (esAdmin()) {
    el.insertAdjacentHTML("beforeend", `<button onclick="agregarGanancia('${cli.id}','${moneda}')">+ Agregar posición cerrada</button>`);
  }
}

function editarGanancia(id, idx, campo, valor) {
  const cli = getClientes().find(c => c.id === id);
  if (!cli.ganancias) cli.ganancias = [];
  const numerico = ["cantidad", "costo", "ventaRescate"].includes(campo);
  cli.ganancias[idx][campo] = numerico ? (parseFloat(valor.toString().replace(",", ".")) || 0) : valor;
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id].ganancias = cli.ganancias;
  saveOverrides(overrides);
  render();
}

function agregarGanancia(id, moneda) {
  const cli = getClientes().find(c => c.id === id);
  if (!cli.ganancias) cli.ganancias = [];
  cli.ganancias.push({ fecha: todayStr(), ticker: "", cantidad: 0, costo: 0, ventaRescate: 0, moneda: moneda || "ARS" });
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id].ganancias = cli.ganancias;
  saveOverrides(overrides);
  render();
}

function borrarGanancia(id, idx) {
  const cli = getClientes().find(c => c.id === id);
  cli.ganancias.splice(idx, 1);
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id].ganancias = cli.ganancias;
  saveOverrides(overrides);
  render();
}

// ---------- Rendimiento ----------

let periodoRendimiento = "hoy";
let rendFechas = { desde: "", hasta: "" }; // período a elección: si hay alguna fecha, manda por sobre los botones

function setPeriodoRendimiento(p) {
  periodoRendimiento = p;
  rendFechas = { desde: "", hasta: "" };
  render();
}

function setFechasRendimiento(k, v) {
  rendFechas[k] = v;
  if (rendFechas.desde && rendFechas.hasta && rendFechas.desde > rendFechas.hasta) [rendFechas.desde, rendFechas.hasta] = [rendFechas.hasta, rendFechas.desde];
  periodoRendimiento = rendFechas.desde || rendFechas.hasta ? "custom" : "hoy";
  render();
}

// Rango del período en fechas ISO (desde null = sin límite).
function rangoRendimiento(periodo, fechas = rendFechas) {
  const hoy = todayStr();
  const d = new Date(); d.setHours(0, 0, 0, 0);
  const iso = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  if (periodo === "hoy") return { desde: hoy, hasta: hoy };
  if (periodo === "semana") { const x = new Date(d); x.setDate(d.getDate() - 6); return { desde: iso(x), hasta: hoy }; }
  if (periodo === "mes") return { desde: iso(new Date(d.getFullYear(), d.getMonth(), 1)), hasta: hoy };
  if (periodo === "año") return { desde: `${d.getFullYear()}-01-01`, hasta: hoy };
  if (periodo === "custom") return { desde: fechas.desde || null, hasta: fechas.hasta || hoy };
  return { desde: null, hasta: hoy }; // total
}

const REND_MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const rendPnl = g => (parseFloat(g.ventaRescate) || 0) - (parseFloat(g.costo) || 0);
const rendDmy = f => { if (!f) return "—"; const [y, m, d] = f.split("-"); return `${d}/${m}/${y}`; };

// ---------- Cobros y cauciones del período (compartido por la vista del manager y la del cliente) ----------

const REND_OPT = { sin: false }; // las rentas sin desglose de capital no suman al resultado salvo que se pida
const RENDF = {};                             // "cuenta|desde|hasta" -> { ts, datos, error, cargando }

function rendFlujos(cid, desde, hasta, alCargar) {
  const k = `${cid}|${desde || ""}|${hasta}`, c = RENDF[k];
  if (!c || (!c.cargando && Date.now() - c.ts > 60000)) {
    RENDF[k] = { ...(c || {}), ts: c ? c.ts : 0, cargando: true };
    const q = new URLSearchParams({ ...(desde ? { desde } : {}), hasta }).toString();
    fetch(`/api/cuenta/${encodeURIComponent(cid)}/flujos?${q}`, { headers: { Authorization: "Bearer " + (sesion && sesion.token) } })
      .then(r => r.json())
      .then(j => { RENDF[k] = { ts: Date.now(), datos: j.ok ? j : null, error: j.ok ? null : (j.error || "No se pudo traer") }; alCargar(); })
      .catch(() => { RENDF[k] = { ts: Date.now(), datos: null, error: "No se pudo traer los cobros y las cauciones" }; alCargar(); });
  }
  return RENDF[k];
}

function rendOpt(k, v, estilo) {
  REND_OPT[k] = !!v;
  if (estilo === "m") render(); else renderCliente();
}

// Resultado por moneda: ventas + cobros (+ rentas sin desglose y cauciones si se eligió sumarlas).
function rendModelo(trades, f) {
  const out = {};
  ["ARS", "USD"].forEach(mon => {
    const ventas = trades.filter(g => (g.moneda || "ARS") === mon).reduce((a, g) => a + rendPnl(g), 0);
    const cobros = f ? f.cobros.filter(x => x.mon === mon && x.desglose).reduce((a, x) => a + x.renta, 0) : 0;
    const sin = f ? f.cobros.filter(x => x.mon === mon && !x.desglose).reduce((a, x) => a + x.monto, 0) : 0;
    const t = f ? f.cauciones.totales[mon] : { costo: 0, renta: 0, n: 0 };
    const total = ventas + cobros + (REND_OPT.sin ? sin : 0) + t.costo + t.renta;
    out[mon] = { ventas, cobros, sin, costo: t.costo, renta: t.renta, n: t.n, total, hay: !!(ventas || cobros || sin || t.costo || t.renta) };
  });
  return out;
}


// Tarjetas de arriba de Rendimiento: dividendos y rentas cobrados, costo de cauciones y resultado neto, por moneda.
function rendTarjetas(cid, trades, desde, hasta, estilo) {
  const m = estilo === "m";
  const repintar = () => { if (m ? vistaActual === "rendimiento" : (clienteVista.id && clienteVista.tab === "rendimiento")) (m ? render : renderCliente)(); };
  const est = rendFlujos(cid, desde, hasta, repintar);
  const cargando = !est || (est.cargando && !est.datos);
  if (cargando || !est.datos) {
    const t = cargando ? "Cargando cobros y cauciones…" : (est.error || "No hay datos de cobros y cauciones");
    return m ? `<div class="stats-row"><div class="stat-card"><span class="stat-label">Cobros y cauciones</span><span class="stat-sub">${t}</span></div></div>` : "";
  }
  const mod = rendModelo(trades, est.datos);
  const cls = v => (v < 0 ? (m ? "neg" : "cv-rojo") : (m ? "pos" : "cv-verde"));
  const fmt = (v, mon) => (v > 0 ? "+" : v < 0 ? "-" : "") + (mon === "USD" ? "USD " : "$ ") + fmtMoney(Math.abs(v), mon === "USD" ? 2 : 2);
  const nCob = mon => est.datos.cobros.filter(x => x.mon === mon && x.desglose).length;
  const card = (etq, v, mon, sub, neutro) => m
    ? `<div class="stat-card ${!neutro && v < 0 ? "warn" : ""}"><span class="stat-label">${etq}</span><span class="stat-value ${neutro ? "" : cls(v)}">${fmt(v, mon)}</span>${sub ? `<span class="stat-sub">${sub}</span>` : ""}</div>`
    : `<section class="cv-card cv-kpi"><span class="cv-etq">${etq}</span><div class="cv-kpi-n ${neutro ? "" : cls(v)}">${fmt(v, mon)}</div>${sub ? `<span class="cv-sub">${sub}</span>` : ""}</section>`;
  const por = mon => {
    const x = mod[mon], sufijo = mon === "USD" ? "(USD)" : "($)";
    // Quien no tomó ni colocó cauciones en el período no ve nada de cauciones: tarjeta y texto salen.
    const hayCau = !!(x.n || x.costo || x.renta);
    return [
      card(`Dividendos y rentas cobrados ${sufijo}`, x.cobros, mon, `${nCob(mon)} cobros${x.sin && !REND_OPT.sin ? " · más rentas sin desglose de capital" : ""}`),
      hayCau ? card(`Costo de cauciones ${sufijo}`, x.costo, mon, x.renta ? `Renta de colocadas: ${fmt(x.renta, mon)}` : "Cauciones tomadas del período") : "",
      card(`Resultado neto ${sufijo}`, x.total, mon, hayCau ? "Ventas + dividendos y rentas + cauciones" : "Ventas + dividendos y rentas"),
    ].join("");
  };
  return m ? `<div class="stats-row">${por("ARS")}</div><div class="stats-row">${por("USD")}</div>` : `<div class="cv-grid cv-grid3">${por("ARS")}${por("USD")}</div>`;
}

function rendHtmlFlujos(cid, trades, desde, hasta, estilo) {
  const m = estilo === "m";
  const repintar = () => { if (m ? vistaActual === "rendimiento" : (clienteVista.id && clienteVista.tab === "rendimiento")) (m ? render : renderCliente)(); };
  const panel = (t, b) => (m ? `<div class="panel"><h3>${t}</h3>${b}</div>` : cvTarjeta(t, b));
  const nota = t => `<p class="${m ? "muted" : "cv-nota"}">${t}</p>`;
  const est = rendFlujos(cid, desde, hasta, repintar);
  if (!est || est.cargando && !est.datos) return panel("Cobros y cauciones", `<p class="${m ? "muted" : "cv-vacio"}">Cargando cobros y cauciones…</p>`);
  if (!est.datos) return panel("Cobros y cauciones", `<p class="${m ? "muted" : "cv-vacio"}">${est.error || "No hay datos de cobros y cauciones para esta cuenta."}</p>`);
  const f = est.datos, mod = rendModelo(trades, f);
  const cls = v => (v < 0 ? (m ? "neg" : "cv-rojo") : (m ? "pos" : "cv-verde"));
  const sg = (v, mon, d) => { const s = mon === "USD" ? "USD " : "$ "; return (v > 0 ? "+" : v < 0 ? "-" : "") + s + fmtMoney(Math.abs(v), d === undefined ? (mon === "USD" ? 2 : 0) : d); };
  const monedas = ["ARS", "USD"].filter(mon => mod[mon].hay);
  const rotulo = desde ? `${rendDmy(desde)} al ${rendDmy(hasta)}` : `hasta el ${rendDmy(hasta)}`;
  const td = (v, mon, fuerte) => `<td class="${m ? "" : "n "}${cls(v)}">${fuerte ? "<b>" : ""}${v ? sg(v, mon) : "—"}${fuerte ? "</b>" : ""}</td>`;
  const fila = (nombre, key, extra) => `<tr><td>${nombre}</td>${monedas.map(mon => td(mod[mon][key], mon)).join("")}</tr>`;
  const sinHay = monedas.some(mon => mod[mon].sin);
  // Cauciones: solo se muestran (filas, tabla y título) si la cuenta tomó o colocó alguna en el período.
  const hayCau = ["ARS", "USD"].some(mon => { const t = f.cauciones.totales[mon]; return t.n || t.costo || t.renta; });

  const opciones = `
    <div style="display:flex;gap:18px;flex-wrap:wrap;margin:4px 0 12px;font-size:13px">
      ${sinHay ? `<label style="display:flex;gap:6px;align-items:center;cursor:pointer" title="Pagos de renta y amortización de títulos que ya no figuran en el cronograma: no se puede separar el interés de la devolución de capital"><input type="checkbox" ${REND_OPT.sin ? "checked" : ""} onchange="rendOpt('sin', this.checked, '${estilo}')"> Sumar rentas sin desglose de capital</label>` : ""}
    </div>`;

  const resumen = monedas.length ? `
    ${opciones}
    <div class="${m ? "table-wrap" : "cv-tabla"}"><table>
      <thead><tr><th></th>${monedas.map(mon => `<th class="${m ? "" : "n"}">${mon === "USD" ? "Dólares" : "Pesos"}</th>`).join("")}</tr></thead>
      <tbody>
        ${fila("Ganancia por ventas", "ventas")}
        ${fila("Cobros: dividendos y rentas", "cobros")}
        ${sinHay ? `<tr><td>Rentas sin desglose de capital <span class="${m ? "muted" : "cv-sub"}">${REND_OPT.sin ? "(sumadas)" : "(no sumadas)"}</span></td>${monedas.map(mon => `<td class="${m ? "" : "n "}${m ? "muted" : "cv-gris"}">${mod[mon].sin ? sg(mod[mon].sin, mon) : "—"}</td>`).join("")}</tr>` : ""}
        ${hayCau ? `<tr><td>Cauciones tomadas: costo</td>${monedas.map(mon => td(mod[mon].costo, mon)).join("")}</tr>
        <tr><td>Cauciones colocadas: renta</td>${monedas.map(mon => td(mod[mon].renta, mon)).join("")}</tr>` : ""}
        <tr><td><b>Resultado neto del período</b></td>${monedas.map(mon => td(mod[mon].total, mon, true)).join("")}</tr>
      </tbody>
    </table></div>` : `<p class="${m ? "muted" : "cv-vacio"}">No hay ventas ni cobros${hayCau ? " ni cauciones" : ""} entre ${rotulo}.</p>`;

  // Cobros del período.
  const cobros = f.cobros.slice(0, 400);
  const tablaCobros = cobros.length ? `
    <div class="${m ? "table-wrap" : "cv-tabla"}"><table>
      <thead><tr><th>Fecha</th><th>Activo</th><th>Tipo</th><th class="${m ? "" : "n"}">Cobrado</th><th class="${m ? "" : "n"}">Interés o dividendo</th><th>Mon.</th></tr></thead>
      <tbody>${cobros.map(x => `<tr><td class="nw">${rendDmy(x.f)}</td><td><b>${esc(x.t || "—")}</b></td><td>${x.desglose ? x.tipo : `<span title="No se puede separar el interés de la devolución de capital">${x.tipo}</span>`}</td>
        <td class="${m ? "" : "n"}">${sg(x.monto, x.mon).replace(/^\+/, "")}</td>
        <td class="${m ? "" : "n"} ${x.desglose ? cls(x.renta) : (m ? "muted" : "cv-gris")}">${x.desglose ? sg(x.renta, x.mon) : "sin desglose"}</td><td>${x.mon}</td></tr>`).join("")}</tbody>
    </table></div>
    ${nota(`Dividendos y rentas cobrados en la cuenta. En los pagos de bonos y ONs el cronograma de la emisión permite separar el interés de la amortización; cuando no hay cronograma el pago figura "sin desglose" y por defecto no se suma. ${f.cobros.length > 400 ? `Se muestran los 400 más recientes de ${f.cobros.length}.` : ""}`)}` : `<p class="${m ? "muted" : "cv-vacio"}">No hay cobros de dividendos ni rentas entre ${rotulo}.</p>`;

  // Cauciones del período: resumen por lado y moneda, y el detalle de cada operación.
  const cau = f.cauciones, filasCau = [];
  ["ARS", "USD"].forEach(mon => {
    const t = cau.totales[mon];
    if (!t.n) return;
    const nT = cau.detalle.filter(x => x.mon === mon && x.lado === "Tomadora").length, nC = cau.detalle.filter(x => x.mon === mon && x.lado === "Colocadora").length;
    if (nT) filasCau.push(`<tr><td>Tomadas en ${mon === "USD" ? "dólares" : "pesos"}</td><td class="${m ? "" : "n"}">${nT}</td>${td(t.costo, mon)}</tr>`);
    if (nC) filasCau.push(`<tr><td>Colocadas en ${mon === "USD" ? "dólares" : "pesos"}</td><td class="${m ? "" : "n"}">${nC}</td>${td(t.renta, mon)}</tr>`);
  });
  const detalleCau = cau.detalle.slice(0, 300).map(x => `<tr><td class="nw">${rendDmy(x.f)}</td><td>${x.lado}</td><td class="${m ? "" : "n"}">${sg(x.capital, x.mon).replace(/^\+/, "")}</td>${td(x.interes, x.mon)}<td>${x.mon}</td></tr>`).join("");
  const tablaCau = filasCau.length ? `
    <div class="${m ? "table-wrap" : "cv-tabla"}"><table>
      <thead><tr><th></th><th class="${m ? "" : "n"}">Operaciones</th><th class="${m ? "" : "n"}">Resultado</th></tr></thead>
      <tbody>${filasCau.join("")}</tbody>
    </table></div>
    <details style="margin-top:10px"><summary style="cursor:pointer;font-size:13px">Ver el detalle de cada caución</summary>
      <div class="${m ? "table-wrap" : "cv-tabla"}"><table>
        <thead><tr><th>Fecha</th><th>Lado</th><th class="${m ? "" : "n"}">Capital</th><th class="${m ? "" : "n"}">Interés</th><th>Mon.</th></tr></thead>
        <tbody>${detalleCau}</tbody>
      </table></div>
      ${cau.detalle.length > 300 ? nota(`Se muestran las 300 más recientes de ${cau.detalle.length}.`) : ""}
    </details>
    ${nota(`El costo es el interés pagado en las cauciones tomadas (lo que se devolvió de más sobre el capital recibido); la renta es lo cobrado en las colocadas. Se cuentan las cauciones concertadas en el período con sus dos patas liquidadas${cau.incompletas ? `; ${cau.incompletas} sin liquidar o incompletas quedan afuera` : ""}.`)}` : `<p class="${m ? "muted" : "cv-vacio"}">No hay cauciones entre ${rotulo}.</p>`;

  return panel(`Resultado del período con cobros${hayCau ? " y cauciones" : ""} · ${rotulo}`, resumen) + panel("Cobros del período", tablaCobros) + (hayCau ? panel("Cauciones del período", tablaCau) : "");
}

function renderRendimiento(cli) {
  const el = document.getElementById("view-rendimiento");
  const periodos = [
    { key: "hoy", label: "Hoy" },
    { key: "semana", label: "Semana" },
    { key: "mes", label: "Mes" },
    { key: "año", label: "Año" },
    { key: "total", label: "Total" },
  ];
  const { desde, hasta } = rangoRendimiento(periodoRendimiento);
  const tabsHtml = `
    <div class="periodo-tabs" style="flex-wrap:wrap;align-items:center">
      ${periodos.map(p => `<button class="periodo-btn ${periodoRendimiento === p.key ? "active" : ""}" onclick="setPeriodoRendimiento('${p.key}')">${p.label}</button>`).join("")}
      <span class="pl-fechas" style="margin-left:auto">${periodoRendimiento === "custom" ? "<b>Período elegido</b> · " : "Elegir fechas · "}Desde
        <input type="date" value="${rendFechas.desde || (periodoRendimiento === "custom" ? "" : desde || "")}" onchange="setFechasRendimiento('desde', this.value)">
        Hasta <input type="date" value="${rendFechas.hasta || (periodoRendimiento === "custom" ? "" : hasta)}" max="${todayStr()}" onchange="setFechasRendimiento('hasta', this.value)"></span>
    </div>`;

  const trades = (cli.ganancias || []).filter(g => g.fecha && (!desde || g.fecha >= desde) && g.fecha <= hasta)
    .sort((a, b) => b.fecha.localeCompare(a.fecha));
  const tabla = rendTablaTrades(trades, desde, hasta);

  if (periodoRendimiento === "hoy") {
    const resultadoDiaPesos = (cli.detallePesos || []).reduce((a, p) => a + calcPosicion(p).resultadoDia, 0);
    const resultadoDiaDolares = (cli.detalleDolares || []).reduce((a, p) => a + calcPosicion(p).resultadoDia, 0);
    const realizadoHoy = trades.filter(g => (g.moneda || "ARS") === "ARS").reduce((a, g) => a + rendPnl(g), 0);
    el.innerHTML = `
      ${tabsHtml}
      <div class="stats-row">
        <div class="stat-card ${resultadoDiaPesos < 0 ? "warn" : ""}">
          <span class="stat-label">Resultado del día ($)</span>
          <span class="stat-value ${resultadoDiaPesos < 0 ? "neg" : "pos"}">$ ${fmtMoney(resultadoDiaPesos)}</span>
        </div>
        <div class="stat-card ${resultadoDiaDolares < 0 ? "warn" : ""}">
          <span class="stat-label">Resultado del día (USD)</span>
          <span class="stat-value ${resultadoDiaDolares < 0 ? "neg" : "pos"}">USD ${fmtMoney(resultadoDiaDolares)}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Realizado hoy</span>
          <span class="stat-value ${realizadoHoy < 0 ? "neg" : "pos"}">$ ${fmtMoney(realizadoHoy)}</span>
        </div>
      </div>
      ${rendTarjetas(cli.id, trades, desde, hasta, "m")}
      <p class="muted">Basado en el precio vs. precio anterior cargado para cada posición, más lo realizado hoy (ganancias/pérdidas cerradas).</p>
      ${rendHtmlFlujos(cli.id, trades, desde, hasta, "m")}
      ${tabla}
    `;
  } else {
    renderRendimientoPeriodo(cli, el, tabsHtml, trades, desde, hasta, tabla);
  }
}

// Precio por unidad de una operación cerrada: el que trae la fila (en la convención del mercado) o, si no lo trae, el total sobre la cantidad.
function precioDe(g, campo, total) {
  const v = parseFloat(g[campo]);
  if (isFinite(v) && v > 0) return v;
  const q = parseFloat(g.cantidad) || 0;
  return q ? (parseFloat(g[total]) || 0) / q : 0;
}
// Operaciones cerradas del período: cuándo se abrió la posición, cuándo se cerró y cuánto se ganó o perdió.
function rendTablaTrades(trades, desde, hasta) {
  const rotulo = desde ? `${rendDmy(desde)} al ${rendDmy(hasta)}` : `hasta el ${rendDmy(hasta)}`;
  if (!trades.length) return `<div class="panel"><h3>Operaciones cerradas</h3><p class="muted">No hay operaciones cerradas entre ${rotulo}.</p></div>`;
  const dias = (a, b) => (a && b ? Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000) : null);
  const filas = trades.slice(0, 500).map(g => {
    const pnl = rendPnl(g), costo = parseFloat(g.costo) || 0, sim = (g.moneda || "ARS") === "USD" ? "USD" : "$";
    const d = dias(g.apertura, g.fecha);
    return `<tr>
      <td><b>${g.ticker}</b></td>
      <td>${sim === "USD" ? "USD" : "ARS"}</td>
      <td>${fmtMoney(g.cantidad, 0)}</td>
      <td>${g.apertura ? rendDmy(g.apertura) : '<span class="muted" title="Compra anterior al historial cargado">—</span>'}</td>
      <td>${rendDmy(g.fecha)}</td>
      <td>${d === null ? "—" : d}</td>
      <td>${sim} ${fmtMoney(precioDe(g, "precioCompra", "costo"), 2)}</td>
      <td>${sim} ${fmtMoney(precioDe(g, "precioVenta", "ventaRescate"), 2)}</td>
      <td class="${pnl < 0 ? "neg" : "pos"}"><b>${pnl > 0 ? "+" : ""}${sim} ${fmtMoney(pnl)}</b></td>
      <td class="${pnl < 0 ? "neg" : "pos"}">${costo ? (pnl > 0 ? "+" : "") + fmtPct((pnl / costo) * 100) : "—"}</td>
    </tr>`;
  }).join("");
  const tot = mon => trades.filter(g => (g.moneda || "ARS") === mon).reduce((a, g) => a + rendPnl(g), 0);
  const nUsd = trades.filter(g => g.moneda === "USD").length;
  const pie = [["ARS", "$"], ...(nUsd ? [["USD", "USD"]] : [])].map(([m, s]) => {
    const v = tot(m);
    return `<tr><td colspan="8"><b>Resultado ${m}</b></td><td class="${v < 0 ? "neg" : "pos"}" colspan="2"><b>${v > 0 ? "+" : ""}${s} ${fmtMoney(v)}</b></td></tr>`;
  }).join("");
  return `
    <div class="panel">
      <h3>Operaciones cerradas · ${rotulo}</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Activo</th><th>Mon.</th><th>Cantidad</th><th>Apertura</th><th>Cierre</th><th>Días</th><th>Precio de compra</th><th>Precio de venta</th><th>Resultado</th><th>%</th></tr></thead>
        <tbody>${filas}</tbody><tfoot>${pie}</tfoot>
      </table></div>
      <p class="muted">Cada fila es una venta. <b>Apertura</b> = fecha de la primera compra de esa posición; el precio de compra es el promedio ponderado de lo comprado hasta la venta. ${trades.length > 500 ? `Se muestran las 500 más recientes de ${trades.length}.` : ""}</p>
    </div>`;
}

function renderRendimientoPeriodo(cli, el, tabsHtml, enRango, desde, hasta, tabla) {
  const pesos = enRango.filter(g => (g.moneda || "ARS") === "ARS");
  const dolares = enRango.filter(g => g.moneda === "USD");
  const totalPnl = pesos.reduce((a, g) => a + rendPnl(g), 0);
  const totalCosto = pesos.reduce((a, g) => a + (parseFloat(g.costo) || 0), 0);
  const variacionPct = totalCosto ? (totalPnl / totalCosto) * 100 : null;
  const totalUsd = dolares.reduce((a, g) => a + rendPnl(g), 0);

  // Agrupar para el gráfico: por día si el rango es corto, por mes si es largo.
  const primera = enRango.length ? enRango[enRango.length - 1].fecha : hasta;
  const inicioReal = desde || primera;
  const dur = Math.round((Date.parse(hasta + "T12:00:00Z") - Date.parse(inicioReal + "T12:00:00Z")) / 86400000);
  const porDia = dur <= 62;
  const grupos = {};
  pesos.forEach(g => {
    const key = porDia ? g.fecha : g.fecha.slice(0, 7);
    grupos[key] = (grupos[key] || 0) + rendPnl(g);
  });
  const claves = Object.keys(grupos).sort();
  const maxAbs = Math.max(1, ...claves.map(k => Math.abs(grupos[k])));
  const barras = claves.map(k => {
    const v = grupos[k];
    const alturaPct = Math.max(4, (Math.abs(v) / maxAbs) * 100);
    const label = porDia ? `${k.slice(8)}/${k.slice(5, 7)}` : `${REND_MESES[+k.slice(5) - 1]} ${k.slice(2, 4)}`;
    return `
      <div class="barcol" style="width:${porDia ? 32 : 46}px" title="${porDia ? rendDmy(k) : label}: $ ${fmtMoney(v)}">
        <div class="barwrap"><div class="bar ${v < 0 ? "neg-bar" : "pos-bar"}" style="height:${alturaPct}%"></div></div>
        <span class="barlabel">${label}</span>
      </div>
    `;
  }).join("");

  el.innerHTML = `
    ${tabsHtml}
    <div class="stats-row">
      <div class="stat-card ${totalPnl < 0 ? "warn" : ""}">
        <span class="stat-label">Ganancia realizada del período ($)</span>
        <span class="stat-value ${totalPnl < 0 ? "neg" : "pos"}">$ ${fmtMoney(totalPnl)}</span>
      </div>
      <div class="stat-card">
        <span class="stat-label">Variación %</span>
        <span class="stat-value ${variacionPct !== null && variacionPct < 0 ? "neg" : "pos"}">${variacionPct !== null ? fmtPct(variacionPct) : "-"}</span>
      </div>
      ${dolares.length ? `<div class="stat-card ${totalUsd < 0 ? "warn" : ""}">
        <span class="stat-label">Ganancia realizada del período (USD)</span>
        <span class="stat-value ${totalUsd < 0 ? "neg" : "pos"}">USD ${fmtMoney(totalUsd)}</span>
      </div>` : ""}
      <div class="stat-card">
        <span class="stat-label">Operaciones cerradas</span>
        <span class="stat-value">${enRango.length}</span>
      </div>
    </div>
    ${rendTarjetas(cli.id, enRango, desde, hasta, "m")}
    <div class="panel">
      <h3>Rendimiento del período ${porDia ? "· por día" : "· por mes"} (en pesos)</h3>
      ${claves.length ? `<div class="barchart">${barras}</div>` : `<p class="muted">No hay ganancias realizadas en pesos registradas en este período.</p>`}
    </div>
    ${rendHtmlFlujos(cli.id, enRango, desde, hasta, "m")}
    ${tabla}
    <p class="muted">La ganancia por ventas incluye solo posiciones cerradas. No incluye P&L no realizado de posiciones abiertas.</p>
  `;
}

// ---------- Cauciones (vista global) ----------

function renderCaucionesGlobal(clientes) {
  const el = document.getElementById("view-cauciones");
  const filas = [];

  clientes.forEach(c => {
    if (c.pesos.cuentaCorriente < 0) {
      const fecha = c.caucion.fechaInicioPesos || todayStr();
      const { dias, interes } = calcInteres(c.pesos.cuentaCorriente, TASA_TNA_ARS, fecha);
      filas.push(`
        <tr>
          <td>${c.id}</td><td>${c.nombre}</td><td>Pesos (24% TNA)</td>
          <td class="neg">$ ${fmtMoney(c.pesos.cuentaCorriente)}</td>
          <td><input type="date" value="${fecha}" onchange="updateClienteField('${c.id}','caucion.fechaInicioPesos', this.value); render();"></td>
          <td>${dias}</td>
          <td>$ ${fmtMoney(interes)}</td>
          <td><b>$ ${fmtMoney(Math.abs(c.pesos.cuentaCorriente) + interes)}</b></td>
        </tr>
      `);
    }
    if (c.dolares.cuentaCorrienteUSD < 0) {
      const fecha = c.caucion.fechaInicioUSD || todayStr();
      const { dias, interes } = calcInteres(c.dolares.cuentaCorrienteUSD, TASA_TNA_USD, fecha);
      filas.push(`
        <tr>
          <td>${c.id}</td><td>${c.nombre}</td><td>Dólares (2% TNA)</td>
          <td class="neg">USD ${fmtMoney(c.dolares.cuentaCorrienteUSD)}</td>
          <td><input type="date" value="${fecha}" onchange="updateClienteField('${c.id}','caucion.fechaInicioUSD', this.value); render();"></td>
          <td>${dias}</td>
          <td>USD ${fmtMoney(interes)}</td>
          <td><b>USD ${fmtMoney(Math.abs(c.dolares.cuentaCorrienteUSD) + interes)}</b></td>
        </tr>
      `);
    }
  });

  el.innerHTML = `
    <div class="panel">
      <h3>Todas las cauciones activas</h3>
      ${filas.length ? `
        <div class="table-wrap">
        <table>
          <thead><tr><th>Comitente</th><th>Nombre</th><th>Moneda</th><th>Saldo</th><th>Fecha inicio</th><th>Días</th><th>Interés devengado</th><th>Total adeudado hoy</th></tr></thead>
          <tbody>${filas.join("")}</tbody>
        </table>
        </div>
      ` : `<p class="muted">Ninguna cuenta tiene caución tomada.</p>`}
    </div>
  `;
}

// ---------- Carry Trade ----------

function renderCarryTrade(clientes) {
  const el = document.getElementById("view-carry");
  const bloques = clientes.map(cli => {
    const esLetra = pos => pos.factorUnidad !== undefined ? pos.factorUnidad === 0.01 : BONOS.includes(pos.t);
    const letras = (cli.detallePesos || [])
      .map((pos, idx) => ({ pos, idx }))
      .filter(({ pos }) => esLetra(pos));
    if (!letras.length) return "";

    const mepActual = cli.mepActualCarry !== undefined ? cli.mepActualCarry : cli.tc;

    const filas = letras.map(({ pos, idx }) => {
      const { montoPesos, valorActualPesos, usdInvertido, valorActualUSD, rendUSD, mepBreakeven } = calcCarry(pos, pos.mepEntrada, mepActual);
      return `
        <tr>
          <td>${pos.t}</td>
          <td>${pos.n}</td>
          <td>${esAdmin() ? `<input type="number" step="any" value="${pos.p}" style="width:100px"
              onchange="editarPosicion('${cli.id}','detallePesos',${idx},'p',this.value)">` : fmtMoney(pos.p)}</td>
          <td>$ ${fmtMoney(montoPesos)}</td>
          <td>${esAdmin() ? `<input type="number" step="any" placeholder="MEP entrada" value="${pos.mepEntrada || ""}"
              onchange="editarMepEntrada('${cli.id}',${idx},this.value)">` : (pos.mepEntrada ? fmtMoney(pos.mepEntrada) : "-")}</td>
          <td>${usdInvertido !== null ? "USD " + fmtMoney(usdInvertido) : "-"}</td>
          <td>$ ${fmtMoney(valorActualPesos)}</td>
          <td>${valorActualUSD !== null ? "USD " + fmtMoney(valorActualUSD) : "-"}</td>
          <td class="${rendUSD !== null && rendUSD < 0 ? "neg" : rendUSD !== null ? "pos" : ""}">${rendUSD !== null ? fmtPct(rendUSD) : "-"}</td>
          <td>${mepBreakeven !== null ? fmtMoney(mepBreakeven) : "-"}</td>
        </tr>
      `;
    }).join("");

    return `
      <div class="panel">
        <h3>${cli.id} ${cli.nombre}</h3>
        <div class="row" style="max-width:320px">
          <span>MEP actual (para valuar hoy)</span>
          ${esAdmin() ? `<input type="number" step="any" value="${mepActual || ""}" onchange="editarMepActual('${cli.id}', this.value)">` : `<b>${fmtMoney(mepActual)}</b>`}
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Ticker</th><th>Nombre</th><th>Precio actual</th><th>Monto $ invertido</th><th>MEP entrada</th><th>USD invertidos</th>
            <th>Valor actual $</th><th>Valor actual USD</th><th>Rend. USD</th><th>MEP breakeven</th></tr></thead>
            <tbody>${filas}</tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");

  el.innerHTML = `
    <p class="muted" style="margin-bottom:16px">
      Cargá el dólar MEP al que se vendió para financiar cada letra ("MEP entrada"). El "MEP breakeven" es el tipo
      de cambio al que el rendimiento en dólares sería exactamente 0% — si el MEP real sube por encima de eso,
      el carry trade da pérdida en dólares aunque gane en pesos.
    </p>
    ${bloques || `<p class="muted">Ningún comitente tiene letras/bonos en pesos cargados.</p>`}
  `;
}

function editarMepEntrada(id, idx, valor) {
  const cli = getClientes().find(c => c.id === id);
  cli.detallePesos[idx].mepEntrada = parseFloat(valor.toString().replace(",", ".")) || undefined;
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id].detallePesos = cli.detallePesos;
  saveOverrides(overrides);
  render();
}

function editarMepActual(id, valor) {
  const overrides = loadOverrides();
  if (!overrides[id]) overrides[id] = {};
  overrides[id].mepActualCarry = parseFloat(valor.toString().replace(",", ".")) || undefined;
  saveOverrides(overrides);
  render();
}

// ---------- Comitentes (vista general) ----------

function renderVistaGeneral(clientes) {
  const el = document.getElementById("view-comitentes");
  const conProductor = clientes.some(c => c.productor);
  const grupos = {};
  clientes.forEach(c => {
    const k = c.productor || "—";
    const g = grupos[k] || (grupos[k] = { nombre: k, n: 0, cartera: 0, caucion: 0, conActivity: 0 });
    g.n++; g.cartera += c.totalPortfolio || 0;
    if (c.pesos.cuentaCorriente < 0 || c.dolares.cuentaCorrienteUSD < 0) g.caucion++;
    if (c.gananciasInfo) g.conActivity++;
  });
  const resumen = Object.values(grupos).sort((a, b) => b.cartera - a.cartera).map(g => `
    <tr><td>${g.nombre}</td><td>${g.n}</td><td>$ ${fmtMoney(g.cartera, 0)}</td><td>${g.caucion}</td><td>${g.conActivity} de ${g.n}</td></tr>`).join("");
  const filas = clientes.map(c => {
    const enCaucionPesos = c.pesos.cuentaCorriente < 0;
    const enCaucionUSD = c.dolares.cuentaCorrienteUSD < 0;
    let estado = "Sin caución";
    if (enCaucionPesos && enCaucionUSD) estado = "Caución $ y USD";
    else if (enCaucionPesos) estado = "Caución en pesos";
    else if (enCaucionUSD) estado = "Caución en USD";
    const act = c.gananciasInfo ? "Cargado " + new Date(c.gananciasInfo.cargado).toLocaleDateString("es-AR") : (c.ganancias && c.ganancias.length ? "Manual" : "Falta");
    return `
      <tr class="${(enCaucionPesos || enCaucionUSD) ? "fila-caucion" : ""}">
        <td>${c.id}</td><td>${c.nombre}</td>${conProductor ? `<td>${c.productor}</td>` : ""}
        <td>$ ${fmtMoney(c.totalPortfolio)}</td>
        <td class="${enCaucionPesos ? "neg" : ""}">$ ${fmtMoney(c.pesos.cuentaCorriente)}</td>
        <td class="${enCaucionUSD ? "neg" : ""}">USD ${fmtMoney(c.dolares.cuentaCorrienteUSD)}</td>
        <td>${estado}</td><td class="${act === "Falta" ? "muted" : ""}">${act}</td>
      </tr>
    `;
  }).join("");
  el.innerHTML = `
    ${conProductor ? `<div class="panel"><h3>Productores</h3>
      <p class="muted" style="font-size:12px">Cada comitente pertenece al productor (Manager) que tiene asignado en Gallo. "Activity" cuenta cuántos ya tienen cargado su historial de operaciones.</p>
      <div class="table-wrap"><table><thead><tr><th>Productor</th><th>Comitentes</th><th>Cartera total</th><th>Con caución</th><th>Activity cargado</th></tr></thead><tbody>${resumen}</tbody></table></div></div>` : ""}
    <div class="panel">
      <div class="table-wrap">
      <table>
        <thead><tr><th>Comitente</th><th>Nombre</th>${conProductor ? "<th>Productor</th>" : ""}<th>Total portafolio</th><th>Cta cte $</th><th>Cta cte USD</th><th>Estado</th><th>Activity</th></tr></thead>
        <tbody>${filas}</tbody>
      </table>
      </div>
    </div>
  `;
}

function todayStr() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

// ---------- Mercado: barra de precios + vista Mercado ----------
// Dólares: API pública dolarapi.com (compra/venta, sin variación diaria). Especies: último
// precio que informa Gallo para las carteras visibles. No se inventa ni variación ni índices.

const MERCADO = { dolares: [], ts: null };
const NOMBRES_DOLAR = { oficial: "Dólar Oficial", blue: "Dólar Blue", bolsa: "Dólar MEP", contadoconliqui: "Dólar CCL", mayorista: "Mayorista", cripto: "Cripto" };

function titulo(s) {
  return String(s || "").toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
}

async function cargarDolares() {
  try {
    const r = await fetch("https://dolarapi.com/v1/dolares");
    MERCADO.dolares = await r.json();
    MERCADO.ts = new Date();
  } catch (e) { /* sin internet: el ticker muestra solo las especies */ }
  renderTicker();
  if (vistaActual === "mercado" && typeof MK !== "undefined" && !MK.data) render();
  if (typeof clienteVista !== "undefined" && clienteVista.id) renderCliente();
}

function bymaAbierto() {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Argentina/Buenos_Aires", weekday: "short", hour: "numeric", minute: "numeric", hour12: false }).formatToParts(new Date());
  const get = t => p.find(x => x.type === t).value;
  const dia = get("weekday"), min = (parseInt(get("hour")) % 24) * 60 + parseInt(get("minute"));
  return !["Sat", "Sun"].includes(dia) && min >= 11 * 60 && min < 17 * 60;
}

function especiesVisibles() {
  const mapa = {};
  getClientes().forEach(c => {
    [["ARS", c.detallePesos], ["USD", c.detalleDolares]].forEach(([moneda, lista]) => (lista || []).forEach(p => {
      const { importe } = calcPosicion(p);
      const fx = moneda === "USD" ? (p.tcPos || c.tc || 0) : 1;
      const e = mapa[p.t] || (mapa[p.t] = { t: p.t, n: p.n, p: p.p, moneda, holders: 0, valorARS: 0 });
      e.holders++; e.valorARS += importe * fx; e.p = p.p;
    }));
  });
  return Object.values(mapa).sort((a, b) => b.valorARS - a.valorARS);
}

function renderTicker() {
  const items = [];
  MERCADO.dolares.filter(d => NOMBRES_DOLAR[d.casa]).forEach(d => items.push([NOMBRES_DOLAR[d.casa].toUpperCase(), "$ " + fmtMoney(d.venta)]));
  especiesVisibles().slice(0, 10).forEach(e => items.push([e.t, (e.moneda === "USD" ? "USD " : "$ ") + fmtMoney(e.p)]));
  const html = items.map(([n, v]) => `<span class="tk"><span class="n">${n}</span><span class="v">${v}</span></span>`).join("");
  document.getElementById("tickerMove").innerHTML = html + html;
  const ab = bymaAbierto();
  document.getElementById("mktBadges").innerHTML = `<span class="mkt ${ab ? "open" : ""}">BYMA · ${ab ? "Mercado abierto" : "Mercado cerrado"}</span>`;
}

function renderMercado() {
  const el = document.getElementById("view-mercado");
  const dolares = MERCADO.dolares.map(d => `
    <tr><td>${NOMBRES_DOLAR[d.casa] || d.nombre}</td><td>$ ${fmtMoney(d.compra)}</td><td>$ ${fmtMoney(d.venta)}</td>
    <td class="muted">${new Date(d.fechaActualizacion).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" })}</td></tr>`).join("");
  const esp = especiesVisibles().slice(0, 40).map(e => `
    <tr><td>${e.t}<br><span class="muted" style="font-size:11px">${e.n}</span></td>
    <td>${e.moneda === "USD" ? "USD" : "$"} ${fmtMoney(e.p)}</td><td>${e.holders}</td><td>$ ${fmtMoney(e.valorARS, 0)}</td></tr>`).join("");
  el.innerHTML = `
    <h1 class="hero-title">Mercado. <span class="soft">Los precios que mueven <em>tu cartera.</em></span></h1>
    <div class="two-col">
      <div class="panel">
        <h3>Dólar</h3>
        ${dolares ? `<div class="table-wrap"><table><thead><tr><th>Cotización</th><th>Compra</th><th>Venta</th><th>Actualizado</th></tr></thead><tbody>${dolares}</tbody></table></div>`
                  : `<p class="muted">No se pudo traer la cotización (sin conexión a dolarapi.com).</p>`}
        <p class="muted" style="font-size:11px;margin-top:10px">Fuente: dolarapi.com.</p>
      </div>
      <div class="panel">
        <h3>Especies en cartera</h3>
        <div class="table-wrap"><table><thead><tr><th>Especie</th><th>Último precio</th><th>Comitentes</th><th>Valor en cartera</th></tr></thead><tbody>${esp}</tbody></table></div>
        <p class="muted" style="font-size:11px;margin-top:10px">Precio según la última tenencia informada por Gallo; no es cotización en tiempo real.</p>
      </div>
    </div>`;
}

function exportarEstado() {
  const clientes = getClientes();
  const blob = new Blob([JSON.stringify(clientes, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `posiciones_${todayStr()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- Actualización en vivo de una cuenta ----------
// Al abrir una cuenta se le pide a Gallo su posición e historial en el momento. El servidor ya los baja solo
// cada tanto, pero así la cuenta que se está mirando queda al día.
const VIVO = { ult: {}, texto: "" };
function pintarVivo() { document.querySelectorAll(".vivo-estado").forEach(el => { el.textContent = VIVO.texto; }); }
async function actualizarCuentaEnVivo(id, forzar) {
  if (!sesion || !sesion.token || !id || !LIVE_CLIENTES) return;
  const t = VIVO.ult[id];
  if (!forzar && t && Date.now() - t < 60000) return;
  VIVO.ult[id] = Date.now();
  VIVO.texto = "Actualizando…"; pintarVivo();
  try {
    const r = await fetch("/api/cuenta/" + encodeURIComponent(id) + "/actualizar", { method: "POST", headers: { Authorization: "Bearer " + sesion.token } });
    const j = await r.json();
    if (j.ok && j.comitente) {
      const i = LIVE_CLIENTES.findIndex(c => c.id === id);
      if (i >= 0) LIVE_CLIENTES[i] = j.comitente; else LIVE_CLIENTES.push(j.comitente);
      VIVO.texto = "Actualizado " + new Date().toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
      if (clienteVista.id === id) { ACT = null; ACT_ESTADO = "pendiente"; cargarActividadCliente(); }
    } else { VIVO.texto = "No se pudo actualizar"; VIVO.ult[id] = 0; }
  } catch (e) { VIVO.texto = "No se pudo actualizar"; VIVO.ult[id] = 0; }
  pintarVivo();
  if (clienteVista.id) renderCliente(); else render();
}

// Pulso: mientras se mira una cuenta se le pregunta a Gallo cada 20 s si cambió algo. Si el cliente compró, vendió
// o movió fondos, se avisa y se actualizan posición, actividad y resultados sin tener que tocar nada.
function cuentaEnPantalla() {
  if (!sesion || !sesion.token || !LIVE_CLIENTES || document.hidden) return null;
  if (clienteVista.id) return clienteVista.id;
  if (esAdmin() && VISTAS_CON_SELECTOR.includes(vistaActual) && clienteActualId) return clienteActualId;
  return null;
}
function avisoCuenta(texto) {
  let el = document.getElementById("avisoCuenta");
  if (!el) { el = document.createElement("div"); el.id = "avisoCuenta"; document.body.appendChild(el); }
  el.textContent = texto; el.classList.add("on");
  clearTimeout(avisoCuenta.t); avisoCuenta.t = setTimeout(() => el.classList.remove("on"), 9000);
}
let pulsoEnVuelo = false;
async function pulsoCuenta() {
  const id = cuentaEnPantalla();
  if (!id || pulsoEnVuelo || !VIVO.ult[id]) return; // la primera foto la saca la actualización al abrir la cuenta
  pulsoEnVuelo = true;
  try {
    const r = await fetch("/api/cuenta/" + encodeURIComponent(id) + "/pulso", { method: "POST", headers: { Authorization: "Bearer " + sesion.token } });
    const j = await r.json();
    if (!j.ok || !j.comitente || cuentaEnPantalla() !== id) return;
    const i = LIVE_CLIENTES.findIndex(c => c.id === id), antes = i >= 0 ? LIVE_CLIENTES[i] : null;
    if (i >= 0) LIVE_CLIENTES[i] = j.comitente; else LIVE_CLIENTES.push(j.comitente);
    VIVO.texto = "En vivo · " + new Date().toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    pintarVivo();
    const mueveTotal = antes && Math.abs((j.comitente.totalPortfolio || 0) - (antes.totalPortfolio || 0)) > Math.max(1, Math.abs(antes.totalPortfolio || 0) * 0.00005);
    if (j.cambio) {
      Object.keys(RENDF).filter(k => k.startsWith(id + "|")).forEach(k => delete RENDF[k]); // cobros y cauciones se vuelven a pedir
      // Hubo un movimiento: el resultado del período (y el de hoy) cambia más allá del precio; se recalcula.
      if (PL_HOY.id === id) PL_HOY.datos = null;
      if (PL.id === id) plCargar();
      VIVO.ult[id] = Date.now();
      const det = (j.cambios || []).slice(0, 4).map(c => `${c.t} ${c.delta > 0 ? "+" : "−"}${fmtMoney(Math.abs(c.delta), 0)}`).join(", ");
      avisoCuenta(`Movimiento en la cuenta ${id}${det ? ": " + det : ": cambió un saldo"}. Se actualizó la posición${j.historialOk ? " y el historial" : ""}.`);
      if (clienteVista.id === id) { ACT = null; ACT_ESTADO = "pendiente"; cargarActividadCliente(); }
    }
    // Sin cambios de cantidades solo se repinta si los precios movieron el total, y nunca con un campo en edición.
    const editando = document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
    if ((j.cambio || mueveTotal) && !editando) { if (clienteVista.id) renderCliente(); else render(); }
  } catch (e) { /* sin red: se reintenta en el próximo pulso */ }
  finally { pulsoEnVuelo = false; }
}
setInterval(pulsoCuenta, 20000);

// ---------- Precios al día en todas las pantallas ----------
// La cuenta que se mira se actualiza sola cada 20 s (pulso). Las demás las mantiene al día el servidor (cada cuenta se vuelve a pedir a
// Gallo cada ~40 minutos), pero la página las traía una sola vez al entrar y los precios de Inicio, Posiciones y las tablas quedaban
// fijos hasta recargar. Cada 20 segundos se vuelven a traer todas y se repinta la pantalla si alguna cambió.
const VISTAS_DE_DATOS = ["alyc", "inicio", "general", "dashboardCliente", "posiciones", "rendimiento", "cauciones", "carry", "comitentes", "calendario"];
const firmaGeneral = lista => (lista || []).map(c => c.id + ":" + (c.actualizado || 0) + ":" + Math.round(c.totalPortfolio || 0)).join("|");
let refrescoGeneralEnVuelo = false;
function pintarFrescura() {
  const el = document.getElementById("userBadge");
  if (!el || !LIVE_CLIENTES || !sesion) return;
  const ts = LIVE_CLIENTES.map(c => c.preciosAl || (typeof c.actualizado === "number" ? c.actualizado : Date.parse(c.actualizado))).filter(t => t > 0).sort((a, b) => a - b);
  const hora = t => new Date(t).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  if (el.dataset.base === undefined) el.dataset.base = el.textContent;
  el.textContent = el.dataset.base + (ts.length ? ` · precios al ${ts.length > 1 && hora(ts[0]) !== hora(ts[ts.length - 1]) ? hora(ts[0]) + " a " + hora(ts[ts.length - 1]) : hora(ts[ts.length - 1])}` : "");
  el.title = "Hora del último precio de mercado aplicado a las posiciones. Se renueva solo cada 20 segundos.";
}
async function refrescarPrecios() {
  if (!sesion || !sesion.token || !LIVE_CLIENTES || document.hidden || refrescoGeneralEnVuelo) return;
  refrescoGeneralEnVuelo = true;
  try {
    const antes = firmaGeneral(LIVE_CLIENTES);
    await cargarComitentesLive(sesion.token);
    pintarFrescura();
    if (firmaGeneral(LIVE_CLIENTES) === antes) return;
    const editando = document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (editando) return; // los datos ya quedaron; se ven en el próximo repintado
    const y = window.scrollY;
    if (clienteVista.id) renderCliente(); else if (VISTAS_DE_DATOS.includes(vistaActual)) render();
    window.scrollTo(0, y);
  } catch (e) { /* sin red: se reintenta en la próxima pasada */ }
  finally { refrescoGeneralEnVuelo = false; }
}
setInterval(refrescarPrecios, 20000);

// ---------- Login ----------
// Dos modos, elegidos automáticamente según si el backend (servidor.js) está corriendo:
//  - LIVE: hay backend local conectado a Gallo/EGWS. El email se valida en vivo contra
//    Clientes/Managers de Gallo, y las posiciones vienen reales (ver LIVE_CLIENTES).
//  - DEMO: no hay backend (ej. GitHub Pages). Se usan los emails/contraseña estáticos de
//    data.js, igual que antes.

let sesion = null; // { email, rol: 'admin'|'productor'|'cliente', comitenteId?, managerId? }
let LIVE_CLIENTES = null; // null = modo demo (data.js); array = modo live (Gallo)

function esAdmin() {
  // "admin"/"productor" ven la app completa (selector, edición) sobre su propio universo de
  // comitentes — el backend ya restringe qué comitentes le llegan a cada uno.
  return sesion && (sesion.rol === "admin" || sesion.rol === "productor" || sesion.rol === "alyc");
}

function resolverSesionDemo(email, pass) {
  if (pass !== PASSWORD_DEMO) return null;
  const mail = (email || "").trim().toLowerCase();
  if (mail === ADMIN_EMAIL.toLowerCase()) {
    return { email: mail, rol: "admin", comitenteId: null };
  }
  if (mail === "general") return { email: mail, rol: "alyc", comitenteId: null };
  // Por ahora solo entran managers y la ALyC; el acceso de comitentes se habilita más adelante.
  return null;
}

// Trae las posiciones en vivo del backend y las completa con las ganancias realizadas ya
// reconstruidas a mano en data.js (Gallo no tiene ese historial) para los comitentes que las
// tengan cargadas — así no se pierde ese trabajo al pasar a datos en vivo.
async function cargarComitentesLive(token) {
  const r = await fetch("/api/comitentes", { headers: { Authorization: "Bearer " + token } });
  const data = await r.json();
  if (!data.ok) throw new Error(data.error || "Error trayendo comitentes");
  LIVE_CLIENTES = data.comitentes.map(c => {
    const estatico = CLIENTES.find(e => e.id === c.id);
    if (estatico && estatico.ganancias && estatico.ganancias.length && !c.ganancias.length) {
      c.ganancias = estatico.ganancias;
    }
    return c;
  });
}

async function checkLogin() {
  const guardada = sessionStorage.getItem("sesion");
  if (!guardada) return;
  sesion = JSON.parse(guardada);
  if (sesion.token) {
    try { await cargarComitentesLive(sesion.token); }
    catch (e) { document.getElementById("loginError").textContent = "Se perdió la conexión con Gallo — volvé a entrar."; sessionStorage.removeItem("sesion"); return; }
  }
  if (sesion.rolReal === "alyc" && !sesion.perfilElegido) { mostrarSelectorPerfil(); return; }
  document.getElementById("login").style.display = "none";
  document.getElementById("app").style.display = "flex";
  init();
}

async function doLogin() {
  const email = document.getElementById("emailInput").value;
  const pass = document.getElementById("passInput").value;
  const err = document.getElementById("loginError");
  err.textContent = "";

  let backendDisponible = true;
  let resultado = null;
  try {
    const r = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: pass }),
    });
    const data = await r.json();
    if (data.ok) {
      resultado = { email: email.trim().toLowerCase(), rol: data.rol, comitenteId: data.comitenteId || null, comitenteIds: data.comitenteIds || null, managerId: data.managerId || null, token: data.token };
    } else if (r.status !== 503) {
      // 503 = "Gallo no configurado en este server" → cae al modo demo. Cualquier otro
      // rechazo (contraseña/email inválidos) es una respuesta real, no un problema de conexión.
      err.textContent = data.error || "Email o contraseña incorrectos";
      return;
    } else {
      backendDisponible = false;
    }
  } catch (e) {
    backendDisponible = false; // sin backend corriendo (ej. GitHub Pages) → modo demo
  }

  if (resultado) {
    try { await cargarComitentesLive(resultado.token); }
    catch (e) { err.textContent = "No se pudo traer la posición desde Gallo: " + e.message; return; }
  } else if (!backendDisponible) {
    resultado = resolverSesionDemo(email, pass);
    if (!resultado) { err.textContent = "Email o contraseña incorrectos"; return; }
  }

  sesion = resultado;
  // El usuario de la ALyC ("general") elige con qué perfil entra: manager, cliente o el panel general.
  if (sesion.rol === "alyc") { sesion.rolReal = "alyc"; sesion.perfilElegido = false; }
  sessionStorage.setItem("sesion", JSON.stringify(sesion));
  if (sesion.rolReal === "alyc") { mostrarSelectorPerfil(); return; }
  document.getElementById("login").style.display = "none";
  document.getElementById("app").style.display = "flex";
  init();
}

function logout() {
  sessionStorage.removeItem("sesion");
  location.href = "index.html";
}

function init() {
  document.querySelectorAll(".navbtn[data-view]").forEach(b => {
    if (b.dataset.adminOnly === "1" && !esAdmin()) return;
    b.addEventListener("click", () => irAVista(b.dataset.view));
  });
  if (sesion.rol === "alyc") document.querySelectorAll("[data-no-alyc]").forEach(b => b.style.display = "none");
  if (sesion.rol !== "alyc") document.querySelectorAll("[data-alyc-only]").forEach(b => b.style.display = "none");
  if (!esAdmin()) document.querySelectorAll("[data-admin-only]").forEach(b => b.style.display = "none");
  cargarDolares();
  setInterval(cargarDolares, 120000);

  // El comitente ve solo la vista simple (Inicio / Portafolio / Calendario), nunca el panel de productor.
  if (!esAdmin()) {
    document.getElementById("btnLogout").addEventListener("click", logout);
    abrirVistaCliente(sesion.comitenteId, false);
    return;
  }
  document.getElementById("btnVerCliente").addEventListener("click", () => {
    const id = document.getElementById("comitenteSelect").value;
    if (id) abrirVistaCliente(id, true);
  });

  if (esAdmin()) {
    document.getElementById("selectorWrap").style.removeProperty("display");
    const sel = document.getElementById("comitenteSelect");
    sel.addEventListener("change", render);
    iniciarBuscadorCliente();
  } else {
    document.getElementById("selectorWrap").style.display = "none";
    const cli = getClientes().find(c => c.id === sesion.comitenteId);
    clienteActualId = sesion.comitenteId;
    const fijo = document.getElementById("clienteFijo");
    fijo.textContent = `${cli.id} ${cli.nombre}`;
    fijo.style.display = "inline";
  }

  const badge = document.getElementById("userBadge");
  badge.dataset.base = (LIVE_CLIENTES ? "🟢 En vivo (Gallo) — " : "⚪ Modo demo — ") + sesion.email + (sesion.perfilNombre ? " · mirando como " + sesion.perfilNombre : "");
  badge.textContent = badge.dataset.base;
  pintarFrescura();
  if (sesion.rolReal === "alyc") {
    const bp = document.getElementById("btnCambiarPerfil");
    bp.style.display = "block";
    bp.addEventListener("click", cambiarPerfil);
  }
  if (esAdmin()) {
    document.getElementById("btnExportar").addEventListener("click", exportarEstado);
  } else {
    document.getElementById("btnExportar").style.display = "none";
  }
  document.getElementById("btnLogout").addEventListener("click", logout);
  document.getElementById("fecha").textContent = new Date().toLocaleDateString("es-AR", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  irAVista(sesion.rol === "alyc" ? "alyc" : esAdmin() ? "inicio" : "dashboardCliente");
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("btnLogin").addEventListener("click", doLogin);
  document.getElementById("passInput").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });
  document.getElementById("emailInput").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });
  checkLogin();
});
