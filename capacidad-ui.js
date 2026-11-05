// Capacidad de cauciones: pantalla de la ALyC con cada cuenta que debe plata en su cuenta corriente (caución tomadora): cuánto debe, cuánto vale
// la cartera, cuánto cuenta como garantía (valor x aforo), el margen que queda y el apalancamiento (caución / patrimonio neto).
// Los números salen de /api/capacidad (ver capacidad.js), con precios de mercado al momento.
const CAP = { datos: null, cargando: false, error: null, q: "", orden: "apalancamiento", abierto: null, ult: 0 };

const capEsc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const capM = v => (v < 0 ? "-" : "") + "$ " + fmtMoney(Math.abs(v), 0);
const capX = v => (v == null ? "—" : fmtMoney(v, 2) + "x");
// Rojo si la garantía no alcanza (margen negativo) o la cuenta debe más de lo que tiene; ámbar si ya usó más de 3/4 de la capacidad.
const capClase = c => (c.margen < 0 || c.apalancamiento == null || c.apalancamiento >= 1 ? "neg" : c.uso != null && c.uso >= 0.75 ? "cap-amb" : "pos");

async function capCargar(forzar) {
  if (CAP.cargando || !sesion || !sesion.token) return;
  if (!forzar && CAP.datos && Date.now() - CAP.ult < 15000) return;
  CAP.cargando = true;
  try {
    const r = await fetch("/api/capacidad", { headers: { Authorization: "Bearer " + sesion.token } });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || "sin respuesta");
    CAP.datos = j; CAP.error = null; CAP.ult = Date.now();
  } catch (e) { CAP.error = e.message; }
  CAP.cargando = false;
  if (vistaActual === "capacidad") capPintar();
}

function renderCapacidad() {
  const el = document.getElementById("view-capacidad");
  if (!CAP.datos) el.innerHTML = `<div class="mk-cab"><div><span class="mk-sup">PANEL ALYC</span><h1>Capacidad de cauciones</h1></div></div><p class="muted">Cargando…</p>`;
  else capPintar();
  capCargar(false);
}

function capFiltrar(txt) { CAP.q = txt; capPintar(true); }
function capOrdenar(k) { CAP.orden = k; capPintar(); }
function capAbrir(id) { CAP.abierto = CAP.abierto === id ? null : id; capPintar(); }

