// Panel ALyC > Mails a clientes: redactar con IA, previsualizar, probar y enviar. Ver mails.js (servidor).

const ML = {
  estado: null, dest: null, managers: [], grupos: [],
  sel: new Set(), indiv: new Set(), gsel: new Set(), busca: "", res: [], gnombre: "",
  asunto: "", titulo: "", segmento: "", cuerpo: "", botonTexto: "", botonUrl: "", instr: "", adj: [], bajas: [], bajaMail: "",
  redactando: false, msg: "", msgOk: true, prueba: "", envios: [], det: null, detData: null, confirmando: false, vistaTimer: null, pollTimer: null,
};
const ML_SEGMENTOS = ["Empresas", "Financiamiento PyME", "Banca Privada", "Institucionales"];
const mlAuth = () => ({ Authorization: "Bearer " + sesion.token, "Content-Type": "application/json" });
const mlEsc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const mlNorm = s => String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

async function mlApi(ruta, cuerpo, metodo) {
  const r = await fetch("/api/mails/" + ruta, cuerpo === undefined && !metodo ? { headers: mlAuth() } : { method: metodo || "POST", headers: mlAuth(), body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  return r.json();
}

// Los campos del mail tal como los espera el servidor.
const mlMail = () => ({ asunto: ML.asunto, titulo: ML.titulo, segmento: ML.segmento, cuerpo: ML.cuerpo, botonTexto: ML.botonTexto, botonUrl: ML.botonUrl });
const ML_ADJ_MAX = 3, ML_ADJ_BYTES = 5 * 1024 * 1024, ML_ADJ_EXT = ["pdf", "png", "jpg", "jpeg", "csv", "xlsx", "xls", "docx", "doc"];
const mlTam = n => n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
const mlAdjuntos = () => ML.adj.map(a => ({ nombre: a.nombre, datos: a.datos }));
const mlHayFiltro = () => ML.sel.size || ML.indiv.size || ML.gsel.size;
const mlMailsDeGrupos = () => { const s = new Set(); ML.grupos.filter(g => ML.gsel.has(g.id)).forEach(g => g.emails.forEach(e => s.add(e))); return s; };

// Destinatarios: la unión de los managers, los grupos y los clientes elegidos a mano (nada elegido = todos).
// Siempre sin los dados de baja ni los mails inválidos.
function mlLista() {
  const base = (ML.dest || []).filter(d => d.valido && !d.baja);
  if (!mlHayFiltro()) return base;
  const delGrupo = mlMailsDeGrupos();
  return base.filter(d => d.managers.some(m => ML.sel.has(m)) || ML.indiv.has(d.email) || delGrupo.has(d.email));
}

async function renderMails() {
  const el = document.getElementById("view-mails");
  if (!ML.estado) {
    el.innerHTML = `<div class="mk-cab"><div><span class="mk-sup">PANEL ALYC</span><h1>Mails a clientes</h1></div></div><p class="mk-vacio">Cargando…</p>`;
    try {
      const [e, d, g, b] = await Promise.all([mlApi("estado"), mlApi("destinatarios"), mlApi("grupos"), mlApi("bajas")]);
      if (!e.ok || !d.ok) throw new Error(e.error || d.error);
      ML.estado = e; ML.dest = d.destinatarios; ML.managers = d.managers; ML.grupos = g.ok ? g.grupos : []; ML.bajas = b.ok ? b.bajas : [];
      mlEnvios();
    } catch (err) { el.innerHTML += `<p class="mk-vacio">No se pudo cargar: ${mlEsc(err.message)}</p>`; return; }
  }
  mlPintar();
}

// Resultados del buscador: por nombre, mail, número de cuenta o manager.
function mlBuscarLista() {
  const q = mlNorm(ML.busca).trim();
  if (q.length < 2) return [];
  const mgr = Object.fromEntries(ML.managers.map(m => [m.codigo, mlNorm(m.nombre)]));
  const partes = q.split(/\s+/);
  return (ML.dest || []).filter(d => d.valido && !d.baja).filter(d => {
    const pajar = mlNorm(d.nombre + " " + d.email + " " + d.cuentas.join(" ") + " " + d.managers.map(m => mgr[m] || "").join(" "));
    return partes.every(p => pajar.includes(p));
  });
}

function mlHtmlResultados() {
  if (mlNorm(ML.busca).trim().length < 2) return `<p class="mk-nota" style="margin:8px 0 0">Buscá por nombre, mail, número de cuenta o manager. Tildá los que quieras y guardalos como grupo.</p>`;
  const todos = mlBuscarLista(); ML.res = todos.slice(0, 40);
  if (!todos.length) return `<p class="mk-nota" style="margin:8px 0 0">No hay clientes con esa búsqueda.</p>`;
  const todosElegidos = todos.every(d => ML.indiv.has(d.email));
  return `<div class="mk-pills" style="margin:8px 0 0"><button onclick="mlElegirResultados(${todosElegidos ? "false" : "true"})">${todosElegidos ? "Quitar" : "Elegir"} los ${todos.length} resultados</button><span class="mk-nota">${todos.length > 40 ? "Se muestran 40: afinó la búsqueda para ver el resto." : ""}</span></div>
    <div class="ml-res">${ML.res.map((d, i) => `<label class="ml-fila"><input type="checkbox" ${ML.indiv.has(d.email) ? "checked" : ""} onchange="mlIndiv(${i}, this.checked)"><span class="ml-n">${mlEsc(d.nombre || "(sin nombre)")}</span><span class="mk-nota">${mlEsc(d.email)} · cta ${mlEsc(d.cuentas.slice(0, 3).join(", "))}${d.cuentas.length > 3 ? "…" : ""}</span><button class="ml-baja" title="Sacarlo de la lista de difusión: no recibe más mails" onclick="event.preventDefault(); mlBaja(${i})">Sacar de la lista</button></label>`).join("")}</div>`;
}

function mlPintar() {
  const el = document.getElementById("view-mails");
  const y = window.scrollY;
  const e = ML.estado, lista = mlLista();
  const puede = e.smtp;
  const cuentas = lista.reduce((a, d) => a + d.cuentas.length, 0);
  el.innerHTML = `
    <div class="mk-cab">
      <div><span class="mk-sup">PANEL ALYC</span><h1>Mails a clientes</h1><span class="mk-sub">Redactá con IA, mirá cómo queda, probalo en tu mail y enviá a los clientes de Equanima.</span></div>
    </div>
    ${e.faltan.length ? `<div class="mk-card" style="border-color:var(--accent)"><h3>FALTA CONFIGURAR</h3><p class="mk-nota" style="font-size:13px;margin:0">Cargá en el archivo <b>.env</b> de este servidor: ${e.faltan.map(mlEsc).join("; ")}. Después reiniciá el servidor. ${e.smtp ? "" : "Hasta entonces no se puede enviar, ni siquiera de prueba."}</p></div>` : ""}
    <div class="ml-grid">
      <div>
        <section class="mk-card">
          <h3>1 · QUÉ QUERÉS COMUNICAR</h3>
          <textarea id="mlInstr" rows="3" placeholder="Ej.: Avisar que el lunes es feriado, que no hay operatoria y que se retoma el martes." oninput="ML.instr=this.value">${mlEsc(ML.instr)}</textarea>
          <div class="mk-pills" style="margin:10px 0 0">
            <button class="on" onclick="mlRedactar()" ${ML.redactando || !e.ia ? "disabled" : ""}>${ML.redactando ? "Redactando…" : (ML.cuerpo ? "Mejorar con IA" : "Redactar con IA")}</button>
            ${e.ia ? "" : `<span class="mk-nota">Sin la clave de IA podés escribir el mail a mano.</span>`}
          </div>
          <p class="mk-nota" style="margin:8px 0 0">La IA sigue la guía de piezas de Equanima: voz de Securities, sin recomendaciones ni datos inventados. Lo que no le contás queda como TBD para que lo completes.</p>
        </section>
        <section class="mk-card">
          <h3>2 · EL MAIL</h3>
          <input id="mlAsunto" type="text" style="width:100%;margin-bottom:10px" placeholder="Asunto (lo que se ve en la bandeja)" maxlength="120" value="${mlEsc(ML.asunto)}" oninput="ML.asunto=this.value; mlVista()">
          <div class="ml-dos">
            <input id="mlTitulo" type="text" placeholder="Título dentro del mail (si lo dejás vacío, el asunto)" maxlength="100" value="${mlEsc(ML.titulo)}" oninput="ML.titulo=this.value; mlVista()">
            <select id="mlSegmento" onchange="ML.segmento=this.value; mlVista()"><option value="">Sin segmento (comunicación regular)</option>${ML_SEGMENTOS.map(s => `<option ${ML.segmento === s ? "selected" : ""}>${s}</option>`).join("")}</select>
          </div>
          <textarea id="mlCuerpo" rows="11" placeholder="Escribí el texto. Separá los párrafos con una línea en blanco. No hace falta el saludo ni la firma: se agregan solos." oninput="ML.cuerpo=this.value; mlVista()">${mlEsc(ML.cuerpo)}</textarea>
          <p class="mk-nota">Para una lista, empezá cada línea con "- ". Para resaltar una frase clave, ponela entre **dos asteriscos**.</p>
          <div class="ml-dos" style="margin-top:10px">
            <input id="mlBotonTexto" type="text" placeholder="Botón (opcional): texto, ej. Coordinar una reunión" maxlength="60" value="${mlEsc(ML.botonTexto)}" oninput="ML.botonTexto=this.value; mlVista()">
            <input id="mlBotonUrl" type="text" placeholder="Link del botón (vacío: mail de Equanima)" value="${mlEsc(ML.botonUrl)}" oninput="ML.botonUrl=this.value; mlVista()">
          </div>
          <div class="ml-adj">
            <label class="ml-adj-btn">Adjuntar archivos<input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.csv,.xlsx,.xls,.docx,.doc" onchange="mlAdjuntar(this.files)" ${ML.adj.length >= ML_ADJ_MAX ? "disabled" : ""}></label>
            <span class="mk-nota">Hasta ${ML_ADJ_MAX} archivos y 5 MB en total (PDF, imágenes, Excel, Word, CSV). Cada cliente recibe su copia.</span>
            ${ML.adj.map((a, i) => `<span class="ml-adj-it">${mlEsc(a.nombre)} <span class="mk-nota">${mlTam(a.tam)}</span><button class="ml-x" title="Quitar" onclick="mlQuitarAdjunto(${i})">×</button></span>`).join("")}
          </div>
          <p class="mk-nota">Se agrega solo: saludo ("Hola, Nombre:" cuando se conoce el nombre), firma, pie legal de Equanima Securities y la opción de baja.</p>
        </section>
        <section class="mk-card">
          <h3>3 · A QUIÉN</h3>
          <div class="ml-mgrs">
            <label class="ml-chk"><input type="checkbox" ${mlHayFiltro() ? "" : "checked"} onchange="mlTodos()"> <b>Todos los clientes</b></label>
            ${ML.managers.map(m => { const n = (ML.dest || []).filter(d => d.valido && !d.baja && d.managers.includes(m.codigo)).length; return `<label class="ml-chk"><input type="checkbox" ${ML.sel.has(m.codigo) ? "checked" : ""} onchange="mlManager('${mlEsc(m.codigo)}', this.checked)"> ${mlEsc(m.nombre)} <span class="mk-nota">${n}</span></label>`; }).join("")}
          </div>
          ${ML.grupos.length ? `<h4 class="ml-sub">MIS GRUPOS</h4><div class="ml-mgrs">${ML.grupos.map(g => `<label class="ml-chk"><input type="checkbox" ${ML.gsel.has(g.id) ? "checked" : ""} onchange="mlGrupo('${mlEsc(g.id)}', this.checked)"> ${mlEsc(g.nombre)} <span class="mk-nota">${g.emails.length}</span><button class="ml-x" title="Borrar el grupo" onclick="event.preventDefault(); mlBorrarGrupo('${mlEsc(g.id)}')">×</button></label>`).join("")}</div>` : ""}
          <h4 class="ml-sub">BUSCAR CLIENTES</h4>
          <input id="mlBusca" type="search" style="width:100%" placeholder="Nombre, mail, número de cuenta o manager" value="${mlEsc(ML.busca)}" oninput="mlBuscar(this.value)" autocomplete="off">
          <div id="mlRes">${mlHtmlResultados()}</div>
          <p style="margin:14px 0 0;font-size:15px"><b>${lista.length}</b> mails distintos <span class="mk-nota">· ${cuentas} cuentas${ML.indiv.size ? ` · ${ML.indiv.size} elegidos a mano` : ""}${e.destinatarios.bajas ? ` · ${e.destinatarios.bajas} dados de baja excluidos` : ""}${e.destinatarios.invalidos ? ` · ${e.destinatarios.invalidos} mails inválidos excluidos` : ""}</span></p>
          ${mlHayFiltro() ? `<div class="mk-pills" style="margin:10px 0 0">
            <input id="mlGrupoNombre" type="text" placeholder="Nombre del grupo" maxlength="60" value="${mlEsc(ML.gnombre)}" oninput="ML.gnombre=this.value" style="min-width:200px">
            <button onclick="mlGuardarGrupo()" ${lista.length ? "" : "disabled"}>Guardar estos ${lista.length} como grupo</button>
            <button onclick="mlTodos()">Limpiar selección</button>
          </div>` : ""}
        </section>
        <section class="mk-card">
          <h3>LISTA DE BAJA <span class="mk-nota">· ${ML.bajas.length} ${ML.bajas.length === 1 ? "persona" : "personas"} fuera de la difusión</span></h3>
          <p class="mk-nota" style="margin:0 0 10px">Quien está acá no recibe ningún mail, aunque esté en un manager o en un grupo. Para sacar a un cliente, buscalo arriba y tocá "Sacar de la lista". Si alguien responde BAJA a un mail, cargalo acá.</p>
          <div class="mk-pills" style="margin:0 0 10px">
            <input id="mlBajaMail" type="email" placeholder="Mail a dar de baja" value="${mlEsc(ML.bajaMail)}" oninput="ML.bajaMail=this.value" onkeydown="if(event.key==='Enter')mlBajaManual()" style="min-width:250px">
            <button onclick="mlBajaManual()">Sacar de la lista</button>
          </div>
          ${ML.bajas.length ? `<div class="ml-res">${ML.bajas.map((b, i) => `<div class="ml-fila"><span class="ml-n">${mlEsc(b.nombre || "(no es cliente)")}</span><span class="mk-nota">${mlEsc(b.email)}</span><button class="ml-baja" onclick="mlReactivar(${i})">Volver a incluir</button></div>`).join("")}</div>` : `<p class="mk-nota" style="margin:0">Nadie dado de baja por ahora.</p>`}
        </section>
        <section class="mk-card" id="mlPaso4">
          <h3>4 · PROBAR Y ENVIAR</h3>
          ${ML.msg ? `<p class="${ML.msgOk ? "pos" : "neg"}" style="margin:0 0 10px;font-size:13px">${mlEsc(ML.msg)}</p>` : ""}
          <div class="mk-pills" style="margin-bottom:6px">
            <input id="mlPrueba" type="email" placeholder="Tu mail para la prueba" value="${mlEsc(ML.prueba)}" oninput="ML.prueba=this.value" style="min-width:250px">
            <button onclick="mlProbar()" ${puede ? "" : "disabled"}>Enviar prueba</button>
          </div>
          <p class="mk-nota" style="margin:0 0 14px">La prueba sale solo a esa dirección, marcada [PRUEBA].</p>
          ${ML.confirmando ? `
            <div class="ml-confirma">
              <p style="margin:0 0 8px;font-size:14px">Vas a enviar <b>"${mlEsc(ML.asunto)}"</b>${ML.adj.length ? ` con ${ML.adj.length} adjunto${ML.adj.length > 1 ? "s" : ""}` : ""} a <b>${lista.length}</b> mails distintos. No se puede deshacer. Escribí la cantidad para confirmar:</p>
              <div class="mk-pills" style="margin:0">
                <input id="mlConfirmar" type="text" inputmode="numeric" placeholder="${lista.length}" style="width:110px">
                <button class="on" onclick="mlEnviar()">Confirmar y enviar</button>
                <button onclick="ML.confirmando=false; mlPintar()">Cancelar</button>
              </div>
            </div>` : `
            <button id="mlBtnEnviar" class="btn-primary" onclick="mlPedirConfirmacion()" ${mlPuedeEnviar() ? "" : "disabled"}>Enviar a ${lista.length} destinatarios…</button>
            ${!e.masivo ? `<p class="mk-nota" style="margin:8px 0 0">El envío a varios está apagado: se habilita con <b>MAIL_ENVIO_MASIVO=1</b> en el .env, cuando cumplimiento lo haya aprobado.</p>` : ""}
            <p id="mlNotaCurso" class="mk-nota" style="margin:8px 0 0">${mlNotaCurso()}</p>`}
        </section>
        <div id="mlEnviosBox">${mlHtmlEnvios()}</div>
      </div>
      <div class="ml-vista"><section class="mk-card" style="position:sticky;top:12px"><h3>ASÍ LO VA A VER EL CLIENTE</h3><iframe id="mlFrame" title="Vista previa del mail" sandbox="" style="width:100%;height:720px;border:1px solid var(--border);background:#edf1f4"></iframe></section></div>
    </div>`;
  window.scrollTo(0, y);
  mlVista(true);
}

function mlVista(ya) {
  clearTimeout(ML.vistaTimer);
  ML.vistaTimer = setTimeout(async () => {
    const f = document.getElementById("mlFrame"); if (!f) return;
    try {
      const m = mlMail(); if (!m.cuerpo) m.cuerpo = "El texto del mail va a aparecer acá.";
      if (!m.asunto && !m.titulo) m.titulo = "El título del mail";
      const j = await mlApi("vista", m); if (j.ok) f.srcdoc = j.html;
    } catch (e) { /* sin vista */ }
  }, ya ? 0 : 450);
}

// Lee los archivos elegidos y los guarda en base64; se mandan con la prueba y con el envío.
async function mlAdjuntar(files) {
  const leer = f => new Promise((ok, mal) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => mal(new Error("No se pudo leer " + f.name)); r.readAsDataURL(f); });
  ML.msg = "";
  for (const f of files) {
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    const total = ML.adj.reduce((s, a) => s + a.tam, 0) + f.size;
    if (ML.adj.length >= ML_ADJ_MAX) { ML.msg = "Ya hay " + ML_ADJ_MAX + " archivos adjuntos."; ML.msgOk = false; break; }
    if (!ML_ADJ_EXT.includes(ext)) { ML.msg = `"${f.name}" no se puede adjuntar (tipos: ${ML_ADJ_EXT.join(", ")}).`; ML.msgOk = false; continue; }
    if (total > ML_ADJ_BYTES) { ML.msg = `Con "${f.name}" los adjuntos pasan los 5 MB.`; ML.msgOk = false; continue; }
    try { ML.adj.push({ nombre: f.name, tam: f.size, datos: await leer(f) }); } catch (e) { ML.msg = e.message; ML.msgOk = false; }
  }
  mlPintar();
}
function mlQuitarAdjunto(i) { ML.adj.splice(i, 1); mlPintar(); }

// Baja = sacar el mail de toda difusión (queda en mercado/mails-baja.json y se excluye en cada envío). Es reversible.
async function mlCambiarBaja(email, quitar) {
  const j = await mlApi("baja", { email, quitar: !!quitar });
  if (!j.ok) throw new Error(j.error || "No se pudo actualizar la lista de baja");
  const d = (ML.dest || []).find(x => x.email === email); if (d) d.baja = !quitar;
  if (!quitar) { ML.indiv.delete(email); if (!ML.bajas.some(b => b.email === email)) ML.bajas.push({ email, nombre: d ? d.nombre : "" }); }
  else ML.bajas = ML.bajas.filter(b => b.email !== email);
  ML.bajas.sort((a, b) => a.email.localeCompare(b.email));
  ML.estado.destinatarios.bajas = (ML.dest || []).filter(x => x.baja).length;
}
async function mlBaja(i) {
  const d = ML.res[i]; if (!d) return;
  if (!confirm(`¿Sacar a ${d.nombre || d.email} (${d.email}) de la lista de difusión? No va a recibir más mails de Equanima desde esta página. Después lo podés volver a incluir.`)) return;
  try { await mlCambiarBaja(d.email, false); ML.msg = `${d.email} fuera de la lista de difusión.`; ML.msgOk = true; } catch (e) { ML.msg = e.message; ML.msgOk = false; }
  mlPintar();
}
async function mlBajaManual() {
  const email = ML.bajaMail.trim().toLowerCase(); if (!email) return;
  try { await mlCambiarBaja(email, false); ML.bajaMail = ""; ML.msg = `${email} fuera de la lista de difusión.`; ML.msgOk = true; } catch (e) { ML.msg = e.message; ML.msgOk = false; }
  mlPintar();
}
async function mlReactivar(i) {
  const b = ML.bajas[i]; if (!b) return;
  try { await mlCambiarBaja(b.email, true); ML.msg = `${b.email} vuelve a estar en la difusión.`; ML.msgOk = true; } catch (e) { ML.msg = e.message; ML.msgOk = false; }
  mlPintar();
}

function mlTodos() { ML.sel.clear(); ML.indiv.clear(); ML.gsel.clear(); mlPintar(); }
function mlManager(cod, on) { if (on) ML.sel.add(cod); else ML.sel.delete(cod); mlPintar(); }
function mlGrupo(id, on) { if (on) ML.gsel.add(id); else ML.gsel.delete(id); mlPintar(); }

// El buscador solo repinta sus resultados, así no se pierde el foco mientras se escribe.
function mlBuscar(v) { ML.busca = v; const r = document.getElementById("mlRes"); if (r) r.innerHTML = mlHtmlResultados(); }
function mlIndiv(i, on) { const d = ML.res[i]; if (!d) return; if (on) ML.indiv.add(d.email); else ML.indiv.delete(d.email); mlPintar(); }
function mlElegirResultados(on) { mlBuscarLista().forEach(d => { if (on) ML.indiv.add(d.email); else ML.indiv.delete(d.email); }); mlPintar(); }

async function mlGuardarGrupo() {
  const emails = mlLista().map(d => d.email);
  try {
    const j = await mlApi("grupos", { nombre: ML.gnombre, emails });
    if (j.ok) {
      ML.grupos = j.grupos; ML.sel.clear(); ML.indiv.clear(); ML.gsel = new Set([j.grupo.id]); ML.gnombre = "";
      ML.msg = `Grupo "${j.grupo.nombre}" guardado con ${j.grupo.emails.length} mails. Ya lo podés elegir cuando quieras.`; ML.msgOk = true;
    } else { ML.msg = j.error; ML.msgOk = false; }
  } catch (e) { ML.msg = "No se pudo guardar el grupo: " + e.message; ML.msgOk = false; }
  mlPintar();
}

async function mlBorrarGrupo(id) {
  const g = ML.grupos.find(x => x.id === id); if (!g || !confirm(`¿Borrar el grupo "${g.nombre}"? Los clientes no se tocan, solo la lista.`)) return;
  try {
    const j = await mlApi("grupos/" + encodeURIComponent(id), undefined, "DELETE");
    if (j.ok) { ML.grupos = j.grupos; ML.gsel.delete(id); } else { ML.msg = j.error; ML.msgOk = false; }
  } catch (e) { ML.msg = "No se pudo borrar el grupo: " + e.message; ML.msgOk = false; }
  mlPintar();
}

async function mlRedactar() {
  ML.redactando = true; ML.msg = ""; mlPintar();
  try {
    const j = await mlApi("redactar", { instruccion: ML.instr, borrador: ML.cuerpo ? `Asunto: ${ML.asunto}\nTítulo: ${ML.titulo}\n\n${ML.cuerpo}` : "" });
    if (j.ok) {
      ML.asunto = j.asunto; ML.titulo = j.titulo; ML.segmento = ML_SEGMENTOS.includes(j.segmento) ? j.segmento : ""; ML.cuerpo = j.cuerpo; ML.botonTexto = j.botonTexto; ML.botonUrl = j.botonUrl;
      ML.msg = /\bTBD\b/.test(j.cuerpo + j.titulo + j.asunto) ? "Listo el borrador, pero hay datos marcados TBD que faltan: completalos antes de enviar." : "Listo el borrador. Revisalo y editá lo que haga falta antes de enviar."; ML.msgOk = true;
    } else { ML.msg = j.error; ML.msgOk = false; }
  } catch (e) { ML.msg = "No se pudo redactar: " + e.message; ML.msgOk = false; }
  ML.redactando = false; mlPintar();
}

async function mlProbar() {
  ML.msg = ""; ML.msgOk = true;
  try {
    const j = await mlApi("prueba", { ...mlMail(), adjuntos: mlAdjuntos(), a: ML.prueba });
    ML.msg = j.ok ? `Prueba enviada a ${j.enviado}. Revisá la bandeja de entrada (y el spam).` : j.error; ML.msgOk = !!j.ok;
  } catch (e) { ML.msg = "No se pudo enviar la prueba: " + e.message; ML.msgOk = false; }
  mlPintar();
}

function mlPedirConfirmacion() {
  if (!ML.asunto.trim() || !ML.cuerpo.trim()) { ML.msg = "Falta el asunto o el texto del mail."; ML.msgOk = false; mlPintar(); return; }
  if (/\bTBD\b/.test([ML.asunto, ML.titulo, ML.cuerpo, ML.botonTexto].join(" "))) { ML.msg = "El mail todavía tiene un TBD: falta completar un dato. Reemplazalo antes de enviar."; ML.msgOk = false; mlPintar(); return; }
  ML.msg = ""; ML.confirmando = true; mlPintar();
  setTimeout(() => { const i = document.getElementById("mlConfirmar"); if (i) i.focus(); }, 50);
}

async function mlEnviar() {
  const n = (document.getElementById("mlConfirmar") || {}).value;
  try {
    // Se manda la lista ya resuelta (managers, grupos y elegidos a mano), el servidor la vuelve a filtrar por bajas y validez.
    const j = await mlApi("enviar", { ...mlMail(), adjuntos: mlAdjuntos(), emails: mlHayFiltro() ? mlLista().map(d => d.email) : undefined, confirmar: Number(n) });
    if (j.ok) { ML.msg = `Envío iniciado a ${j.total} mails. Sale por tandas: podés seguir el avance abajo.`; ML.msgOk = true; ML.confirmando = false; mlPintar(); await mlEnvios(); return; }
    else { ML.msg = j.error; ML.msgOk = false; }
  } catch (e) { ML.msg = "No se pudo iniciar el envío: " + e.message; ML.msgOk = false; }
  mlPintar();
}

async function mlEnvios() {
  try { const j = await mlApi("envios"); if (j.ok) ML.envios = j.envios; } catch (e) { /* sin lista */ }
  clearTimeout(ML.pollTimer);
  if (ML.det && (!ML.detData || ML.envios.some(x => x.id === ML.det && x.estado === "enviando") || (ML.detData.enCurso))) await mlCargarDetalle();
  mlRefrescarEnvios();
  if (ML.envios.some(x => x.estado === "enviando")) ML.pollTimer = setTimeout(mlEnvios, 3000);
}

// Avance del envío: se actualiza en su lugar, sin redibujar el resto (no pisa lo que se está escribiendo).
const ML_ESTADOS = { enviando: "Enviando…", terminado: "Terminado", cortado: "Cortado", error: "Error" };
const mlFecha = ts => ts ? new Date(ts).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" }) : "";
function mlHtmlEnvios() {
  if (!ML.envios.length) return "";
  return `<section class="mk-card"><h3>HISTORIAL DE ENVÍOS</h3>
    <p class="mk-nota" style="margin:0 0 10px">Sale del registro del servidor (mercado/mails-envios.jsonl), así que se mantiene aunque recargues o se reinicie el servidor. "Recibido" quiere decir que el servidor de correo lo aceptó.</p>
    <div class="table-wrap"><table><thead><tr><th>Inicio</th><th>Asunto</th><th>Estado</th><th>Recibidos</th><th>Fallidos</th><th></th></tr></thead><tbody>${ML.envios.map(x => `<tr${ML.det === x.id ? ' class="ml-sel"' : ""}><td>${mlFecha(x.inicio)}</td><td>${mlEsc(x.asunto)}<div class="mk-nota">${mlEsc(x.por)}</div></td><td class="${x.estado === "cortado" || x.estado === "error" ? "neg" : x.estado === "terminado" ? "pos" : ""}">${ML_ESTADOS[x.estado] || x.estado}</td><td>${x.enviados} de ${x.total}</td><td class="${x.fallidos ? "neg" : ""}">${x.fallidos}</td><td><button onclick="mlVerEnvio('${mlEsc(x.id)}')">${ML.det === x.id ? "Cerrar" : "Ver detalle"}</button></td></tr>`).join("")}</tbody></table></div>
    ${ML.det ? mlHtmlDetalle() : ""}</section>`;
}

// Los que no lo recibieron: los que fallaron más los que no se llegaron a mandar. Si el envío es anterior a que se
// guardara la lista de destinatarios, los "sin enviar" se estiman contra todos los clientes de hoy (se avisa).
function mlPendientes() {
  const d = ML.detData; if (!d) return { lista: [], estimado: false };
  if (d.sinEnviar) return { lista: [...d.fallaron, ...d.sinEnviar], estimado: false };
  const ya = new Set([...d.recibieron, ...d.fallaron].map(x => x.email));
  const resto = (ML.dest || []).filter(x => x.valido && !x.baja && !ya.has(x.email)).map(x => ({ email: x.email, nombre: x.nombre }));
  return { lista: [...d.fallaron, ...resto], estimado: true };
}

function mlHtmlDetalle() {
  const d = ML.detData;
  if (!d) return `<p class="mk-nota">Cargando el detalle…</p>`;
  if (d.error) return `<p class="neg">${mlEsc(d.error)}</p>`;
  const e = d.envio, p = mlPendientes();
  const base = (ML.dest || []).filter(x => x.valido && !x.baja).length;
  const fila = (x, extra) => `<div class="ml-fila"><span class="ml-n">${mlEsc(x.nombre || "(sin nombre)")}</span><span class="mk-nota">${mlEsc(x.email)}</span>${extra ? `<span class="mk-nota">${extra}</span>` : ""}</div>`;
  const fallo = new Set(d.fallaron.map(x => x.email));
  return `<div class="ml-det">
    <h4 class="ml-sub">${mlEsc(e.asunto)} · ${mlFecha(e.inicio)}</h4>
    <p style="margin:0 0 8px;font-size:14px"><b class="pos">${d.recibieron.length}</b> lo recibieron · <b class="${d.fallaron.length ? "neg" : ""}">${d.fallaron.length}</b> fallaron${d.sinEnviar ? ` · <b class="${d.sinEnviar.length ? "neg" : ""}">${d.sinEnviar.length}</b> no se llegaron a mandar` : ""} · de ${e.total}.</p>
    ${e.estado === "cortado" ? `<p class="neg" style="margin:0 0 8px;font-size:13px">Este envío se cortó: el servidor se detuvo o se reinició en el medio, y no se retoma solo.${d.recibieron.length ? ` Último mail que salió: ${mlFecha(d.recibieron[d.recibieron.length - 1].ts)}` : ""}</p>` : ""}
    ${e.estado === "error" ? `<p class="neg" style="margin:0 0 8px;font-size:13px">El envío terminó con un error.</p>` : ""}
    ${p.estimado && p.lista.length ? `<p class="mk-nota" style="margin:0 0 8px">Este envío es de antes de que se guardara la lista de destinatarios. Los que "no lo recibieron" se calculan contra <b>todos los clientes de hoy (${base})</b>; el envío original fue a <b>${e.total}</b>.${e.total !== base ? " <b>No coinciden: revisá la lista antes de reenviar.</b>" : ""}</p>` : ""}
    <div class="mk-pills" style="margin:0 0 10px">
      ${p.lista.length && !d.enCurso ? `<button class="on" onclick="mlReenviar()">Preparar reenvío a los ${p.lista.length} que no lo recibieron</button>` : ""}
      <button onclick="mlCsvEnvio()">Descargar detalle (CSV)</button>
    </div>
    <details ${p.lista.length ? "open" : ""}><summary><b>No lo recibieron (${p.lista.length})</b></summary><div class="ml-res">${p.lista.map(x => fila(x, fallo.has(x.email) ? "Falló: " + mlEsc(d.fallaron.find(f => f.email === x.email).error) : (p.estimado ? "No figura en el registro" : "No se mandó"))).join("") || `<p class="mk-nota">Nadie.</p>`}</div></details>
    <details><summary><b>Lo recibieron (${d.recibieron.length})</b></summary><div class="ml-res">${d.recibieron.map(x => fila(x, mlFecha(x.ts))).join("") || `<p class="mk-nota">Nadie.</p>`}</div></details>
  </div>`;
}

async function mlCargarDetalle() {
  const id = ML.det; if (!id) return;
  try { const j = await mlApi("envios/" + encodeURIComponent(id)); if (ML.det === id) ML.detData = j.ok ? j : { error: j.error }; }
  catch (e) { if (ML.det === id) ML.detData = { error: "No se pudo cargar el detalle: " + e.message }; }
}
async function mlVerEnvio(id) {
  if (ML.det === id) { ML.det = null; ML.detData = null; mlRefrescarEnvios(); return; }
  ML.det = id; ML.detData = null; mlRefrescarEnvios();
  await mlCargarDetalle(); mlRefrescarEnvios();
}

// Deja elegidos a mano solo a los que no lo recibieron y, si el envío guardó el texto, lo carga en el editor.
// No envía nada: hay que pasar por la confirmación de siempre.
function mlReenviar() {
  const d = ML.detData, p = mlPendientes(); if (!d || !p.lista.length) return;
  const m = d.envio.mail;
  if (m && (ML.cuerpo.trim() || ML.asunto.trim()) && (ML.cuerpo !== m.cuerpo || ML.asunto !== m.asunto) && !confirm("Se va a reemplazar el mail que tenés en el editor por el de este envío. ¿Seguir?")) return;
  ML.sel.clear(); ML.gsel.clear(); ML.indiv = new Set(p.lista.map(x => x.email)); ML.confirmando = false;
  if (m) Object.assign(ML, { asunto: m.asunto || "", titulo: m.titulo || "", segmento: m.segmento || "", cuerpo: m.cuerpo || "", botonTexto: m.botonTexto || "", botonUrl: m.botonUrl || "" });
  const avisos = [];
  if (!m) avisos.push(`Este envío no guardó el texto: volvé a cargar el mail "${d.envio.asunto}" (podés copiarlo de la prueba que te llegó)`);
  if (d.envio.adjuntos && d.envio.adjuntos.length) avisos.push(`volvé a adjuntar: ${d.envio.adjuntos.join(", ")}`);
  ML.msg = `Listo: quedaron elegidos los ${mlLista().length} que no lo recibieron.${avisos.length ? " " + avisos.join("; ") + "." : ""} Revisá y enviá.`; ML.msgOk = !avisos.length;
  mlPintar();
  const s = document.getElementById("mlPaso4"); if (s) s.scrollIntoView({ behavior: "smooth", block: "center" });
}

function mlCsvEnvio() {
  const d = ML.detData; if (!d || d.error) return;
  const q = v => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
  const filas = [["email", "nombre", "estado", "detalle"]];
  d.recibieron.forEach(x => filas.push([x.email, x.nombre, "recibido", x.ts]));
  d.fallaron.forEach(x => filas.push([x.email, x.nombre, "falló", x.error]));
  const fallo = new Set(d.fallaron.map(x => x.email));
  mlPendientes().lista.filter(x => !fallo.has(x.email)).forEach(x => filas.push([x.email, x.nombre, mlPendientes().estimado ? "no recibido (estimado)" : "no se mandó", ""]));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + filas.map(f => f.map(q).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.download = `envio-${d.envio.inicio.slice(0, 10)}-${d.envio.id}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function mlEnCurso() { return ML.envios.find(x => x.estado === "enviando"); }
function mlPuedeEnviar() { const e = ML.estado; return !!(e && e.smtp && e.masivo && mlLista().length && !mlEnCurso()); }
function mlNotaCurso() { const t = mlEnCurso(); return t ? `Hay un envío en curso: ${t.enviados} de ${t.total} enviados${t.fallidos ? `, ${t.fallidos} fallidos` : ""}.` : ""; }
function mlRefrescarEnvios() {
  if (typeof vistaActual !== "undefined" && vistaActual !== "mails") return;
  const box = document.getElementById("mlEnviosBox");
  if (box) { // conserva qué listas estaban abiertas y su scroll
    const ab = [...box.querySelectorAll("details")].map(x => x.open), sc = [...box.querySelectorAll(".ml-res")].map(x => x.scrollTop);
    box.innerHTML = mlHtmlEnvios();
    if (ab.length) box.querySelectorAll("details").forEach((x, i) => { if (i < ab.length) x.open = ab[i]; });
    box.querySelectorAll(".ml-res").forEach((x, i) => { if (i < sc.length) x.scrollTop = sc[i]; });
  }
  const b = document.getElementById("mlBtnEnviar"); if (b) b.disabled = !mlPuedeEnviar();
  const n = document.getElementById("mlNotaCurso"); if (n) n.textContent = mlNotaCurso();
}
