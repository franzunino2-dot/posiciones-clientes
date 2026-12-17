// Panel de la ALyC (usuario "general"): visión de toda la cartera de Equanima — productores,
// comitentes y AUM — con el mismo selector de moneda que la vista del comitente.

let monedaAlyc = "ARS";
try { monedaAlyc = sessionStorage.getItem("monedaAlyc") || "ARS"; } catch (e) { /* sin storage */ }

// Mail de cada productor en Gallo (con ese mail entra). Se pide una vez al abrir el panel.
let PRODUCTORES_GALLO = null;
async function cargarProductoresAlyc() {
  if (PRODUCTORES_GALLO || !sesion || !sesion.token) return;
  try {
    const r = await fetch("/api/productores", { headers: { Authorization: "Bearer " + sesion.token } });
    const j = await r.json();
    if (j.ok) { PRODUCTORES_GALLO = {}; j.productores.forEach(p => { PRODUCTORES_GALLO[p.codigo] = p; }); render(); }
  } catch (e) { /* sin dato de acceso */ }
}

function setMonedaAlyc(m) {
  monedaAlyc = m;
  try { sessionStorage.setItem("monedaAlyc", m); } catch (e) { /* sin storage */ }
  render();
}

// Valor de un comitente en la moneda elegida: cada cuenta se pasa con su propio tipo de cambio
// de Gallo (MEP); el CCL lo ajusta por la brecha CCL/MEP del día.
function valorAlyc(c, ars) {
  if (monedaAlyc === "ARS" || !c.tc) return ars;
  if (monedaAlyc === "MEP") return ars / c.tc;
  const bolsa = MERCADO.dolares.find(d => d.casa === "bolsa");
  const ccl = MERCADO.dolares.find(d => d.casa === "contadoconliqui");
  const brecha = bolsa && ccl && bolsa.venta ? ccl.venta / bolsa.venta : 1;
  return ars / (c.tc * brecha);
}

function fmtAlyc(v) {
  return (monedaAlyc === "ARS" ? "$ " : "USD ") + fmtMoney(v, monedaAlyc === "ARS" ? 0 : 0);
}

// Filtros de la lista de comitentes del panel: texto (cliente, número, productor o TICKER: muestra quién lo tiene y cuánto), solo con
// financiación (cuenta corriente en negativo) y un productor puntual. Los tres se combinan.
const ALYC = { q: "", fin: false, prod: "", clientes: [], productores: [], cash: { mon: "ARS", prod: "", todos: false } };
const alycFinanciada = c => (c.pesos.cuentaCorriente || 0) < 0 || (c.dolares.cuentaCorrienteUSD || 0) < 0;
const alycNumero = (n, d = 0) => fmtMoney(n, d);
const alycSimb = mon => (mon === "USD" ? "USD " : "$ ");
// Costo promedio de compra de una tenencia, con el precio de hoy y lo que lleva ganado o perdido. Con * cuando el costo lo informa Gallo
// porque el historial de la cuenta no tiene compras que coincidan (el resto es el promedio ponderado de las compras).
function alycCostoTxt(x) {
  if (!(x.co > 0)) return '<span class="muted">costo prom. —</span>';
  const v = x.pr > 0 ? (x.pr / x.co - 1) * 100 : null;
  return `<span class="muted" title="${x.propio ? "Promedio ponderado de las compras de la cuenta" : "Costo informado por Gallo: el historial de la cuenta no tiene compras que coincidan"}">costo prom. <b style="color:var(--text)">${alycSimb(x.mon)}${alycNumero(x.co, x.co < 100 ? 2 : 0)}${x.propio ? "" : "*"}</b>${x.pr > 0 ? ` · hoy ${alycSimb(x.mon)}${alycNumero(x.pr, x.pr < 100 ? 2 : 0)}` : ""}${v === null ? "" : ` <span class="${v < 0 ? "neg" : "pos"}">(${v > 0 ? "+" : ""}${fmtPct(v)})</span>`}</span>`;
}
// Costo promedio ponderado de todos los que tienen el papel, por moneda: sum(cantidad x costo) / sum(cantidad con costo).
function alycCostoPonderado(con) {
  const g = {};
  con.forEach(r => r.ten.forEach(x => { const k = g[x.mon] || (g[x.mon] = { q: 0, qc: 0, qco: 0, n: 0, nc: 0, pr: 0 }); k.q += x.c; k.n++; if (x.pr > 0) k.pr = x.pr; if (x.co > 0) { k.qc += x.c; k.qco += x.c * x.co; k.nc++; } }));
  return Object.entries(g).filter(([, k]) => k.qc > 0).map(([mon, k]) => {
    const co = k.qco / k.qc, v = k.pr > 0 ? (k.pr / co - 1) * 100 : null;
    return `costo promedio ponderado <b>${alycSimb(mon)}${alycNumero(co, co < 100 ? 2 : 0)}</b>${k.pr > 0 ? ` · hoy ${alycSimb(mon)}${alycNumero(k.pr, k.pr < 100 ? 2 : 0)}` : ""}${v === null ? "" : ` (<span class="${v < 0 ? "neg" : "pos"}">${v > 0 ? "+" : ""}${fmtPct(v)}</span>)`}${k.nc < k.n ? ` <span class="muted">· ${k.nc} de ${k.n} con costo</span>` : ""}`;
  });
}