function capPintar(conFoco) {
  const el = document.getElementById("view-capacidad");
  if (!el) return;
  if (CAP.error && !CAP.datos) { el.innerHTML = `<div class="mk-cab"><div><span class="mk-sup">PANEL ALYC</span><h1>Capacidad de cauciones</h1></div></div><p class="neg">No se pudo cargar: ${capEsc(CAP.error)}</p>`; return; }
  const d = CAP.datos, t = d.total;
  const q = bNorm(CAP.q).trim();
  const orden = { apalancamiento: c => -(c.apalancamiento == null ? 1e9 : c.apalancamiento), caucion: c => -c.caucion, margen: c => c.margen, uso: c => -(c.uso == null ? 1e9 : c.uso), nombre: c => bNorm(c.nombre) }[CAP.orden];
  const lista = d.clientes.filter(c => !q || bNorm(c.id + " " + c.nombre + " " + c.productor).includes(q)).sort((a, b) => (orden(a) < orden(b) ? -1 : orden(a) > orden(b) ? 1 : 0));
  const hora = new Date(d.ts).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  const th = (k, n, cls) => `<th class="${cls === undefined ? "n" : cls} clic" onclick="capOrdenar('${k}')" title="Ordenar">${n}${CAP.orden === k ? " ▾" : ""}</th>`;
  const asterisco = '<span title="Sin aforo cargado para esta especie: se usa el 85% por defecto. Se corrige en aforos.json." style="color:var(--amber,#e0a030)"> *</span>';
  const filas = lista.map(c => {
    const cl = capClase(c), ab = CAP.abierto === c.id;
    let det = "";
    if (ab) {
      const rows = c.tenencias.map(x => `<tr><td><b>${capEsc(x.t)}</b> <span class="muted" style="font-size:11px">${capEsc(x.n)}</span></td><td class="n">${fmtMoney(x.cantidad, 0)}</td><td class="n">$ ${fmtMoney(x.precio, 2)}</td><td class="n">${capM(x.importe)}</td><td class="n">${fmtMoney(x.aforo * 100, 0)}%${x.aforoDe === "defecto" ? asterisco : ""}</td><td class="n">${capM(x.capacidad)}</td></tr>`).join("");
      const dd = c.deuda, partes = [];
      if (dd.pesos) partes.push("pesos " + capM(dd.pesos));
      if (dd.usdMep) partes.push("USD MEP " + capM(dd.usdMep));
      if (dd.usdCable) partes.push("USD cable " + capM(dd.usdCable));
      det = `<tr><td colspan="9" style="background:var(--bg-card2);padding:12px 16px">
        <div class="muted" style="font-size:12px;margin-bottom:8px">Deuda en cuenta corriente: ${partes.join(" · ")}. Patrimonio neto ${capM(c.patrimonio)}.</div>
        <div class="table-wrap"><table><thead><tr><th>Especie</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Importe</th><th class="n">Aforo</th><th class="n">Capacidad</th></tr></thead><tbody>${rows}</tbody>
        <tfoot><tr><td colspan="3"><b>Total</b></td><td class="n"><b>${capM(c.valor)}</b></td><td></td><td class="n"><b>${capM(c.capacidad)}</b></td></tr></tfoot></table></div></td></tr>`;
    }
    return `<tr class="clic" onclick="capAbrir('${capEsc(c.id)}')"><td>${capEsc(c.id)}</td><td>${capEsc(titulo(c.nombre))}${c.sinAforo ? asterisco : ""}</td>
      <td class="n">${capM(-c.caucion)}</td><td class="n">${capM(c.valor)}</td><td class="n">${capM(c.capacidad)}</td><td class="n ${c.margen < 0 ? "neg" : ""}">${capM(c.margen)}</td>
      <td class="n"><b class="${cl}">${capX(c.apalancamiento)}</b></td><td class="n">${c.uso == null ? "—" : fmtMoney(c.uso * 100, 0) + "%"}</td><td class="n">${capM(c.patrimonio)}</td></tr>${det}`;
  }).join("");
  const kpi = (n, v, cls) => `<div class="stat-card"><span class="stat-label">${n}</span><span class="stat-value ${cls || ""}">${v}</span></div>`;
  el.innerHTML = `
    <div class="mk-cab"><div><span class="mk-sup">PANEL ALYC</span><h1>Capacidad de cauciones</h1>
      <p class="muted" style="margin:0;font-size:13px">Cuentas que deben plata en su cuenta corriente (caución tomadora), con precios de mercado a las ${hora} (se renuevan solos).</p></div></div>
    <div class="stats-row">
      ${kpi("Cuentas con caución", t.clientes)}${kpi("Caución total", capM(t.caucion))}${kpi("Patrimonio neto", capM(t.patrimonio))}
      ${kpi("Capacidad aforada", capM(t.capacidad))}${kpi("Margen disponible", capM(t.margen), t.margen < 0 ? "neg" : "pos")}${kpi("Apalancamiento", capX(t.apalancamiento))}
    </div>
    <div class="panel">
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
        <input type="search" id="capBuscar" placeholder="Buscar cliente, número o productor" value="${capEsc(CAP.q)}" oninput="capFiltrar(this.value)" style="min-width:260px;padding:8px 12px;font:inherit;font-size:13px;background:var(--bg-card2);color:var(--text);border:1px solid var(--border);border-radius:var(--r)">
        <span class="muted" style="font-size:12px">${lista.length} de ${d.clientes.length} cuentas · tocá una fila para ver las especies</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Comitente</th>${th("nombre", "Cuenta", "")}${th("caucion", "Monto caución")}<th class="n">Valorizada</th><th class="n">Valorizada aforada</th>${th("margen", "Margen")}${th("apalancamiento", "Apalancamiento")}${th("uso", "Uso de capacidad")}<th class="n">Patrimonio neto</th></tr></thead>
        <tbody>${filas || '<tr><td colspan="9" class="muted">Ninguna cuenta coincide.</td></tr>'}</tbody>
      </table></div>
      <p class="muted" style="font-size:12px;margin-top:12px"><b>Apalancamiento</b> = caución / patrimonio neto (cartera menos caución). <b>Margen</b> = valorizada aforada menos caución. <b>Uso de capacidad</b> = caución / valorizada aforada. La caución es lo que la cuenta debe hoy en su cuenta corriente de Gallo. Los aforos salen de la planilla del 30/10 (aforos.json); lo marcado con * usa 85% por no tener aforo cargado.</p>
    </div>`;
  if (conFoco) { const i = document.getElementById("capBuscar"); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
}
setInterval(() => { if (typeof vistaActual !== "undefined" && vistaActual === "capacidad" && !document.hidden) capCargar(true); }, 20000);
