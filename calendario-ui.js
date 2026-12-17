// Inicio > Calendario (manager): pagos de cupones y amortizaciones de las tenencias de sus clientes,
// con descarga en Excel y PDF (con el logo de Equanima, igual que el flujo de fondos de renta fija).
// El cronograma por 100 VN sale de /api/pagos (cliente.js: cargarPagosCliente, pagosCliente). Lo ya cobrado sale de /api/cobros
// (cliente.js: cargarCobros): lo que Gallo acreditó de verdad, que queda en el calendario después de la fecha de pago.

const CAL = { cliente: "", productor: "", vista: "venc", abierto: "", tipo: "Todos", estado: "todos", horizonte: "12", q: "", mon: "USD", mostrar: 150, modo: "mes", y: 0, m: 0, dia: "" };
const CAL_HORIZONTES = [["3", "3 meses"], ["6", "6 meses"], ["12", "12 meses"], ["0", "Todo"]];
const CAL_ESTADOS = [["todos", "Todos"], ["pend", "Por cobrar"], ["cob", "Cobrados"]];
const CAL_CERO = { interes: 0, amort: 0, total: 0 };

function calEsON(t) {
  const T = String(t).toUpperCase();
  const base = "DCO".includes(T.slice(-1)) && !/\d/.test(T.slice(-1)) ? T.slice(0, -1) : T;
  const o = (PAGOS && PAGOS.ons) || {};
  return !!(o[base] || o[T]);
}

// Una fila por pago (cupón y amortización juntos) y comitente, en la moneda original del bono. Las por cobrar vienen del cronograma
// (montos teóricos sobre el VN de hoy); las cobradas, de lo que Gallo acreditó (renta y amortización juntas, sin VN ni desglose).
function calFilas(clientes, opc = {}) {
  const lista = (CAL.cliente ? clientes.filter(c => c.id === CAL.cliente) : clientes).filter(c => !CAL.productor || String(c.managerId || "") === CAL.productor);
  const hoy = todayStr();
  let hasta = null, desde = null;
  if (+CAL.horizonte && !opc.sinHorizonte) {
    const d = new Date(hoy + "T12:00:00"); d.setMonth(d.getMonth() + +CAL.horizonte); hasta = d.toISOString().slice(0, 10);
    const a = new Date(hoy + "T12:00:00"); a.setMonth(a.getMonth() - +CAL.horizonte); desde = a.toISOString().slice(0, 10);
  }
  const q = CAL.q.trim().toLowerCase();
  const verPend = CAL.estado !== "cob", verCob = CAL.estado !== "pend";
  const ultimoPago = {}; // ticker -> fecha del último pago del cronograma
  const venceEl = (t, fecha, amort) => { if (!(amort > 0)) return false; if (!(t in ultimoPago)) { const fl = flujosDe(t); const f = fl ? fl.filter(x => x.cupon > 0 || x.amort > 0).map(x => x.fecha).sort() : []; ultimoPago[t] = f.length ? f[f.length - 1] : null; } return ultimoPago[t] === fecha; };
  const filas = [];
  lista.forEach(c => {
    const reales = (COBROS || []).filter(x => x.id === c.id && x.f <= hoy);
    const clavesCobro = new Set(reales.map(x => baseTicker(x.t) + "|" + x.f)); // si hoy ya figura cobrado, no se repite el cronograma
    if (verPend) pagosCliente(c).forEach(p => {
      if (clavesCobro.has(baseTicker(p.t) + "|" + p.fecha)) return;
      const on = calEsON(p.t);
      if (CAL.tipo === "ON" && !on) return;
      if (hasta && p.fecha > hasta) return;
      const nombre = titulo(p.n || "");
      if (q && !(`${p.t} ${nombre} ${c.id} ${c.nombre}`.toLowerCase().includes(q))) return;
      filas.push({ fecha: p.fecha, cid: c.id, cnombre: titulo(c.nombre || ""), t: p.t, nombre, on, vn: p.vn, mon: p.mon, interes: p.cuponOrig, amort: p.amortOrig, total: p.cuponOrig + p.amortOrig, cobrado: false, vence: venceEl(p.t, p.fecha, p.amortOrig) });
    });
    // vencieron y todavía no figura el cobro: se muestran como "pagó, a confirmar" (cuentan como cobrado, con el monto teórico)
    if (verCob) pagosPorConfirmar(c, reales).forEach(p => {
      const on = calEsON(p.t);
      if (CAL.tipo === "ON" && !on) return;
      if (desde && p.fecha < desde) return;
      const nombre = titulo(p.n || "");
      if (q && !(`${p.t} ${nombre} ${c.id} ${c.nombre}`.toLowerCase().includes(q))) return;
      filas.push({ fecha: p.fecha, cid: c.id, cnombre: titulo(c.nombre || ""), t: p.t, nombre, on, vn: p.vn, mon: p.mon, interes: p.cuponOrig, amort: p.amortOrig, total: p.cuponOrig + p.amortOrig, cobrado: true, confirmar: true, vence: venceEl(p.t, p.fecha, p.amortOrig) });
    });
    if (verCob) reales.forEach(x => {
      const on = calEsON(x.t);
      if (CAL.tipo === "ON" && !on) return;
      if (desde && x.f < desde) return;
      const nombre = titulo(String(x.e || "").replace(/^[A-Z0-9]{2,8}\s*-\s*/, ""));
      if (q && !(`${x.t} ${nombre} ${c.id} ${c.nombre}`.toLowerCase().includes(q))) return;
      filas.push({ fecha: x.f, cid: c.id, cnombre: titulo(c.nombre || ""), t: x.t, nombre, on, vn: null, mon: x.m, interes: 0, amort: 0, total: x.i, cobrado: true });
    });
  });
  return filas.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.t.localeCompare(b.t) || a.cid.localeCompare(b.cid));
}