// Tenencias de un cliente que coinciden con el ticker buscado: [{ t, c, ars }]. El ticker coincide exacto, sin la letra de moneda (YM34D, YM34C
// y YM34O son el mismo papel) o por el comienzo.
function alycTenenciasDe(c, T, exacto) {
  const base = s => s.replace(/[DCO]$/, "");
  const lista = [];
  [["ARS", c.detallePesos], ["USD", c.detalleDolares]].forEach(([mon, arr]) => (arr || []).forEach(p => {
    const t = String(p.t || "").toUpperCase();
    if (t !== T && base(t) !== base(T) && (exacto || !t.startsWith(T))) return;
    lista.push({ t: tickerMoneda(p, mon), c: p.c, ars: p.c * (p.factorUnidad !== undefined ? p.factorUnidad : 1) * p.p * (mon === "USD" ? (p.tcPos || c.tc || 0) : 1), co: p.co || 0, pr: p.p || 0, mon, propio: !!p.costoDeCompras });
  }));
  return lista;
}

function alycFiltrados() {
  const q = bNorm(ALYC.q).trim(), tokens = q.split(/\s+/).filter(Boolean);
  const T = q.toUpperCase().replace(/\s+/g, "");
  const porTicker = T.length >= 2 && !/^\d+$/.test(T);
  // Si lo escrito es exactamente un ticker que alguien tiene (MU, GGAL...), se muestran solo quienes lo tienen: sin esto "MU" traería también
  // a todos los clientes con "mu" en el nombre. Si no es un ticker exacto, se busca por nombre y por comienzo de ticker.
  const modoTicker = porTicker && tokens.length === 1 && ALYC.clientes.some(c => alycTenenciasDe(c, T, true).length);
  const res = [];
  ALYC.clientes.forEach(c => {
    if (ALYC.fin && !alycFinanciada(c)) return;
    if (ALYC.prod && String(c.managerId || "") !== ALYC.prod) return;
    let ten = [];
    if (tokens.length) {
      const base = bNorm(c.id + " " + c.nombre + " " + (c.productor || "") + " " + (c.email || ""));
      const porNombre = !modoTicker && tokens.every(t => base.includes(t));
      if (porTicker) ten = alycTenenciasDe(c, T, modoTicker);
      if (!porNombre && !ten.length) return;
    }
    res.push({ c, ten });
  });
  const valorTen = r => r.ten.reduce((s, x) => s + x.ars, 0);
  const saldo = c => (c.pesos.cuentaCorriente || 0) + (c.dolares.cuentaCorrienteARS || 0);
  res.sort((a, b) => (valorTen(b) - valorTen(a)) || (ALYC.fin ? saldo(a.c) - saldo(b.c) : (b.c.totalPortfolio || 0) - (a.c.totalPortfolio || 0)));
  return res;
}

function alycFilasHtml() {
  const res = alycFiltrados();
  const hayTicker = res.some(r => r.ten.length);
  const filas = res.map(({ c, ten }) => {
    const fin = alycFinanciada(c);
    const sARS = c.pesos.cuentaCorriente || 0, sUSD = c.dolares.cuentaCorrienteUSD || 0;
    const saldo = (sARS < 0 ? "$ " + alycNumero(sARS) : "") + (sUSD < 0 ? (sARS < 0 ? " · " : "") + "USD " + alycNumero(sUSD) : "");
    return `<tr>
      <td>${esc(c.id)} · ${esc(titulo(c.nombre))}</td><td class="muted">${esc(c.productor || "")}</td>
      <td class="${fin ? "neg" : "muted"}">${fin ? saldo : "—"}</td>
      <td>${fmtAlyc(valorAlyc(c, c.totalPortfolio || 0))}</td>
      ${hayTicker ? `<td>${ten.length ? ten.map(x => `<b>${esc(x.t)}</b> ${alycNumero(x.c)}<br>${alycCostoTxt(x)}`).join("<br>") : '<span class="muted">—</span>'}</td>` : ""}
      <td><button onclick="verComitenteAlyc('${esc(c.id)}')">Cartera</button> <button onclick="abrirVistaCliente('${esc(c.id)}', true)">Ver como cliente</button></td>
    </tr>`;
  }).join("");
  return { res, hayTicker, filas };
}

function alycPintarLista() {
  const cuerpo = document.getElementById("alycLista");
  if (!cuerpo) return;
  const { res, hayTicker, filas } = alycFilasHtml();
  const chips = [];
  if (ALYC.fin) chips.push(`solo con financiación <button class="ml-x" title="Quitar" onclick="alycFiltrarFin()">×</button>`);
  if (ALYC.prod) { const c = ALYC.clientes.find(x => String(x.managerId || "") === ALYC.prod); chips.push(`productor: ${esc(c ? c.productor : ALYC.prod)} <button class="ml-x" title="Quitar" onclick="alycFiltrarProd('')">×</button>`); }
  let resumenTicker = "";
  if (hayTicker) {
    const con = res.filter(r => r.ten.length), ars = con.reduce((s, r) => s + r.ten.reduce((a, x) => a + x.ars, 0), 0);
    resumenTicker = `<p style="margin:0 0 10px;font-size:13px"><b>${con.length}</b> ${con.length === 1 ? "comitente tiene" : "comitentes tienen"} <b>${esc(ALYC.q.trim().toUpperCase())}</b> · valor total $ ${alycNumero(ars)}${alycCostoPonderado(con).map(t => ` · ${t}`).join("")}</p>`;
  }
  cuerpo.innerHTML = `
    ${chips.length ? `<p class="muted" style="margin:0 0 8px;font-size:12px">${chips.join(" · ")}</p>` : ""}
    ${resumenTicker}
    <p class="muted" style="margin:0 0 8px;font-size:12px">${res.length} de ${ALYC.clientes.length} comitentes</p>
    <div class="table-wrap"><table id="tablaAlycCom"><thead><tr><th>Comitente</th><th>Productor</th><th>Financiación</th><th>Valor portafolio</th>${hayTicker ? "<th>Tenencia y costo promedio</th>" : ""}<th></th></tr></thead><tbody>${filas || '<tr><td colspan="6" class="muted">Ningún comitente coincide.</td></tr>'}</tbody></table></div>`;
  document.querySelectorAll("#alycProd tr[data-prod]").forEach(tr => tr.classList.toggle("sel", tr.dataset.prod === ALYC.prod && !!ALYC.prod));
  const card = document.getElementById("alycCardFin");
  if (card) card.classList.toggle("sel", ALYC.fin);
}