const calMonedas = filas => [...new Set(filas.map(f => f.mon))].sort((a, b) => (a === "USD" ? -1 : 1) - (b === "USD" ? -1 : 1));
const calSimbolo = m => (m === "USD" ? "USD " : "$ ");
const calNum = v => fmtMoney(v, 2);
function calTotales(filas) {
  const t = {};
  filas.forEach(f => { const x = t[f.mon] || (t[f.mon] = { interes: 0, amort: 0, total: 0 }); x.interes += f.interes; x.amort += f.amort; x.total += f.total; });
  return t;
}

function renderCalendario(clientes) {
  const el = document.getElementById("view-calendario");
  cargarCobros();
  if (PAGOS_ESTADO === "pendiente") cargarPagosCliente().then(() => { if (vistaActual === "calendario") renderCalendario(getClientes()); });
  if (PAGOS_ESTADO === "cargando") setTimeout(() => { if (vistaActual === "calendario" && PAGOS_ESTADO !== "cargando") renderCalendario(getClientes()); else if (vistaActual === "calendario" && PAGOS_ESTADO === "cargando") renderCalendario(getClientes()); }, 800);
  const cab = `
    <div class="mk-cab">
      <div><span class="mk-sup">${sesion && sesion.rol === "alyc" ? "PANEL ALYC" : "INICIO"}</span><h1>Calendario de pagos</h1><span class="mk-sub">Cupones y amortizaciones de las ONs y bonos que tienen ${sesion && sesion.rol === "alyc" ? "todos los comitentes de Equanima" : "tus clientes"}, quiénes cobran y lo que ya se cobró</span></div>
      <div class="mk-pills" style="margin:0"><button onclick="calExportarPDF()">⬇ PDF</button><button onclick="calExportarExcel()">⬇ Excel</button></div>
    </div>`;
  if (PAGOS_ESTADO === "pendiente" || PAGOS_ESTADO === "cargando") { el.innerHTML = cab + `<p class="mk-vacio">Cargando el cronograma de pagos…</p>`; return; }
  if (PAGOS_ESTADO === "error") { el.innerHTML = cab + `<p class="mk-vacio">No se pudo cargar el cronograma de pagos. Probá de nuevo más tarde.</p>`; return; }

  const conPosicion = clientes.filter(c => (c.detallePesos || []).length || (c.detalleDolares || []).length);
  const filas = calFilas(clientes, { sinHorizonte: CAL.modo === "mes" });
  const pend = filas.filter(f => !f.cobrado), cob = filas.filter(f => f.cobrado).sort((a, b) => b.fecha.localeCompare(a.fecha) || a.t.localeCompare(b.t) || a.cid.localeCompare(b.cid));
  const mons = calMonedas(filas);
  if (mons.length && !mons.includes(CAL.mon)) CAL.mon = mons[0];
  const tot = calTotales(pend), totCob = calTotales(cob);
  const hoy = todayStr(), en30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const prox = calTotales(pend.filter(f => f.fecha <= en30));
  const nCli = new Set(filas.map(f => f.cid)).size;
  const tile = (etq, valor, sub) => `<div class="cal-tile"><span>${etq}</span><b>${valor}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
  const tiles = [
    ...mons.filter(m => pend.some(f => f.mon === m)).map(m => tile(`PRÓXIMOS 30 DÍAS · ${m}`, `${calSimbolo(m)}${calNum((prox[m] || CAL_CERO).total)}`, `de ${calSimbolo(m)}${calNum(tot[m].total)} por cobrar en el período`)),
    ...mons.filter(m => cob.some(f => f.mon === m)).map(m => tile(`YA COBRADO · ${m}`, `${calSimbolo(m)}${calNum(totCob[m].total)}`, (n => `${fmtMoney(n, 0)} ${n === 1 ? "pago acreditado" : "pagos acreditados"} en el período`)(cob.filter(f => f.mon === m).length))),
    tile("PAGOS", fmtMoney(filas.length, 0), `${fmtMoney(nCli, 0)} clientes · ${fmtMoney(new Set(filas.map(f => f.t)).size, 0)} instrumentos`),
  ].join("");

  // Barras por mes, en la moneda elegida: por cobrar (interés y amortización) y cobrado.
  const porMes = {};
  filas.filter(f => f.mon === CAL.mon).forEach(f => { const k = f.fecha.slice(0, 7); const x = porMes[k] || (porMes[k] = { cup: 0, am: 0, cob: 0 }); if (f.cobrado) x.cob += f.total; else { x.cup += f.interes; x.am += f.amort; } });
  const claves = Object.keys(porMes).sort(), meses = [];
  if (claves.length) for (let [y, m] = claves[0].split("-").map(Number); `${y}-${String(m).padStart(2, "0")}` <= claves[claves.length - 1];) { meses.push(`${y}-${String(m).padStart(2, "0")}`); if (++m > 12) { m = 1; y++; } }
  const mx = Math.max(...meses.map(k => (porMes[k] ? porMes[k].cup + porMes[k].am + porMes[k].cob : 0)), 1);
  const corto = v => (v >= 1e6 ? fmtMoney(v / 1e6, 1) + " M" : v >= 1e3 ? fmtMoney(v / 1e3, 0) + " k" : fmtMoney(v, 0));
  const barras = meses.length ? `<div class="cal-bars">${meses.map(k => {
    const x = porMes[k] || { cup: 0, am: 0, cob: 0 }, t = x.cup + x.am + x.cob, [y, m] = k.split("-");
    return `<div class="cal-col" title="${MESES[+m - 1]} ${y}: ${calSimbolo(CAL.mon)}${calNum(t)} (${x.cob ? `cobrado ${calNum(x.cob)}` : `interés ${calNum(x.cup)} · amortización ${calNum(x.am)}`}${x.cob && (x.cup || x.am) ? ` · por cobrar ${calNum(x.cup + x.am)}` : ""})">
      <span class="cal-v">${t ? corto(t) : ""}</span>
      <div class="cal-stack"><i class="cob" style="height:${x.cob / mx * 100}%"></i><i class="cup" style="height:${x.cup / mx * 100}%"></i><i class="am" style="height:${x.am / mx * 100}%"></i></div>
      <span class="cal-m">${MESES[+m - 1].slice(0, 3)}${+m === 1 || k === meses[0] ? " " + y.slice(2) : ""}</span></div>`;
  }).join("")}</div><div class="cal-ley"><span><i style="background:var(--accent)"></i>Interés</span><span><i style="background:var(--green)"></i>Amortización</span><span><i style="background:#94a3b8"></i>Cobrado</span></div>` : `<p class="mk-vacio">No hay pagos en este período.</p>`;

  // Detalle agrupado por mes. Dos vistas: "venc" = una fila por vencimiento (fecha e instrumento) con cuántos comitentes cobran y el total, que
  // se abre para ver quiénes son; "pago" = una fila por comitente y pago. Primero lo que falta cobrar y después lo ya cobrado (lo más reciente arriba).
  const corte = f => `<small class="muted" style="display:block" title="Cobra quien tiene el papel liquidado al cierre de este día (hábil anterior al pago)">corte ${fmtFecha(fechaCorte(f))}</small>`;
  const tildado = f => (f.confirmar ? `<small class="cal-cobrado" style="display:block" title="Venció y todavía no figura acreditado en Gallo">✓? pagó · a confirmar</small>` : `<small class="cal-cobrado" style="display:block">✓ cobrado</small>`);
  const cuerpoDe = (lista, esCob) => {
    let cuerpo = "", mesAct = "", n = lista.length;
    const mesFila = f => { const k = f.fecha.slice(0, 7); if (k === mesAct) return ""; mesAct = k; return `<tr class="cal-mes"><td colspan="9">${MESES[+k.slice(5) - 1].toUpperCase()} ${k.slice(0, 4)}</td></tr>`; };
    const vnTxt = v => (v == null ? "—" : fmtMoney(v, 0));
    const split = f => (esCob && !f.confirmar ? `<td>—</td><td>—</td>` : `<td>${f.interes ? calNum(f.interes) : "—"}</td><td>${f.amort ? calNum(f.amort) : "—"}</td>`);
    if (CAL.vista === "venc") {
      const grupos = [], idx = {};
      lista.forEach(f => { const k = (esCob ? "c|" : "p|") + f.fecha + "|" + f.t + "|" + f.mon; let g = idx[k]; if (!g) { g = idx[k] = { k, fecha: f.fecha, t: f.t, nombre: f.nombre, on: f.on, mon: f.mon, vn: null, interes: 0, amort: 0, total: 0, cli: [] }; grupos.push(g); } if (f.vn != null) g.vn = (g.vn || 0) + f.vn; g.interes += f.interes; g.amort += f.amort; g.total += f.total; g.cli.push(f); });
      n = grupos.length;
      grupos.slice(0, CAL.mostrar).forEach(g => {
        const ab = CAL.abierto === g.k;
        cuerpo += mesFila(g) + `<tr class="clic ${g.fecha === hoy ? "hoy" : ""} ${esCob ? "cal-cob" : ""}" onclick="calAbrir('${esc(g.k)}')" title="Ver quiénes cobran"><td class="nw">${fmtFecha(g.fecha)}${esCob ? tildado(g.cli[0]) : corte(g.fecha)}</td><td>${ab ? "▾" : "▸"} <b>${g.cli.length}</b> ${g.cli.length === 1 ? "comitente" : "comitentes"}</td>
          <td><b>${esc(g.t)}</b>${g.on ? `<span class="cal-on">ON</span>` : ""}</td><td class="muted">${esc(g.nombre)}</td><td>${vnTxt(g.vn)}</td>
          ${split(g)}<td><b>${calNum(g.total)}</b></td><td>${g.mon}</td></tr>`;
        if (ab) cuerpo += `<tr><td colspan="9" style="background:var(--bg-card2);padding:8px 16px"><div class="table-wrap"><table><thead><tr><th>Comitente</th><th>VN</th><th>Interés</th><th>Amortización</th><th>${esCob ? "Cobró" : "Cobra"}</th></tr></thead><tbody>${g.cli.slice().sort((a, b) => b.total - a.total).map(f => `<tr><td>${calLinkCli(f)}</td><td>${vnTxt(f.vn)}</td><td>${f.interes ? calNum(f.interes) : "—"}</td><td>${f.amort ? calNum(f.amort) : "—"}</td><td><b>${calNum(f.total)}</b> ${g.mon}</td></tr>`).join("")}</tbody></table></div></td></tr>`;
      });
    } else {
      lista.slice(0, CAL.mostrar).forEach(f => {
        cuerpo += mesFila(f) + `<tr class="${f.fecha === hoy ? "hoy" : ""} ${esCob ? "cal-cob" : ""}"><td class="nw">${fmtFecha(f.fecha)}${esCob ? tildado(f) : corte(f.fecha)}</td><td>${calLinkCli(f)}</td>
          <td><b>${esc(f.t)}</b>${f.on ? `<span class="cal-on">ON</span>` : ""}</td><td class="muted">${esc(f.nombre)}</td><td>${vnTxt(f.vn)}</td>
          ${split(f)}<td><b>${calNum(f.total)}</b></td><td>${f.mon}</td></tr>`;
      });
    }
    return { cuerpo, n };
  };
  const seccion = (titulo, x) => (x.cuerpo ? `<tr class="cal-sec"><td colspan="9">${titulo}</td></tr>` + x.cuerpo : "");
  const bPend = cuerpoDe(pend, false), bCob = cuerpoDe(cob, true);
  const conAmbos = pend.length && cob.length;
  const cuerpo = (conAmbos ? seccion("POR COBRAR", bPend) + seccion("YA COBRADO", bCob) : bPend.cuerpo + bCob.cuerpo);
  const filasTabla = Math.max(bPend.n, bCob.n);
  const pie = mons.map(m => (tot[m] ? `<tr><td colspan="5"><b>Total por cobrar ${m}</b></td><td><b>${calNum(tot[m].interes)}</b></td><td><b>${calNum(tot[m].amort)}</b></td><td><b>${calNum(tot[m].total)}</b></td><td>${m}</td></tr>` : "")
    + (totCob[m] ? `<tr><td colspan="5"><b>Total cobrado ${m}</b></td><td>—</td><td>—</td><td><b>${calNum(totCob[m].total)}</b></td><td>${m}</td></tr>` : "")).join("");
  const opts = clientes.filter(c => conPosicion.includes(c)).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)))
    .map(c => `<option value="${esc(c.id)}" ${CAL.cliente === c.id ? "selected" : ""}>${esc(c.id)} ${esc(titulo(c.nombre || ""))}</option>`).join("");
  const porProd = {};
  conPosicion.forEach(c => { const k = String(c.managerId || ""); if (!porProd[k]) porProd[k] = { cod: k, nombre: c.productor || "Sin asignar" }; });
  const productoresCal = Object.values(porProd).sort((a, b) => a.nombre.localeCompare(b.nombre));
  const foco = document.activeElement && document.activeElement.id === "calQ";
  const sinCobros = COBROS_ESTADO === "listo" && !(COBROS || []).length;
  const avisoCobros = COBROS_ESTADO === "error" ? `<p class="mk-vacio" style="color:var(--red,#f87171)">No se pudieron cargar los cobros ya acreditados. ${esc(COBROS_ERROR)}</p>` : "";

  el.innerHTML = cab + `
    <div class="mk-pills">
      ${productoresCal.length > 1 ? `<select onchange="calSet('productor', this.value)"><option value="">Todos los productores</option>${productoresCal.map(p => `<option value="${esc(p.cod)}" ${CAL.productor === p.cod ? "selected" : ""}>${esc(p.nombre)}</option>`).join("")}</select>` : ""}
      <select onchange="calSet('cliente', this.value)"><option value="">${sesion && sesion.rol === "alyc" ? "Todos los comitentes" : "Todos mis clientes"}</option>${opts}</select>
      <button class="${CAL.modo === "mes" ? "on" : ""}" onclick="calSet('modo','mes')" title="Calendario del mes: qué clientes cobran y a quiénes se les vence un papel">Mes</button>
      <button class="${CAL.modo === "lista" ? "on" : ""}" onclick="calSet('modo','lista')" title="Lista de pagos con totales y gráfico">Lista</button>
      ${CAL.modo === "mes" ? "" : `<button class="${CAL.vista === "venc" ? "on" : ""}" onclick="calSet('vista','venc')" title="Una fila por vencimiento, con cuántos cobran">Por vencimiento</button>
      <button class="${CAL.vista === "pago" ? "on" : ""}" onclick="calSet('vista','pago')" title="Una fila por comitente y pago">Por comitente</button>`}
      <button class="${CAL.tipo === "Todos" ? "on" : ""}" onclick="calSet('tipo','Todos')">ONs y bonos</button>
      <button class="${CAL.tipo === "ON" ? "on" : ""}" onclick="calSet('tipo','ON')">Solo ONs</button>
      <span class="muted" style="margin-left:8px">Mostrar</span>
      ${CAL_ESTADOS.map(([v, n]) => `<button class="${CAL.estado === v ? "on" : ""}" onclick="calSet('estado','${v}')">${n}</button>`).join("")}
      ${CAL.modo === "mes" ? "" : `      <span class="muted" style="margin-left:8px" title="Los meses valen hacia adelante para lo que falta cobrar y hacia atrás para lo ya cobrado">${CAL.estado === "pend" ? "Hasta" : "Período"}</span>
      ${CAL_HORIZONTES.map(([v, n]) => `<button class="${CAL.horizonte === v ? "on" : ""}" onclick="calSet('horizonte','${v}')">${n}</button>`).join("")}`}
      <input type="search" id="calQ" placeholder="Ticker o comitente…" value="${esc(CAL.q)}" oninput="calBuscar(this.value)" style="margin-left:auto">
    </div>
    ${avisoCobros}
    ${CAL.modo === "mes" ? calMesHTML(filas) : filas.length ? `<div class="cal-tiles">${tiles}</div>
    <section class="mk-card"><h3>PAGOS POR MES${mons.length > 1 ? "" : " · " + CAL.mon}</h3>
      ${mons.length > 1 ? `<div class="mk-pills">${mons.map(m => `<button class="${CAL.mon === m ? "on" : ""}" onclick="calSet('mon','${m}')">${m}</button>`).join("")}</div>` : ""}
      ${barras}</section>
    <section class="mk-card"><h3>DETALLE DE PAGOS</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Fecha</th><th>${CAL.vista === "venc" ? "Cobran" : "Comitente"}</th><th>Ticker</th><th>Instrumento</th><th>VN</th><th>Interés</th><th>Amortización</th><th>Total</th><th>Mon.</th></tr></thead>
        <tbody>${cuerpo}</tbody><tfoot>${pie}</tfoot>
      </table></div>
      ${filasTabla > CAL.mostrar ? `<p class="mk-nota">Se muestran los primeros ${CAL.mostrar} ${CAL.vista === "venc" ? "vencimientos" : "pagos"} de cada sección (hasta ${filasTabla}). <a href="#" onclick="calMas();return false">Mostrar más</a> · las descargas llevan todos.</p>` : ""}
      <p class="mk-nota">Por cobrar: montos teóricos del cronograma de cada emisión sobre el VN que tiene cada cliente, en la moneda de cada instrumento. Fuente: bonistas.com y cronogramas de ONs. Ya cobrado: lo que Gallo acreditó en cada cuenta (renta y amortización juntas, sin desglose ni VN). "A confirmar" (✓?): el pago venció hace menos de 30 días y todavía no figura acreditado; se muestra con el monto teórico.${sinCobros ? " Todavía no hay cobros cargados desde Gallo." : ""}</p>
    </section>`
    : `<p class="mk-vacio">${clientes.length ? (CAL.estado === "cob" ? (COBROS_ESTADO === "error" ? "" : "No hay cobros registrados con estos filtros.") : "No hay pagos con estos filtros.") : "Todavía no hay clientes cargados."}</p>`}`;
  if (foco) { const i = document.getElementById("calQ"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
}

function calSet(k, v) { CAL[k] = v; CAL.mostrar = 150; renderCalendario(getClientes()); }
function calMas() { CAL.mostrar += 300; renderCalendario(getClientes()); }
function calAbrir(k) { CAL.abierto = CAL.abierto === k ? "" : k; renderCalendario(getClientes()); }
let calTimer = null;
function calBuscar(v) { CAL.q = v; CAL.mostrar = 150; clearTimeout(calTimer); calTimer = setTimeout(() => renderCalendario(getClientes()), 250); }

// ---------- Vista mensual: qué clientes cobran cupón o amortización, y a quiénes se les vence un papel ----------
// Cada fila de calFilas es un pago de un comitente. "vence" = es el último pago del cronograma del papel (el papel se cancela).

const calCorto = v => (v >= 1e9 ? fmtMoney(v / 1e9, 1) + " B" : v >= 1e6 ? fmtMoney(v / 1e6, 1) + " M" : v >= 1e3 ? fmtMoney(v / 1e3, 0) + " k" : fmtMoney(v, 0));
const calSumasMon = lista => { const s = {}; lista.forEach(f => { s[f.mon] = (s[f.mon] || 0) + f.total; }); return Object.entries(s).sort((a, b) => (a[0] === "USD" ? -1 : 1) - (b[0] === "USD" ? -1 : 1)); };
const calClasePago = f => (f.confirmar ? "conf" : f.cobrado ? "cob" : f.vence ? "ven" : "pend");

// Nombre del cliente como enlace a su cartera (misma salida que "Cartera" en el panel de la ALyC).
const calLinkCli = f => `<a href="#" class="cal-cli" onclick="calAbrirCartera('${esc(f.cid)}');return false" title="Abrir la cartera de este cliente">${esc(f.cid)} <span class="muted">${esc(f.cnombre)}</span></a>`;
function calAbrirCartera(id) {
  CAL.dia = "";
  const sel = document.getElementById("comitenteSelect");
  if (sel) sel.value = id;
  irAVista("dashboardCliente");
}
function calDia(f) { CAL.dia = f; renderCalendario(getClientes()); }
function calCerrarDia(ev) { if (ev && ev.target !== ev.currentTarget) return; CAL.dia = ""; renderCalendario(getClientes()); }
function calMesNav(d) { const x = new Date(CAL.y, CAL.m + d, 1); CAL.y = x.getFullYear(); CAL.m = x.getMonth(); CAL.dia = ""; renderCalendario(getClientes()); }
function calHoyMes() { const x = new Date(); CAL.y = x.getFullYear(); CAL.m = x.getMonth(); CAL.dia = ""; renderCalendario(getClientes()); }

function calMesHTML(filas) {
  const hoy = todayStr();
  if (!CAL.y) { const d = new Date(); CAL.y = d.getFullYear(); CAL.m = d.getMonth(); }
  const { y, m } = CAL;
  const pre = `${y}-${String(m + 1).padStart(2, "0")}`;
  const delMes = filas.filter(f => f.fecha.startsWith(pre));
  const porDia = {};
  delMes.forEach(f => (porDia[+f.fecha.slice(8)] = porDia[+f.fecha.slice(8)] || []).push(f));
  const offset = (new Date(y, m, 1).getDay() + 6) % 7, dias = new Date(y, m + 1, 0).getDate();

  let celdas = "";
  for (let i = 0; i < offset; i++) celdas += `<div class="cal-d vacio"></div>`;
  for (let d = 1; d <= dias; d++) {
    const lista = porDia[d] || [], fecha = `${pre}-${String(d).padStart(2, "0")}`;
    const pend = lista.filter(f => !f.cobrado && !f.vence);
    const nCup = pend.filter(f => f.interes > 0).length, nAm = pend.filter(f => f.amort > 0).length;
    const nVen = lista.filter(f => f.vence && !f.cobrado).length, nCob = lista.filter(f => f.cobrado && !f.confirmar).length, nConf = lista.filter(f => f.confirmar).length;
    const tags = (nCup ? `<span class="cal-tg cup" title="Clientes que cobran cupón">cup ${nCup}</span>` : "") + (nAm ? `<span class="cal-tg am" title="Clientes que cobran amortización">am ${nAm}</span>` : "")
      + (nVen ? `<span class="cal-tg ven" title="Clientes a los que se les vence el papel">vence ${nVen}</span>` : "") + (nCob ? `<span class="cal-tg cob" title="Clientes que ya cobraron">✓ ${nCob}</span>` : "") + (nConf ? `<span class="cal-tg cob" title="Venció y todavía no figura acreditado en Gallo">✓? ${nConf}</span>` : "");
    const sumas = calSumasMon(lista).map(([mon, v]) => `${calSimbolo(mon)}${calCorto(v)}`).join(" · ");
    celdas += `<div class="cal-d ${fecha === hoy ? "hoy" : ""} ${lista.length ? "con" : ""} ${lista.length && lista.every(f => f.cobrado) ? "pasado" : ""}" ${lista.length ? `onclick="calDia('${fecha}')" role="button" tabindex="0"` : ""}>
      <span class="n">${d}</span>${tags ? `<div class="cal-tgs">${tags}</div>` : ""}${lista.length ? `<span class="cal-dcli">${new Set(lista.map(f => f.cid)).size} cli.</span><span class="cal-dtot">${sumas}</span>` : ""}</div>`;
  }

  const nCli = new Set(delMes.map(f => f.cid)).size, nVenc = delMes.filter(f => f.vence && !f.cobrado).length;
  const resumen = delMes.length ? `${nCli} ${nCli === 1 ? "cliente" : "clientes"} · ${delMes.length} pagos${nVenc ? ` · <b class="cal-ven-t">${nVenc} ${nVenc === 1 ? "vencimiento" : "vencimientos"}</b>` : ""} · ${calSumasMon(delMes.filter(f => !f.cobrado)).map(([mon, v]) => `${calSimbolo(mon)}${calCorto(v)} por cobrar`).join(" · ") || "todo cobrado"}` : "Sin pagos este mes con estos filtros";

  return `
    <section class="mk-card">
      <div class="cal-mes-cab">
        <div><h3 style="margin:0">${MESES[m].toUpperCase()} ${y}</h3><span class="muted" style="font-size:12px">${resumen}</span></div>
        <div class="mk-pills" style="margin:0"><button onclick="calMesNav(-1)" aria-label="Mes anterior">‹</button><button onclick="calHoyMes()">Hoy</button><button onclick="calMesNav(1)" aria-label="Mes siguiente">›</button></div>
      </div>
      <div class="cal-ley" style="margin:0 0 10px"><span><i style="background:var(--accent)"></i>Cupón</span><span><i style="background:var(--green)"></i>Amortización</span><span><i style="background:#f59e0b"></i>Vence el papel</span><span><i style="background:#94a3b8"></i>Ya cobrado</span></div>
      <div class="cal-dow">${["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"].map(d => `<span>${d}</span>`).join("")}</div>
      <div class="cal-gridm">${celdas}</div>
      <p class="mk-nota">Tocá un día para ver qué clientes cobran y a quiénes se les vence cada papel. "Vence" es el último pago del cronograma: el papel se cancela. Montos en la moneda de cada instrumento.</p>
    </section>
    ${CAL.dia ? calModalDia(filas) : ""}`;
}

function calModalDia(filas) {
  const del = filas.filter(f => f.fecha === CAL.dia);
  if (!del.length) return "";
  const grupos = {};
  del.forEach(f => (grupos[f.t + "|" + f.mon + "|" + calClasePago(f)] = grupos[f.t + "|" + f.mon + "|" + calClasePago(f)] || []).push(f));
  const orden = { ven: 0, pend: 1, conf: 2, cob: 3 };
  const bloques = Object.values(grupos).sort((a, b) => orden[calClasePago(a[0])] - orden[calClasePago(b[0])] || a[0].t.localeCompare(b[0].t)).map(g => {
    const f0 = g[0], clase = calClasePago(f0), tot = g.reduce((a, f) => a + f.total, 0);
    const marca = clase === "ven" ? `<span class="cal-tg ven">VENCE EL PAPEL</span>` : clase === "conf" ? `<span class="cal-tg cob" title="Venció y todavía no figura acreditado en Gallo">✓? PAGÓ · A CONFIRMAR EN GALLO</span>` : clase === "cob" ? `<span class="cal-tg cob">✓ COBRADO</span>` : `<span class="cal-tg ${f0.amort > 0 && !(f0.interes > 0) ? "am" : "cup"}">${f0.interes > 0 && f0.amort > 0 ? "CUPÓN Y AMORTIZACIÓN" : f0.amort > 0 ? "AMORTIZACIÓN" : "CUPÓN"}</span>`;
    const filasCli = g.slice().sort((a, b) => b.total - a.total).map(f => `<tr><td>${calLinkCli(f)}</td><td>${f.vn == null ? "—" : fmtMoney(f.vn, 0)}</td><td>${f.interes ? calNum(f.interes) : "—"}</td><td>${f.amort ? calNum(f.amort) : "—"}</td><td><b>${calNum(f.total)}</b></td></tr>`).join("");
    return `<div class="cal-mod-bl"><div class="cal-mod-t"><b>${esc(f0.t)}</b>${f0.on ? `<span class="cal-on">ON</span>` : ""}<span class="muted"> ${esc(f0.nombre)}</span> ${marca}<span class="cal-mod-s">${g.length} ${g.length === 1 ? "cliente" : "clientes"} · ${calSimbolo(f0.mon)}${calNum(tot)}</span></div>
      <div class="table-wrap"><table><thead><tr><th>Cliente</th><th>VN</th><th>Interés</th><th>Amortización</th><th>${clase === "cob" || clase === "conf" ? "Cobró" : "Cobra"} (${f0.mon})</th></tr></thead><tbody>${filasCli}</tbody></table></div></div>`;
  }).join("");
  return `<div class="cal-modal-bg" onclick="calCerrarDia(event)"><div class="cal-modal">
    <button class="cal-x" onclick="calCerrarDia()" aria-label="Cerrar">×</button>
    <h3>${fechaLarga(CAL.dia)}</h3>
    <p class="muted" style="margin:0 0 12px;font-size:12px">${new Set(del.map(f => f.cid)).size} clientes · ${del.length} pagos · cobra quien tiene el papel liquidado al cierre del ${fmtFecha(fechaCorte(CAL.dia))}</p>
    ${bloques}</div></div>`;
}

// ---------- Descargas ----------

const calArchivo = () => `CalendarioPagos_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
function calDescripcion() {
  const cli = CAL.cliente ? getClientes().find(c => c.id === CAL.cliente) : null;
  const hor = +CAL.horizonte ? `${CAL.estado === "pend" ? "próximos" : "±"} ${CAL.horizonte} meses` : "todo el cronograma";
  const est = CAL.estado === "pend" ? "por cobrar" : CAL.estado === "cob" ? "ya cobrado" : "por cobrar y ya cobrado";
  return `${cli ? `Comitente ${cli.id} ${titulo(cli.nombre || "")}` : "Todos los clientes"}  ·  ${CAL.tipo === "ON" ? "Solo ONs" : "ONs y bonos"}  ·  ${est}  ·  ${hor}`;
}

// Aplica estilos (colores, negritas, bordes) a una hoja; mismo diseño que el Excel del flujo de fondos de renta fija.
function calEstiloHoja(ws, o) {
  const rng = XLSX.utils.decode_range(ws["!ref"]);
  const NAVY = { rgb: "0E3852" }, WHITE = { rgb: "FFFFFF" }, HDR = { rgb: "D6ECF4" }, ALT = { rgb: "F4F7FB" };
  const bd = { style: "thin", color: { rgb: "D0D7E2" } }, BOX = { top: bd, bottom: bd, left: bd, right: bd };
  const ha = c => ({ l: "left", r: "right", c: "center" }[(o.cols && o.cols[c]) || "left"] || "left");
  for (let R = rng.s.r; R <= rng.e.r; R++) {
    for (let C = rng.s.c; C <= rng.e.c; C++) {
      const ref = XLSX.utils.encode_cell({ r: R, c: C });
      let cell = ws[ref]; if (!cell) { cell = { t: "s", v: "" }; ws[ref] = cell; }
      if (R === o.titleRow) cell.s = { font: { bold: true, color: WHITE, sz: 14 }, fill: { fgColor: NAVY }, alignment: { horizontal: "center", vertical: "center" } };
      else if (R === o.subRow) cell.s = { font: { italic: true, color: WHITE, sz: 10 }, fill: { fgColor: NAVY }, alignment: { horizontal: "center" } };
      else if (R === o.headRow) cell.s = { font: { bold: true, color: { rgb: "0E3852" } }, fill: { fgColor: HDR }, alignment: { horizontal: ha(C), vertical: "center" }, border: BOX };
      else if (R >= o.totalRow) cell.s = { font: { bold: true, color: WHITE }, fill: { fgColor: NAVY }, alignment: { horizontal: ha(C) } };
      else if (R > o.headRow) { cell.s = { alignment: { horizontal: ha(C) }, border: BOX }; if ((R - o.headRow) % 2 === 0) cell.s.fill = { fgColor: ALT }; }
      if (typeof cell.v === "number" && R > o.headRow && (o.numCols || []).includes(C)) cell.z = "#,##0.00";
    }
  }
  ws["!rows"] = ws["!rows"] || []; ws["!rows"][o.titleRow] = { hpt: 22 }; if (o.subRow != null) ws["!rows"][o.subRow] = { hpt: 16 };
}

function calDatosDescarga() {
  const filas = calFilas(getClientes());
  return { filas, mons: calMonedas(filas), tot: calTotales(filas.filter(f => !f.cobrado)), totCob: calTotales(filas.filter(f => f.cobrado)) };
}

function calExportarExcel() {
  const { filas, mons, tot, totCob } = calDatosDescarga();
  if (!filas.length || typeof XLSX === "undefined") { alert("No hay pagos para descargar con estos filtros"); return; }
  const wb = XLSX.utils.book_new();
  const fstr = new Date().toLocaleDateString("es-AR");
  const n2 = v => +v.toFixed(2);

  const s1 = [["Calendario de Pagos — Cartera de ONs y Bonos"], [`${calDescripcion()}  ·  al ${fstr}  ·  Montos estimados sobre VN`], [],
    ["Fecha de pago", "Fecha de corte", "Comitente", "Nombre", "Ticker", "Instrumento", "VN tenencia", "Interés", "Amort.", "Total", "Moneda", "Estado"]];
  filas.forEach(f => s1.push(f.cobrado ? [fmtFecha(f.fecha), "", f.cid, f.cnombre, f.t, f.nombre, f.vn == null ? "" : f.vn, f.confirmar ? n2(f.interes) : "", f.confirmar ? n2(f.amort) : "", n2(f.total), f.mon, f.confirmar ? "Pagó, a confirmar" : "Cobrado"] : [fmtFecha(f.fecha), fmtFecha(fechaCorte(f.fecha)), f.cid, f.cnombre, f.t, f.nombre, f.vn, n2(f.interes), n2(f.amort), n2(f.total), f.mon, "Por cobrar"]));
  s1.push([]);
  let nTot = 0;
  mons.forEach(m => { if (tot[m]) { s1.push(["", "", "", "", "", `Total por cobrar ${m}`, "", n2(tot[m].interes), n2(tot[m].amort), n2(tot[m].total), m, ""]); nTot++; } if (totCob[m]) { s1.push(["", "", "", "", "", `Total cobrado ${m}`, "", "", "", n2(totCob[m].total), m, ""]); nTot++; } });
  const ws1 = XLSX.utils.aoa_to_sheet(s1);
  ws1["!cols"] = [{ wch: 13 }, { wch: 14 }, { wch: 10 }, { wch: 28 }, { wch: 9 }, { wch: 34 }, { wch: 13 }, { wch: 13 }, { wch: 13 }, { wch: 13 }, { wch: 9 }, { wch: 11 }];
  ws1["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 11 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 11 } }];
  calEstiloHoja(ws1, { titleRow: 0, subRow: 1, headRow: 3, totalRow: s1.length - nTot, numCols: [6, 7, 8, 9], cols: ["c", "c", "c", "l", "c", "l", "r", "r", "r", "r", "c", "c"] });
  XLSX.utils.book_append_sheet(wb, ws1, "Calendario de pagos");

  // Hoja 2: resumen por instrumento y moneda.
  const porT = {};
  filas.filter(f => !f.cobrado).forEach(f => { const k = f.t + "|" + f.mon; const x = porT[k] || (porT[k] = { t: f.t, nombre: f.nombre, mon: f.mon, vn: 0, interes: 0, amort: 0, ult: f.fecha, cli: new Set() }); x.interes += f.interes; x.amort += f.amort; x.cli.add(f.cid); if (f.fecha > x.ult) x.ult = f.fecha; });
  const s2 = [["Resumen por Instrumento"], [], ["Ticker", "Instrumento", "Clientes", "Intereses", "Amortización", "Total", "Último pago", "Moneda"]];
  Object.values(porT).sort((a, b) => a.t.localeCompare(b.t)).forEach(x => s2.push([x.t, x.nombre, x.cli.size, n2(x.interes), n2(x.amort), n2(x.interes + x.amort), fmtFecha(x.ult), x.mon]));
  s2.push([]);
  mons.filter(m => tot[m]).forEach(m => s2.push(["TOTAL " + m, "", "", n2(tot[m].interes), n2(tot[m].amort), n2(tot[m].total), "", m]));
  const ws2 = XLSX.utils.aoa_to_sheet(s2);
  ws2["!cols"] = [{ wch: 10 }, { wch: 36 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 13 }, { wch: 9 }];
  ws2["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }];
  calEstiloHoja(ws2, { titleRow: 0, subRow: -1, headRow: 2, totalRow: s2.length - mons.filter(m => tot[m]).length, numCols: [3, 4, 5], cols: ["c", "l", "c", "r", "r", "r", "c", "c"] });
  XLSX.utils.book_append_sheet(wb, ws2, "Resumen por instrumento");

  // Hoja 3: totales por mes y moneda.
  const porM = {};
  filas.filter(f => !f.cobrado).forEach(f => { const k = f.fecha.slice(0, 7) + "|" + f.mon; const x = porM[k] || (porM[k] = { k: f.fecha.slice(0, 7), mon: f.mon, interes: 0, amort: 0 }); x.interes += f.interes; x.amort += f.amort; });
  const s3 = [["Pagos por Mes"], [], ["Mes", "Intereses", "Amortización", "Total", "Moneda"]];
  Object.values(porM).sort((a, b) => a.k.localeCompare(b.k) || a.mon.localeCompare(b.mon)).forEach(x => s3.push([`${MESES[+x.k.slice(5) - 1]} ${x.k.slice(0, 4)}`, n2(x.interes), n2(x.amort), n2(x.interes + x.amort), x.mon]));
  s3.push([]);
  mons.filter(m => tot[m]).forEach(m => s3.push(["TOTAL " + m, n2(tot[m].interes), n2(tot[m].amort), n2(tot[m].total), m]));
  const ws3 = XLSX.utils.aoa_to_sheet(s3);
  ws3["!cols"] = [{ wch: 20 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 9 }];
  ws3["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 4 } }];
  calEstiloHoja(ws3, { titleRow: 0, subRow: -1, headRow: 2, totalRow: s3.length - mons.filter(m => tot[m]).length, numCols: [1, 2, 3], cols: ["l", "r", "r", "r", "c"] });
  XLSX.utils.book_append_sheet(wb, ws3, "Pagos por mes");

  XLSX.writeFile(wb, calArchivo() + ".xlsx");
}

function calExportarPDF() {
  const { filas, mons, tot, totCob } = calDatosDescarga();
  if (!filas.length) { alert("No hay pagos para descargar con estos filtros"); return; }
  if (!(window.jspdf && window.jspdf.jsPDF)) { alert("No se pudo generar el PDF"); return; }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" });
  try { doc.addImage(EQ_LOGO_PDF, "PNG", 40, 26, 4.24 * 26, 26); } catch (e) { /* sin logo */ }
  doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.setTextColor(15, 23, 42);
  doc.text("Calendario de Pagos", 40, 80);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); doc.setTextColor(100, 116, 139);
  doc.text(`Fecha: ${new Date().toLocaleDateString("es-AR")}   ·   ${calDescripcion()}`, 40, 96);
  const body = filas.map(f => [f.cobrado ? `${fmtFecha(f.fecha)}\n${f.confirmar ? "pagó, a confirmar" : "cobrado"}` : `${fmtFecha(f.fecha)}\ncorte ${fmtFecha(fechaCorte(f.fecha))}`, `${f.cid} ${f.cnombre}`, f.t, f.nombre, f.vn == null ? "—" : fmtMoney(f.vn, 0), f.interes ? calNum(f.interes) : "—", f.amort ? calNum(f.amort) : "—", calNum(f.total), f.mon]);
  doc.autoTable({
    startY: 110,
    head: [["Fecha de pago y corte", "Comitente", "Ticker", "Instrumento", "VN", "Interés", "Amortización", "Total", "Mon."]],
    body,
    foot: mons.flatMap(m => [...(tot[m] ? [[`Total por cobrar ${m}`, "", "", "", "", calNum(tot[m].interes), calNum(tot[m].amort), calNum(tot[m].total), m]] : []), ...(totCob[m] ? [[`Total cobrado ${m}`, "", "", "", "", "—", "—", calNum(totCob[m].total), m]] : [])]),
    styles: { fontSize: 8, cellPadding: 3, lineColor: [226, 232, 240], lineWidth: 0.4 },
    headStyles: { fillColor: [14, 56, 82], textColor: 255, fontStyle: "bold" },
    footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "center" } },
    margin: { left: 40, right: 40 },
    showFoot: "lastPage",
  });
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120, 130, 150); doc.text(`Equanima Securities · Por cobrar: montos teóricos del cronograma sobre el VN en cartera · Cobrado: lo acreditado por Gallo · Página ${i} de ${paginas}`, 40, doc.internal.pageSize.getHeight() - 18); }
  doc.save(calArchivo() + ".pdf");
}