function filtrarAlyc(txt) { ALYC.q = txt; alycPintarLista(); }
function alycFiltrarFin() { ALYC.fin = !ALYC.fin; alycPintarLista(); const p = document.getElementById("alycComPanel"); if (p && ALYC.fin) p.scrollIntoView({ behavior: "smooth", block: "start" }); }
function alycFiltrarProd(cod) { ALYC.prod = ALYC.prod === cod ? "" : cod; alycPintarLista(); const p = document.getElementById("alycComPanel"); if (p && ALYC.prod) p.scrollIntoView({ behavior: "smooth", block: "start" }); }

function verComitenteAlyc(id) {
  document.getElementById("comitenteSelect").value = id;
  irAVista("dashboardCliente");
}

function accesoProductor(cod) {
  if (!PRODUCTORES_GALLO) return '<span class="muted">…</span>';
  const g = PRODUCTORES_GALLO[cod];
  const mails = g ? [...new Set([g.email, ...g.extra].filter(Boolean))] : [];
  return mails.length ? mails.map(esc).join("<br>") : '<span class="neg">Sin mail en Gallo</span>';
}

// Estado de la bajada automática del historial de Gallo (movimientos y ganancias de cada cuenta).
async function cargarHistorialEstado() {
  const el = document.getElementById("histEstado");
  if (!el || !sesion || !sesion.token) return;
  try {
    const r = await fetch("/api/historial/estado", { headers: { Authorization: "Bearer " + sesion.token } });
    const j = await r.json();
    if (!j.ok) return;
    const hora = j.terminada ? new Date(j.terminada).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" }) : null;
    el.textContent = j.corriendo
      ? "Historial de Gallo: bajando cuentas… " + j.hechas + " de " + j.total + " (" + j.cuentas + " guardadas)"
      : "Historial de Gallo: " + j.cuentas + " cuentas guardadas" + (hora ? " · última bajada " + hora : "") + (j.errores ? " · " + j.errores + " con error" : "");
    if (j.corriendo) setTimeout(cargarHistorialEstado, 15000);
  } catch (e) { /* sin estado */ }
}

// ---------- Quién tiene cash ----------
// Cash = saldo de la cuenta corriente a favor, en cada una de las tres monedas de la cuenta: pesos, dólar MEP y dólar cable.
const ALYC_CASH_MON = [["ARS", "Pesos", "$ "], ["MEP", "USD MEP", "USD "], ["CABLE", "USD cable", "USD "]];

// { nativo, ars } del cash de la cuenta en esa moneda: "nativo" en la moneda original y "ars" su equivalente en pesos.
function alycCashDe(c, mon) {
  const d = c.dolares || {};
  if (mon === "ARS") { const v = (c.pesos && c.pesos.cuentaCorriente) || 0; return { nativo: v, ars: v }; }
  if (mon === "MEP") { const m = d.mep; const v = m ? (m.efectivoUSD || 0) : (d.cuentaCorrienteUSD || 0); return { nativo: v, ars: m ? (m.efectivoARS || v * (m.tc || c.tc || 0)) : (d.cuentaCorrienteARS || v * (c.tc || 0)) }; }
  const k = d.cable; const v = k ? (k.efectivoUSD || 0) : 0;
  return { nativo: v, ars: k ? (k.efectivoARS || v * (k.tc || c.tc || 0)) : 0 };
}

function alycCashSet(k, v) { ALYC.cash[k] = v; if (k !== "todos") ALYC.cash.todos = false; alycPintarCash(); }

function alycPintarCash() {
  const el = document.getElementById("alycCash");
  if (!el) return;
  const C = ALYC.cash, info = ALYC_CASH_MON.find(x => x[0] === C.mon), simbolo = info[2];
  const base = ALYC.clientes.filter(c => !C.prod || String(c.managerId || "") === C.prod);
  const filas = base.map(c => ({ c, ...alycCashDe(c, C.mon) })).filter(x => x.nativo > 0.005).sort((a, b) => b.nativo - a.nativo);
  const total = filas.reduce((a, x) => a + x.nativo, 0);
  const nNeg = base.filter(c => alycCashDe(c, C.mon).nativo < -0.005).length;
  const botones = ALYC_CASH_MON.map(([k, nombre]) => {
    const n = base.filter(c => alycCashDe(c, k).nativo > 0.005).length;
    return `<button class="periodo-btn ${C.mon === k ? "active" : ""}" onclick="alycCashSet('mon','${k}')">${nombre} <span class="muted">(${n})</span></button>`;
  }).join("");
  const opts = ALYC.productores.map(p => `<option value="${esc(p.cod)}" ${C.prod === p.cod ? "selected" : ""}>${esc(p.nombre)}</option>`).join("");
  const visibles = C.todos ? filas : filas.slice(0, 25);
  const cuerpo = visibles.map((x, i) => `<tr>
      <td class="muted">${i + 1}</td>
      <td><a href="#" class="cal-cli" onclick="verComitenteAlyc('${esc(x.c.id)}');return false" title="Abrir la cartera de este cliente">${esc(x.c.id)} · ${esc(titulo(x.c.nombre))}</a></td>
      <td class="muted">${esc(x.c.productor || "")}</td>
      <td class="n"><b>${simbolo}${alycNumero(x.nativo, C.mon === "ARS" ? 0 : 2)}</b></td>
      <td class="n muted">${total ? fmtPct(x.nativo / total * 100) : "—"}</td>
      <td class="n">${C.mon === "ARS" && monedaAlyc === "ARS" ? "" : fmtAlyc(valorAlyc(x.c, x.ars))}</td>
      <td class="n muted">${fmtAlyc(valorAlyc(x.c, x.c.totalPortfolio || 0))}</td>
    </tr>`).join("");
  el.innerHTML = `
    <div class="mk-pills" style="margin:0 0 10px;align-items:center">
      <div class="moneda-toggle" style="margin:0">${botones}</div>
      <select onchange="alycCashSet('prod', this.value)" style="margin-left:8px"><option value="">Todos los productores</option>${opts}</select>
    </div>
    <p style="margin:0 0 10px;font-size:13px"><b>${filas.length}</b> ${filas.length === 1 ? "comitente tiene" : "comitentes tienen"} cash en <b>${info[1]}</b> · total <b>${simbolo}${alycNumero(total, C.mon === "ARS" ? 0 : 2)}</b>${nNeg ? ` <span class="muted">· ${nNeg} ${nNeg === 1 ? "tiene" : "tienen"} saldo negativo en esa moneda (no se listan)</span>` : ""}</p>
    <div class="table-wrap"><table>
      <thead><tr><th>#</th><th>Comitente</th><th>Productor</th><th class="n">Cash en ${info[1]}</th><th class="n">% del cash</th><th class="n">${C.mon === "ARS" && monedaAlyc === "ARS" ? "" : "Equivale a (" + { ARS: "ARS", MEP: "USD MEP", CCL: "USD CCL" }[monedaAlyc] + ")"}</th><th class="n">Valor portafolio</th></tr></thead>
      <tbody>${cuerpo || `<tr><td colspan="7" class="muted">Nadie tiene cash en ${info[1]}${C.prod ? " con ese productor" : ""}.</td></tr>`}</tbody>
    </table></div>
    ${filas.length > 25 ? `<p class="muted" style="margin:8px 0 0;font-size:12px">${C.todos ? "Se muestran todos." : "Se muestran los 25 con más cash."} <a href="#" class="cal-cli" onclick="alycCashSet('todos', ${!C.todos});return false">${C.todos ? "Ver solo los 25 primeros" : "Ver los " + filas.length}</a></p>` : ""}`;
}

function renderAlyc(clientes) {
  cargarProductoresAlyc();
  setTimeout(cargarHistorialEstado, 0);
  const el = document.getElementById("view-alyc");
  const total = clientes.reduce((a, c) => a + valorAlyc(c, c.totalPortfolio || 0), 0);
  const conFinanciacion = clientes.filter(c => (c.pesos.cuentaCorriente || 0) < 0 || (c.dolares.cuentaCorrienteUSD || 0) < 0).length;

  const porProductor = {};
  clientes.forEach(c => {
    const k = c.managerId || "";
    const p = porProductor[k] || (porProductor[k] = { cod: k, nombre: c.productor || "Sin asignar", n: 0, aum: 0 });
    p.n++; p.aum += valorAlyc(c, c.totalPortfolio || 0);
  });
  const productores = Object.values(porProductor).sort((a, b) => b.aum - a.aum);

  const filasProd = productores.map(p => `
    <tr class="clic" data-prod="${esc(p.cod)}" onclick="alycFiltrarProd('${esc(p.cod)}')" title="Ver sus comitentes"><td><b>${esc(p.nombre)}</b></td><td>${p.n}</td><td>${fmtAlyc(p.aum)}</td><td>${total ? fmtPct(p.aum / total * 100) : "-"}</td><td>${accesoProductor(p.cod)}</td></tr>`).join("");
  ALYC.clientes = clientes;
  ALYC.productores = productores;

  const botones = [["ARS", "ARS"], ["MEP", "USD MEP"], ["CCL", "USD CCL"]].map(([k, n]) => `<button class="periodo-btn ${monedaAlyc === k ? "active" : ""}" onclick="setMonedaAlyc('${k}')">${n}</button>`).join("");

  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px">
      <h1 class="hero-title" style="margin-bottom:6px">Hola, ${esc(sesion.email)}. <span class="soft">Panel de la <em>ALyC.</em></span></h1>
      <div class="moneda-toggle">${botones}</div>
    </div>
    <p id="histEstado" class="muted" style="font-size:12px;margin:0 0 10px"></p>
    <div class="stats-row">
      <div class="stat-card"><span class="stat-label">Productores</span><span class="stat-value">${productores.length}</span><span class="stat-sub">con comitentes asignados</span></div>
      <div class="stat-card"><span class="stat-label">Comitentes</span><span class="stat-value">${clientes.length}</span><span class="stat-sub">${clientes.reduce((a, c) => a + (c.detallePesos || []).length + (c.detalleDolares || []).length, 0)} tenencias</span></div>
      <div class="stat-card"><span class="stat-label">AUM total</span><span class="stat-value">${fmtAlyc(total)}</span><span class="stat-sub">Valor de portafolio, neto de financiación</span></div>
      <div class="stat-card clic ${conFinanciacion ? "warn" : ""}" id="alycCardFin" onclick="alycFiltrarFin()" title="Ver las cuentas con financiación"><span class="stat-label">Con financiación</span><span class="stat-value">${conFinanciacion}</span><span class="stat-sub">Saldo de cuenta corriente negativo · tocá para ver</span></div>
    </div>
    <div class="panel" id="alycCashPanel">
      <h3>Quién tiene cash</h3>
      <p class="muted" style="margin:0 0 10px;font-size:12px">Saldo a favor en la cuenta corriente, de mayor a menor. Elegí la moneda: pesos, dólar MEP o dólar cable.</p>
      <div id="alycCash"></div>
    </div>
    <div class="two-col">
      <div class="panel" style="flex:1">
        <h3>Productores</h3>
        <div class="table-wrap"><table id="alycProd"><thead><tr><th>Productor</th><th>Comitentes</th><th>AUM</th><th>% del total</th><th>Acceso (mail en Gallo)</th></tr></thead><tbody>${filasProd}</tbody></table></div>
      </div>
      <div class="panel" style="flex:1.5" id="alycComPanel">
        <h3>Comitentes</h3>
        <input id="alycBuscar" type="search" placeholder="Buscar por cliente, productor o ticker (ej. MU)…" value="${esc(ALYC.q)}" oninput="filtrarAlyc(this.value)" style="width:100%;margin-bottom:10px" autocomplete="off">
        <div id="alycLista"></div>
      </div>
    </div>`;
  alycPintarLista();
  alycPintarCash();
}
