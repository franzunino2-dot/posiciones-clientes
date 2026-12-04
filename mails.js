// Mails a los clientes de Equanima: redacción con IA, vista previa, envío de prueba y envío por tandas.
//
// Todo pasa por la sesión de la ALyC. Nada sale si no están cargadas las credenciales en .env, y el envío a más de
// una persona exige además MAIL_ENVIO_MASIVO=1 y que quien envía escriba la cantidad exacta de destinatarios.
//
// .env:
//   MAIL_SMTP_HOST, MAIL_SMTP_PORT (587 por defecto), MAIL_SMTP_USER, MAIL_SMTP_PASS   servidor de correo
//   MAIL_FROM            remitente, ej. Equanima Securities <info@equanimasecurities.com>
//   MAIL_REPLY_TO        opcional, a dónde llegan las respuestas
//   ANTHROPIC_API_KEY    para redactar con IA (opcional: sin clave se escribe a mano)
//   ANTHROPIC_WORKSPACE_ID  solo si la clave es de usuario (sk-ant-usr-...): el ID del espacio de trabajo (wrkspc_...)
//   Confirmaciones de operaciones (mail a un cliente para que responda OK): salen de la casilla de quien opera, no de la de difusión.
//   MAIL_CONF_FROM       remitente, ej. Francisco Zunino <fzunino@equanimasecurities.com>
//   MAIL_CONF_CC         siempre en copia (visible), ej. backoffice@equanimasecurities.com (varios separados por coma)
//   MAIL_CONF_SMTP_USER / MAIL_CONF_SMTP_PASS   credenciales de ESA casilla (contraseña de aplicación de Google); usa MAIL_SMTP_HOST/PORT
//   MAIL_CONF_ALIAS_OK=1 alternativa: la casilla de difusión ya tiene a MAIL_CONF_FROM configurada en Gmail como "Enviar como"
//   MAIL_ENVIO_MASIVO=1  habilita el envío a varios destinatarios (apagado por defecto)
//   MAIL_LOTE (20) y MAIL_PAUSA_MS (4000)   cuántos mails por tanda y la pausa entre tandas

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const express = require('express');
const nodemailer = require('nodemailer');

const DIR = path.join(__dirname, 'mercado');
const LOG = path.join(DIR, 'mails-envios.jsonl');
const BAJAS = path.join(DIR, 'mails-baja.json');
const GRUPOS = path.join(DIR, 'mails-grupos.json');
const DIFUSION = path.join(DIR, 'mails-difusion.json');
// Contactos fijos por cuenta: en las confirmaciones de operaciones de esa cuenta salen siempre con estos mails (para: se suman al destinatario,
// cc: se suman a la copia). { "<cuenta>": { nombre, para: [...], cc: [...] } }. Se edita a mano; el servidor lo lee en cada envío.
const CONTACTOS = path.join(DIR, 'mails-contactos.json');
function leerContactos() {
  let x = {};
  try { x = JSON.parse(fs.readFileSync(CONTACTOS, 'utf8')) || {}; } catch (e) { return {}; }
  const lista = v => [...new Set((Array.isArray(v) ? v : []).map(m => String(m).trim().toLowerCase()).filter(m => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m)))];
  return Object.fromEntries(Object.entries(x).map(([cuenta, c]) => [String(cuenta), { nombre: (c && c.nombre) || '', para: lista(c && c.para), cc: lista(c && c.cc) }]));
}
// Imágenes del mail (PNG de alta resolución de la marca): viajan como adjuntos en línea (cid) y en la vista previa van incrustadas.
const IMAGENES = {
  'logo-blanco': path.join(__dirname, 'mail-logo-blanco.png'),
  'delta-blanco': path.join(__dirname, 'mail-delta-blanco.png'),
  'delta': path.join(__dirname, 'mail-delta.png'),
};
// Adjuntos: los elige quien redacta y salen en todos los mails del envío. Tope bajo a propósito: cada destinatario recibe su copia.
const ADJ_MAX = 3, ADJ_BYTES = 5 * 1024 * 1024;
const ADJ_TIPOS = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword' };
const MAIL_INFO = 'info@equanimasecurities.com';
const MODELO_IA = process.env.MAIL_MODELO_IA || 'claude-sonnet-5-5';

const cfg = () => ({
  host: (process.env.MAIL_SMTP_HOST || '').trim(),
  port: Number(process.env.MAIL_SMTP_PORT || 587),
  user: (process.env.MAIL_SMTP_USER || '').trim(),
  pass: process.env.MAIL_SMTP_PASS || '',
  from: (process.env.MAIL_FROM || '').trim(),
  replyTo: (process.env.MAIL_REPLY_TO || '').trim(),
  ia: (process.env.ANTHROPIC_API_KEY || '').trim(),
  iaEspacio: (process.env.ANTHROPIC_WORKSPACE_ID || '').trim(), // solo para claves de usuario (sk-ant-usr-), que no están atadas a un espacio de trabajo
  confFrom: (process.env.MAIL_CONF_FROM || '').trim(),
  confCc: (process.env.MAIL_CONF_CC || '').split(/[,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean),
  confUser: (process.env.MAIL_CONF_SMTP_USER || '').trim(), confPass: process.env.MAIL_CONF_SMTP_PASS || '',
  confAlias: ['1', 'true', 'si'].includes(String(process.env.MAIL_CONF_ALIAS_OK || '').toLowerCase()),
  masivo: ['1', 'true', 'si'].includes(String(process.env.MAIL_ENVIO_MASIVO || '').toLowerCase()),
  lote: Math.max(1, Number(process.env.MAIL_LOTE || 20)),
  pausa: Math.max(0, Number(process.env.MAIL_PAUSA_MS || 4000)),
});
const smtpListo = c => !!(c.host && c.user && c.pass && c.from);
// Las confirmaciones solo salen si hay un remitente propio Y una forma real de enviar como ese remitente (credenciales de su casilla o el
// alias ya configurado en Gmail); si no, Gmail cambiaría el remitente por el de la casilla de difusión sin avisar.
const confListo = c => !!(c.host && c.confFrom && ((c.confUser && c.confPass) || (c.confAlias && c.user && c.pass)));

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const limpiaLinea = s => String(s || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200); // el asunto no puede traer saltos de línea
const mailValido = m => /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(m);

// Nombre de pila para el saludo: solo cuando Gallo lo trae como "Apellido, Nombre". Si no, saludo sin nombre
// (en el resto el orden de apellido y nombre no es confiable y un saludo con el nombre equivocado es peor que ninguno).
function nombrePila(nombre) {
  const m = String(nombre || '').split(',');
  if (m.length !== 2 || !m[1].trim()) return '';
  const n = m[1].trim().split(/\s+/)[0].toLowerCase();
  return n.charAt(0).toUpperCase() + n.slice(1);
}

// Lista de difusión: los mails a los que se manda por defecto. Si el archivo no existe, la difusión es todos los clientes.
// A diferencia de la baja (el cliente pidió no recibir más), estar fuera de la lista es reversible y se puede saltear eligiendo "Todos los clientes".
function leerDifusion() { try { const x = JSON.parse(fs.readFileSync(DIFUSION, 'utf8')); return x && Array.isArray(x.items) ? x : null; } catch (e) { return null; } }
function guardarDifusion(x) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(DIFUSION, JSON.stringify(x)); }

function leerBajas() { try { return new Set(JSON.parse(fs.readFileSync(BAJAS, 'utf8')).map(x => String(x).toLowerCase())); } catch (e) { return new Set(); } }
function guardarBajas(set) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(BAJAS, JSON.stringify([...set].sort())); }

// ---------- Plantilla ----------
// Mail HTML de Equanima Securities, construido sobre las plantillas de mail del grupo (comunicación regular y comercial):
// banda petróleo con el lockup y el delta, título, texto, lista opcional sobre reglas finas, botón opcional, firma con delta y
// pie legal fijo. Estilos en línea y tablas (lo que exigen Gmail y Outlook). Los bloques legales son fijos: no los toca la IA.
const C = { deep: '#0E3852', dark: '#082740', muted: '#44606E', soft: '#B3DCEA', line: '#D8DFE4', alt: '#EDF1F4' };
const FUENTE = 'Helvetica, Arial, sans-serif';

// La IA y quien escribe pueden marcar con **doble asterisco** una frase clave por párrafo.
const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, `<strong style="color:${C.deep}">$1</strong>`);

// Sin guion largo ni medio (regla de estilo de Equanima): entre números es "a", en el resto una coma.
const sinGuionLargo = s => String(s == null ? '' : s).replace(/(\d)\s*[–—]\s*(\d)/g, '$1 a $2').replace(/\s*[–—]\s*/g, ', ');

// Detalle de una operación a confirmar: filas etiqueta / valor sobre reglas finas.
function bloqueDetalle(rows) {
  const filas = (rows || []).filter(r => r && String(r.k || "").trim() && String(r.v || "").trim());
  if (!filas.length) return "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;border-top:2px solid ${C.deep};">${filas.map((r, i) =>
    `<tr><td valign="top" style="padding:10px 12px 10px 0;width:38%;border-bottom:1px solid ${C.line};font-family:${FUENTE};font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${C.muted};">${esc(r.k)}</td><td valign="top" style="padding:10px 0;border-bottom:1px solid ${C.line};font-family:${FUENTE};font-size:14px;line-height:1.45;font-weight:bold;color:${C.deep};">${esc(r.v)}</td></tr>`).join("")}</table>`;
}
// Pedido de confirmación: texto fijo (no lo escribe la IA). El cliente confirma respondiendo OK al mail.
const CIERRE_CONFIRMACION = "Para cursar la operación necesitamos su confirmación. Respondan este mail con la palabra OK. Si algún dato no es correcto, respondan indicándolo y no la cursaremos.";

function urlBoton(u) {
  const s = String(u || '').trim();
  return /^(https:\/\/|mailto:)[^\s"<>]+$/i.test(s) ? s : 'mailto:' + MAIL_INFO;
}

function bloquesCuerpo(cuerpo) {
  return String(cuerpo || '').split(/\n{2,}/).map(b => b.trim()).filter(Boolean).map(b => {
    const lineas = b.split('\n').map(l => l.trim()).filter(Boolean);
    if (lineas.length && lineas.every(l => /^[-•]\s+/.test(l))) {
      const filas = lineas.map(l => l.replace(/^[-•]\s+/, ''));
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;">${filas.map((t, i) =>
        `<tr><td style="padding:11px 0;border-top:1px solid ${C.line};${i === filas.length - 1 ? `border-bottom:1px solid ${C.line};` : ''}font-family:${FUENTE};font-size:14px;line-height:1.5;color:${C.muted};">${inline(t)}</td></tr>`).join('')}</table>`;
    }
    return `<p style="margin:14px 0 0;font-size:14px;line-height:1.6;color:${C.muted};">${lineas.map(inline).join('<br>')}</p>`;
  }).join('');
}

// Valida y decodifica los adjuntos que llegan del panel ([{nombre, datos en base64}]). Devuelve { files } o { error }.
function prepararAdjuntos(lista) {
  if (!Array.isArray(lista) || !lista.length) return { files: [] };
  if (lista.length > ADJ_MAX) return { error: `Se pueden adjuntar hasta ${ADJ_MAX} archivos.` };
  let total = 0; const files = [];
  for (const a of lista) {
    const nombre = String((a && a.nombre) || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 90);
    const ext = (nombre.split('.').pop() || '').toLowerCase();
    if (!nombre || !ADJ_TIPOS[ext]) return { error: `El archivo "${nombre || '?'}" no se puede adjuntar. Tipos permitidos: ${Object.keys(ADJ_TIPOS).join(', ')}.` };
    const buf = Buffer.from(String((a && a.datos) || ''), 'base64');
    if (!buf.length) return { error: `El archivo "${nombre}" está vacío.` };
    total += buf.length; files.push({ filename: nombre, content: buf, contentType: ADJ_TIPOS[ext] });
  }
  if (total > ADJ_BYTES) return { error: `Los adjuntos pesan ${(total / 1048576).toFixed(1)} MB y el máximo es ${ADJ_BYTES / 1048576} MB en total.` };
  return { files };
}

// Mail armado afuera (un .html completo, con su cabecera, firma y pie): se manda tal cual, sin pasarlo por la plantilla. Lo único que se toca
// es lo que los clientes de correo no soportan: las imágenes incrustadas (data:image/...;base64) se pasan a adjuntos en línea (cid:), porque
// Gmail y Outlook las descartan y el mail llegaría con las imágenes rotas, y se saca cualquier <script>. Devuelve { html, texto, imagenes, titulo }.
const HTML_MAX = 3 * 1048576;
function prepararHtmlPropio(html) {
  let h = String(html || '');
  if (!h.trim()) return { error: 'El mail armado está vacío.' };
  if (Buffer.byteLength(h) > HTML_MAX) return { error: `El HTML pesa más de ${HTML_MAX / 1048576} MB.` };
  if (!/<(html|body|table|div|p)\b/i.test(h)) return { error: 'El archivo no parece un mail en HTML.' };
  const imagenes = [], porDato = {};
  h = h.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  h = h.replace(/(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:(image\/(?:png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\s]+)\2/gi, (m, pre, q, tipo, datos) => {
    const limpio = datos.replace(/\s+/g, '');
    if (!porDato[limpio]) {
      const n = imagenes.length + 1, ext = tipo.replace('image/', '').replace('jpeg', 'jpg');
      porDato[limpio] = `img${n}-equanima`;
      imagenes.push({ filename: `imagen${n}.${ext}`, content: Buffer.from(limpio, 'base64'), contentType: tipo, cid: porDato[limpio], contentDisposition: 'inline' });
    }
    return `${pre}${q}cid:${porDato[limpio]}${q}`;
  });
  const titulo = (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const texto = h.replace(/<head\b[\s\S]*?<\/head>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|h[1-6]|li|table)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  return { html: h, texto, imagenes, titulo: limpiaLinea(titulo.replace(/&amp;/g, '&')).slice(0, 120) };
}

// img(cid) arma la etiqueta de imagen: en el mail real apunta al adjunto en línea (cid:), en la vista previa a un data URI.
function htmlMail({ titulo, segmento, cuerpo, saludo, botonTexto, botonUrl, detalle, nota, transaccional }, img = cid => `cid:${cid}`) {
  const boton = limpiaLinea(botonTexto).slice(0, 60);
  return `<!doctype html>
<html lang="es" xml:lang="es"><head><meta charset="utf-8"><meta http-equiv="Content-Language" content="es"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">
<title>${esc(titulo)}</title>
<style>
  /* Teléfono: más aire para el texto y el logo y el triangulito de la cabecera un poco más grandes. */
  @media only screen and (max-width:520px) {
    .ext { padding:12px 6px !important; }
    .cab { padding:20px 20px !important; }
    .logo { width:140px !important; height:32px !important; }
    .delta { width:30px !important; height:30px !important; }
    .cuerpo { padding:28px 22px 6px !important; }
    .firma { padding:18px 22px 28px !important; }
    .firma-img { width:64px !important; height:65px !important; }
    .firma-td { width:64px !important; padding-right:12px !important; }
    .pie { padding:20px 22px !important; }
  }
</style></head>
<body lang="es" style="margin:0;padding:0;background-color:${C.alt};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#EDF1F4;">${esc(titulo)}. ${transaccional ? "Operación para confirmar." : "Comunicado de Equanima Securities para sus clientes."}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${C.alt};"><tr><td class="ext" align="center" style="padding:32px 16px;">
<!--[if mso]><table role="presentation" width="640" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;margin:0 auto;background-color:#FFFFFF;border-radius:2px;overflow:hidden;">
<tr><td class="cab" align="left" style="background-color:${C.deep};padding:26px 40px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;"><tr>
<td align="left" valign="middle" width="100%" style="width:100%;line-height:0;"><img class="logo" src="${img('logo-blanco')}" alt="Equanima Securities" width="107" height="24" style="display:block;border:0;width:107px;height:24px;"></td>
<td align="right" valign="middle" width="34" style="width:34px;padding-left:12px;line-height:0;white-space:nowrap;"><img class="delta" src="${img('delta-blanco')}" alt="" width="22" height="22" style="display:block;border:0;width:22px;height:22px;"></td>
</tr></table></td></tr>
<tr><td class="cuerpo" lang="es" style="padding:36px 44px 8px;font-family:${FUENTE};">
${segmento ? `<p style="margin:0;font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:${C.muted};">${esc(segmento)}</p>` : ''}
<h1 style="margin:${segmento ? 8 : 0}px 0 0;font-size:19px;line-height:1.3;font-weight:bold;color:${C.deep};">${esc(titulo)}</h1>
<p style="margin:18px 0 0;font-size:14px;line-height:1.6;color:${C.muted};">${esc(saludo)}</p>
${bloquesCuerpo(cuerpo)}
${bloqueDetalle(detalle)}
${nota ? `<p style="margin:14px 0 0;font-size:13px;line-height:1.55;color:${C.muted};">${esc(nota)}</p>` : ""}
${transaccional ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;"><tr><td style="background-color:${C.alt};border-left:4px solid ${C.deep};padding:14px 16px;font-family:${FUENTE};font-size:14px;line-height:1.55;color:${C.deep};">${esc(CIERRE_CONFIRMACION).replace("OK", "<b>OK</b>")}</td></tr></table>` : ""}
${boton ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px;"><tr><td align="center" style="background-color:${C.deep};border-radius:999px;"><a href="${esc(urlBoton(botonUrl))}" style="display:inline-block;padding:13px 30px;font-family:${FUENTE};font-size:14px;font-weight:bold;color:#FFFFFF;text-decoration:none;">${esc(boton)}</a></td></tr></table>` : ''}
<p style="margin:18px 0 0;font-size:14px;line-height:1.6;color:${C.muted};">Muchas gracias,</p>
</td></tr>
<tr><td class="firma" lang="es" style="padding:24px 44px 34px;font-family:${FUENTE};">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td class="firma-td" width="97" valign="top" style="width:97px;padding-right:16px;line-height:0;"><img class="firma-img" src="${img('delta')}" alt="" width="97" height="98" style="display:block;border:0;width:97px;height:98px;"></td>
<td valign="top" style="padding-left:16px;border-left:1px solid #CBD3D6;">
<p style="margin:0;font-size:14px;line-height:1.4;font-weight:bold;color:${C.deep};">Equipo Equanima Securities</p>
<p style="margin:4px 0 0;font-size:12px;line-height:1.55;color:${C.muted};">Equanima Securities S.A.<br>ALyC Propio CNV N.º 191 · ACyDI CNV N.º 197<br>Alicia M. de Justo 140, 1B, CP1107 CABA, Argentina<br><a href="https://www.equanimasecurities.com" style="color:${C.deep};">www.equanimasecurities.com</a></p>
</td></tr></table></td></tr>
<tr><td class="pie" lang="es" style="background-color:${C.dark};padding:22px 44px;font-family:${FUENTE};">
<p style="margin:0;font-size:11px;line-height:1.6;color:${C.soft};">Equanima Securities S.A. es Agente de Liquidación y Compensación propio, Matrícula CNV N.º 191, y Agente de Colocación y Distribución Integral de FCI, Matrícula CNV N.º 197. Miembro de BYMA, A3 Mercados y MAV. Los valores negociables se registran en subcuentas comitentes a nombre de cada titular en Caja de Valores S.A.</p>
<p style="margin:10px 0 0;font-size:11px;line-height:1.6;color:${C.soft};">Este mensaje tiene carácter meramente informativo. No constituye una recomendación de inversión, ni una oferta de compra o venta de valores negociables.</p>
<p style="margin:10px 0 0;font-size:11px;line-height:1.6;color:${C.soft};">${transaccional ? "Este mail se envía a propósito de una operación de su cuenta comitente." : "Si no desean recibir más comunicaciones, respondan este mail con la palabra BAJA."} · <a href="mailto:${MAIL_INFO}" style="color:#FFFFFF;">${MAIL_INFO}</a></p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}
const textoMail = ({ titulo, segmento, cuerpo, saludo, botonTexto, botonUrl, detalle, nota, transaccional }) => [
  segmento ? String(segmento).toUpperCase() : '', titulo, '', saludo, '', String(cuerpo || '').replace(/\*\*/g, '').trim(),
  (detalle || []).filter(r => r && r.k && r.v).length ? '\n' + detalle.filter(r => r && r.k && r.v).map(r => `${r.k}: ${r.v}`).join('\n') : '',
  nota ? `\n${nota}` : '',
  transaccional ? `\n${CIERRE_CONFIRMACION}` : '',
  botonTexto ? `\n${limpiaLinea(botonTexto)}: ${urlBoton(botonUrl)}` : '',
  '\nMuchas gracias,\nEquipo Equanima Securities\nEquanima Securities S.A.\nALyC Propio CNV N.º 191 · ACyDI CNV N.º 197\nAlicia M. de Justo 140, 1B, CP1107 CABA, Argentina\nwww.equanimasecurities.com',
  `\n--\nEste mensaje tiene carácter meramente informativo. No constituye una recomendación de inversión, ni una oferta de compra o venta de valores negociables.\n${transaccional ? 'Este mail se envía a propósito de una operación de su cuenta comitente.' : 'Si no desean recibir más comunicaciones, respondan este mail con la palabra BAJA.'}`,
].join('\n');

// Llamada a la API de Anthropic que reintenta una vez si vuelve sin texto (a veces el modelo devuelve la respuesta vacía) y deja en el log
// del servidor qué devolvió (motivo de corte, tipos de bloque y consumo) para saber por qué cuando se repite.
const textoDeIA = r => ((r && r.data && r.data.content) || []).map(b => b.text || '').join('').trim();
async function postIA(url, cuerpo, opciones) {
  let r = await axios.post(url, cuerpo, opciones);
  for (let intento = 1; intento <= 2 && !textoDeIA(r); intento++) {
    const d = (r && r.data) || {};
    console.log('[mails] la IA devolvió vacío:', JSON.stringify({ stop_reason: d.stop_reason, bloques: (d.content || []).map(b => b.type), usage: d.usage, intento }));
    await new Promise(ok => setTimeout(ok, 1500));
    r = await axios.post(url, cuerpo, opciones);
  }
  return r;
}

// El JSON que devuelve la IA. Si no hay JSON (la IA contestó con texto: pide un dato que falta, se niega, o devolvió vacío) o quedó cortado,
// el error dice qué pasó en vez de "Unexpected end of JSON input", y muestra lo que contestó para que se sepa qué le faltó.
function jsonDeIA(texto, corte) {
  const t = String(texto || '').trim();
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i >= 0 && j <= i) throw new Error('La respuesta de la IA quedó cortada por largo. Acorten la indicación o prueben de nuevo.');
  if (i < 0) {
    throw new Error(t ? `La IA contestó con texto en vez de armar el mail: "${t.replace(/\s+/g, ' ').slice(0, 220)}". Agreguen en la indicación el dato que pide o reformulenla.` : `La IA devolvió una respuesta vacía${corte ? ' (motivo: ' + corte + ')' : ''}. Prueben de nuevo; si se repite, avísenme.`);
  }
  try { return JSON.parse(t.slice(i, j + 1)); } catch (e) {
    throw new Error(corte === 'max_tokens' ? 'La respuesta de la IA quedó cortada por largo. Acorten la indicación o prueben de nuevo.' : 'La IA devolvió un formato que no se pudo leer. Prueben de nuevo.');
  }
}

// Los mails de Equanima se escriben siempre en plural: el saludo es "Estimados:" para todos.
const saludoDe = () => 'Estimados:';
// Los campos del mail tal como llegan del panel, con el título por defecto igual al asunto.
const campos = b => ({
  asunto: sinGuionLargo(limpiaLinea(b.asunto)), titulo: sinGuionLargo(limpiaLinea(b.titulo) || limpiaLinea(b.asunto)), segmento: limpiaLinea(b.segmento).slice(0, 40),
  cuerpo: sinGuionLargo(String(b.cuerpo || '').trim()), botonTexto: sinGuionLargo(limpiaLinea(b.botonTexto)), botonUrl: String(b.botonUrl || '').trim(),
});

// ---------- Envío ----------
function transporte(c, agrupado) {
  // Envío a varios: una sola conexión reutilizada (un solo login para cientos de mails). Sin eso cada mail abre una conexión y vuelve a
  // iniciar sesión, y Google corta con "Too many login attempts" (454) después de unas decenas: pasó el 04/12/2026 con 516 de 590 sin salir.
  const pool = agrupado ? { pool: true, maxConnections: 1, maxMessages: 150, rateDelta: 1000, rateLimit: 3 } : {};
  return nodemailer.createTransport({ host: c.host, port: c.port, secure: c.port === 465, auth: { user: c.user, pass: c.pass }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, ...pool });
}
// Errores que conviene reintentar después de esperar (límites de Google, servidor ocupado, cortes de red) y no darlos por perdidos.
const esTemporal = e => /too many login|\b454\b|\b421\b|\b451\b|\b452\b|timeout|ETIMEDOUT|ECONNRESET|ECONNECTION|ESOCKET|EAI_AGAIN|greeting/i.test(String((e && (e.message + ' ' + (e.code || '') + ' ' + (e.responseCode || ''))) || e));
async function enviarUno(tr, c, { a, mail, nombre, prefijoAsunto = '', adjuntos: extra = [], propio = null }) {
  // Mail armado afuera: sale tal cual, con sus imágenes como adjuntos en línea y los adjuntos del panel.
  if (propio) {
    return tr.sendMail({
      from: c.from, to: a, subject: prefijoAsunto + sinGuionLargo(limpiaLinea(mail.asunto)), replyTo: c.replyTo || undefined,
      html: propio.html, text: propio.texto, attachments: propio.imagenes.concat(extra),
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Equanima-Origen': 'posiciones-clientes' },
    });
  }
  const m = campos(mail), saludo = saludoDe(nombre);
  const adjuntos = Object.entries(IMAGENES).filter(([, p]) => fs.existsSync(p)).map(([cid, p]) => ({ filename: cid + '.png', path: p, cid })).concat(extra);
  return tr.sendMail({
    from: c.from, to: a, subject: prefijoAsunto + m.asunto, replyTo: c.replyTo || undefined,
    html: htmlMail({ ...m, saludo }), text: textoMail({ ...m, saludo }), attachments: adjuntos,
    headers: { 'Auto-Submitted': 'auto-generated', 'X-Equanima-Origen': 'posiciones-clientes' },
  });
}
// Vista previa: las imágenes van incrustadas porque no hay adjuntos en línea.
function htmlVista(mail) {
  const datos = {};
  Object.entries(IMAGENES).forEach(([cid, p]) => { if (fs.existsSync(p)) datos[cid] = 'data:image/png;base64,' + fs.readFileSync(p).toString('base64'); });
  return htmlMail({ ...campos(mail), saludo: 'Estimados:' }, cid => datos[cid] || '');
}
function anotar(linea) { try { fs.mkdirSync(DIR, { recursive: true }); fs.appendFileSync(LOG, JSON.stringify(linea) + '\n'); } catch (e) { /* ignorar */ } }

const trabajos = {}; // id -> estado del envío en curso o terminado (en memoria; el detalle queda en el log)

function registrar(app, { requireAuth, comitentes }) {
  app.use('/api/mails', express.json({ limit: '12mb' }));
  const soloAlyc = (req, res, next) => (req.sesion.rol === 'alyc' || req.sesion.rol === 'admin' ? next() : res.status(403).json({ ok: false, error: 'Solo la ALyC puede enviar mails' }));

  // Destinatarios únicos por mail (varias cuentas pueden compartirlo), sin los dados de baja ni los mails mal formados.
  async function destinatarios() {
    const bajas = leerBajas();
    const por = {};
    (await comitentes()).forEach(c => {
      const m = String(c.email || '').trim().toLowerCase();
      if (!m) return;
      const e = por[m] || (por[m] = { email: m, nombre: c.nombre || '', cuentas: [], managers: new Set(), productores: new Set() });
      e.cuentas.push(c.id); e.managers.add(String(c.managerId)); if (c.productor) e.productores.add(c.productor);
    });
    const dif = leerDifusion();
    // Clientes nuevos: el archivo guarda en `vistos` todos los mails de clientes que ya conocía. Un mail de Gallo que no está ahí es de un
    // cliente nuevo y entra solo a la lista de difusión (salvo que esté dado de baja). Quien se saque a mano de la lista no vuelve a entrar,
    // porque ya figura en `vistos`.
    if (dif && Array.isArray(dif.vistos)) {
      const vistos = new Set(dif.vistos), enDif = new Set(dif.items.map(i => i.email)); const nuevos = [];
      Object.values(por).forEach(e => {
        if (vistos.has(e.email)) return;
        vistos.add(e.email);
        if (mailValido(e.email) && !bajas.has(e.email) && !enDif.has(e.email)) { dif.items.push({ email: e.email, nombre: e.nombre, cuentas: e.cuentas, auto: new Date().toISOString() }); nuevos.push(e.email); }
        else nuevos.push(e.email + ' (no entra: ' + (bajas.has(e.email) ? 'baja' : mailValido(e.email) ? 'ya estaba' : 'mail inválido') + ')');
      });
      if (nuevos.length) { dif.vistos = [...vistos]; guardarDifusion(dif); anotar({ ts: new Date().toISOString(), tipo: 'lista-clientes-nuevos', mails: nuevos }); }
    }
    const enLista = dif ? new Set(dif.items.map(i => i.email)) : null;
    const out = Object.values(por).map(e => ({ email: e.email, nombre: e.nombre, cuentas: e.cuentas, managers: [...e.managers], productores: [...e.productores], valido: mailValido(e.email), baja: bajas.has(e.email), enLista: enLista ? enLista.has(e.email) : true }));
    if (dif) dif.items.forEach(i => { if (!por[i.email]) out.push({ email: i.email, nombre: i.nombre || '', cuentas: i.cuentas || [], managers: [], productores: [], valido: mailValido(i.email), baja: bajas.has(i.email), enLista: true, extra: true }); });
    return out;
  }

  app.get('/api/mails/estado', requireAuth, soloAlyc, async (req, res) => {
    const c = cfg(); const d = await destinatarios();
    res.json({
      ok: true, smtp: smtpListo(c), desde: c.from || null, contactos: leerContactos(), conf: { desde: c.confFrom || null, cc: c.confCc, listo: confListo(c), propia: !!(c.confUser && c.confPass) }, ia: !!c.ia, masivo: c.masivo, lote: c.lote,
      faltan: [...(smtpListo(c) ? [] : ['MAIL_SMTP_HOST, MAIL_SMTP_USER, MAIL_SMTP_PASS y MAIL_FROM']), ...(c.ia ? [] : ['ANTHROPIC_API_KEY (para redactar con IA)'])],
      destinatarios: { enLista: d.filter(x => x.enLista && x.valido && !x.baja).length, hayLista: !!leerDifusion(), mails: d.length, validos: d.filter(x => x.valido && !x.baja).length, bajas: d.filter(x => x.baja).length, invalidos: d.filter(x => !x.valido).length },
    });
  });

  app.get('/api/mails/destinatarios', requireAuth, soloAlyc, async (req, res) => {
    const d = await destinatarios();
    const mgr = {}; // código de manager -> nombre
    (await comitentes()).forEach(c => { if (c.managerId != null) mgr[String(c.managerId)] = c.productor || ('Manager ' + c.managerId); });
    res.json({ ok: true, destinatarios: d, managers: Object.entries(mgr).map(([codigo, nombre]) => ({ codigo, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre)) });
  });

  app.post('/api/mails/vista', requireAuth, soloAlyc, (req, res) => {
    if (req.body && req.body.htmlPropio) {
      const hp = prepararHtmlPropio(req.body.htmlPropio);
      if (hp.error) return res.status(400).json({ ok: false, error: hp.error });
      // La vista lleva las imágenes incrustadas como en el archivo original.
      return res.json({ ok: true, html: String(req.body.htmlPropio).replace(/<script\b[\s\S]*?<\/script>/gi, ''), titulo: hp.titulo });
    }
    res.json({ ok: true, html: htmlVista(req.body || {}) });
  });

  // Grupos de destinatarios: listas con nombre de mails, guardadas en el servidor para reusarlas.
  const leerGrupos = () => { try { const g = JSON.parse(fs.readFileSync(GRUPOS, 'utf8')); return Array.isArray(g) ? g : []; } catch (e) { return []; } };
  const guardarGrupos = g => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(GRUPOS, JSON.stringify(g)); };

  app.get('/api/mails/grupos', requireAuth, soloAlyc, (req, res) => res.json({ ok: true, grupos: leerGrupos() }));

  // Crea el grupo o, si ya existe uno con ese nombre, lo reemplaza.
  app.post('/api/mails/grupos', requireAuth, soloAlyc, (req, res) => {
    const nombre = limpiaLinea((req.body || {}).nombre).slice(0, 60);
    const emails = [...new Set(((req.body || {}).emails || []).map(x => String(x).trim().toLowerCase()).filter(mailValido))];
    if (!nombre) return res.status(400).json({ ok: false, error: 'Ponele un nombre al grupo.' });
    if (!emails.length) return res.status(400).json({ ok: false, error: 'El grupo no tiene ningún mail. Elegí destinatarios antes de guardarlo.' });
    const g = leerGrupos(); const i = g.findIndex(x => x.nombre.toLowerCase() === nombre.toLowerCase());
    const grupo = { id: i >= 0 ? g[i].id : 'g' + Date.now().toString(36), nombre, emails, por: req.sesion.email, actualizado: new Date().toISOString() };
    if (i >= 0) g[i] = grupo; else g.push(grupo);
    guardarGrupos(g);
    anotar({ ts: grupo.actualizado, tipo: i >= 0 ? 'grupo-actualizado' : 'grupo-creado', por: req.sesion.email, grupo: nombre, mails: emails.length });
    res.json({ ok: true, grupo, grupos: g });
  });

  app.delete('/api/mails/grupos/:id', requireAuth, soloAlyc, (req, res) => {
    const g = leerGrupos(); const x = g.find(y => y.id === req.params.id);
    if (!x) return res.status(404).json({ ok: false, error: 'Ese grupo no existe.' });
    const resto = g.filter(y => y.id !== x.id); guardarGrupos(resto);
    anotar({ ts: new Date().toISOString(), tipo: 'grupo-borrado', por: req.sesion.email, grupo: x.nombre });
    res.json({ ok: true, grupos: resto });
  });

  // Redacción con IA: devuelve asunto y cuerpo para editar; no envía nada.
  app.post('/api/mails/redactar', requireAuth, soloAlyc, async (req, res) => {
    const c = cfg();
    if (!c.ia) return res.status(503).json({ ok: false, error: 'Falta ANTHROPIC_API_KEY en el .env para redactar con IA. Mientras tanto podés escribir el mail a mano.' });
    const instruccion = String((req.body || {}).instruccion || '').trim().slice(0, 3000);
    const borrador = String((req.body || {}).borrador || '').trim().slice(0, 6000);
    if (instruccion.length < 8) return res.status(400).json({ ok: false, error: 'Contá en una o dos frases qué querés comunicar.' });
    try {
      // Voz y reglas de EQUANIMA-DOCS.md (guía de piezas del grupo). Securities opera: nunca se le atribuye a Equanima Capital ni al revés.
      const sistema = `Sos quien redacta los mails de Equanima Securities S.A., Agente de Liquidación y Compensación propio (CNV N.º 191), a sus clientes. Equanima Securities opera en el mercado de capitales; el asesoramiento y la estructuración financiera son de Equanima Capital S.A., otra sociedad: no mezcles lo que hace cada una.
Voz:
- Español rioplatense, SIEMPRE en plural: te dirigís a los clientes como "ustedes" ("pueden", "tienen", "escríbannos", "consulten", "recuerden"). Nunca uses "vos", "tenés", "podés" ni "usted"/"tú" en singular. Los verbos y pronombres de segunda persona van siempre en plural. Si hablás de Equanima, usá "nosotros" ("les informamos", "ponemos a su disposición").
- Tono sobrio, concreto y profesional. Frases cortas. Sin emojis, sin signos de exclamación y sin superlativos vacíos ("increíble", "único", "líder").
- Puntuación: nunca uses el guion largo (—) ni el guion medio (–), ni para incisos, ni para rangos, ni para listas. Usá punto, dos puntos, coma o paréntesis. Para rangos: "de 10 a 12". Para negativos, el guion corto normal ("-3,2%").
- Números en formato argentino, tal como vienen en lo que te pasan (punto de miles, coma decimal: "2.410.520", "38,4%", "$1.523"). No los reformatees ni los redondees.
Reglas de contenido que no se rompen:
- Solo usás cifras, fechas, nombres, precios y hechos que estén en lo que te pasan. Nada de conocimiento propio, estimaciones ni "aproximadamente".
- Si hace falta un dato y no te lo dieron, escribí exactamente TBD en ese lugar. Nunca lo completes con un valor plausible.
- No des recomendaciones de inversión, no prometas rendimientos, no compares con otros agentes y no pronostiques precios ni el dólar. Se describe, no se recomienda.
- No incluyas saludo inicial, despedida, firma ni pie legal: la plantilla los agrega. Tampoco repitas el título dentro del cuerpo.
Estructura del mail:
- "titulo": el título que va dentro del mail, claro y declarativo, hasta 80 caracteres, sin guiones largos (por ejemplo "Operatoria 9 y 10 de julio de 2026").
- "cuerpo": de 2 a 8 párrafos cortos separados por una línea en blanco. Texto plano: la única marca permitida es **doble asterisco** para una frase clave por párrafo como máximo. Para una lista de 2 a 4 puntos, escribí un bloque donde cada línea empieza con "- ".
- "segmento": solo si es un mail comercial, uno de: Empresas, Financiamiento PyME, Banca Privada, Institucionales. Si no, "".
- "boton_texto" y "boton_url": solo si el mail pide una acción concreta (por ejemplo coordinar una reunión). Un solo botón. Si no hay destino, boton_url queda "" (se usa info@equanimasecurities.com). Si no corresponde botón, ambos "".
Respondé SOLO con JSON válido con estas claves: {"asunto": "hasta 70 caracteres", "titulo": "...", "segmento": "", "cuerpo": "...", "boton_texto": "", "boton_url": ""}.`;
      const r = await postIA('https://api.anthropic.com/v1/messages', {
        model: MODELO_IA, max_tokens: 1800, system: sistema,
        messages: [{ role: 'user', content: borrador ? `Mejorá este borrador según la indicación.\n\nIndicación: ${instruccion}\n\nBorrador:\n${borrador}` : `Redactá el mail. Lo que hay que comunicar: ${instruccion}` }],
      }, { headers: { 'x-api-key': c.ia, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', ...(c.iaEspacio ? { 'anthropic-workspace-id': c.iaEspacio } : {}) }, timeout: 60000 });
      const texto = ((r.data && r.data.content) || []).map(b => b.text || '').join('').trim();
      const json = jsonDeIA(texto, r.data && r.data.stop_reason);
      if (!json.asunto || !json.cuerpo) throw new Error('La IA no devolvió asunto y cuerpo');
      const m = campos({ asunto: String(json.asunto).slice(0, 90), titulo: json.titulo, segmento: json.segmento, cuerpo: json.cuerpo, botonTexto: json.boton_texto, botonUrl: json.boton_url });
      res.json({ ok: true, asunto: m.asunto.slice(0, 90), titulo: m.titulo.slice(0, 100), segmento: m.segmento, cuerpo: m.cuerpo, botonTexto: m.botonTexto, botonUrl: m.botonUrl });
    } catch (e) {
      const det = e.response && e.response.data && (e.response.data.error && e.response.data.error.message || JSON.stringify(e.response.data));
      res.status(502).json({ ok: false, error: 'No se pudo redactar con la IA: ' + String(det || e.message).slice(0, 200) });
    }
  });

  // Prueba: un solo destinatario, el que se indique.
  app.post('/api/mails/prueba', requireAuth, soloAlyc, async (req, res) => {
    const c = cfg();
    if (!smtpListo(c)) return res.status(503).json({ ok: false, error: 'Falta configurar el servidor de correo en el .env (MAIL_SMTP_HOST, MAIL_SMTP_USER, MAIL_SMTP_PASS y MAIL_FROM).' });
    const { a } = req.body || {};
    const destino = String(a || '').trim().toLowerCase();
    if (!mailValido(destino)) return res.status(400).json({ ok: false, error: 'Poné una dirección de mail válida para la prueba.' });
    const propio = req.body.htmlPropio ? prepararHtmlPropio(req.body.htmlPropio) : null;
    if (propio && propio.error) return res.status(400).json({ ok: false, error: propio.error });
    if (!limpiaLinea(req.body.asunto) || (!propio && !String(req.body.cuerpo || '').trim())) return res.status(400).json({ ok: false, error: 'Falta el asunto o el texto del mail.' });
    const adj = prepararAdjuntos(req.body.adjuntos);
    if (adj.error) return res.status(400).json({ ok: false, error: adj.error });
    try {
      await enviarUno(transporte(c), c, { a: destino, mail: req.body, nombre: '', prefijoAsunto: '[PRUEBA] ', adjuntos: adj.files, propio });
      anotar({ ts: new Date().toISOString(), tipo: 'prueba', por: req.sesion.email, a: destino, asunto: limpiaLinea(req.body.asunto), adjuntos: adj.files.map(f => f.filename), htmlPropio: !!propio });
      res.json({ ok: true, enviado: destino });
    } catch (e) { res.status(502).json({ ok: false, error: 'No se pudo enviar la prueba: ' + String(e.message).slice(0, 200) }); }
  });

  // Envío a varios: exige MAIL_ENVIO_MASIVO=1 y que se confirme la cantidad exacta. Sale por tandas, en segundo plano.
  app.post('/api/mails/enviar', requireAuth, soloAlyc, async (req, res) => {
    const c = cfg();
    if (!smtpListo(c)) return res.status(503).json({ ok: false, error: 'Falta configurar el servidor de correo en el .env.' });
    if (!c.masivo) return res.status(403).json({ ok: false, error: 'El envío a varios destinatarios está apagado. Se habilita con MAIL_ENVIO_MASIVO=1 en el .env cuando cumplimiento lo haya aprobado.' });
    const { asunto, cuerpo, managers, emails, confirmar } = req.body || {};
    const mail = req.body || {};
    const propio = mail.htmlPropio ? prepararHtmlPropio(mail.htmlPropio) : null;
    if (propio && propio.error) return res.status(400).json({ ok: false, error: propio.error });
    if (/\bTBD\b/.test(propio ? asunto + ' ' + propio.texto : [asunto, mail.titulo, cuerpo, mail.botonTexto].join(' '))) return res.status(400).json({ ok: false, error: 'El mail todavía tiene un TBD: falta completar un dato. Reemplazalo antes de enviar.' });
    if (!limpiaLinea(asunto) || (!propio && !String(cuerpo || '').trim())) return res.status(400).json({ ok: false, error: 'Falta el asunto o el texto del mail.' });
    if (Object.values(trabajos).some(t => t.estado === 'enviando')) return res.status(409).json({ ok: false, error: 'Ya hay un envío en curso. Esperá a que termine.' });
    let lista = (await destinatarios()).filter(d => d.valido && !d.baja);
    // Sin una selección explícita de mails se manda solo a la lista de difusión; con mail.todos, a todos los clientes.
    if (!(Array.isArray(emails) && emails.length) && !mail.todos) lista = lista.filter(d => d.enLista);
    if (Array.isArray(managers) && managers.length) lista = lista.filter(d => d.managers.some(m => managers.map(String).includes(m)));
    if (Array.isArray(emails) && emails.length) { const set = new Set(emails.map(x => String(x).toLowerCase())); lista = lista.filter(d => set.has(d.email)); }
    // Retomar un envío cortado: se descuenta a quienes ya recibieron ese envío (aunque la selección del panel los incluya).
    let reanudaDe = null;
    if (mail.reanudar) {
      const previo = enviosDelLog()[String(mail.reanudar)];
      if (!previo) return res.status(400).json({ ok: false, error: 'El envío que se quiere retomar no existe.' });
      if (previo.fin && !previo.fallidos.some(a => !previo.ok.has(a))) return res.status(400).json({ ok: false, error: 'Ese envío terminó: no hay nada que retomar.' });
      lista = lista.filter(d => !previo.ok.has(d.email));
      reanudaDe = previo.id;
    }
    if (!lista.length) return res.status(400).json({ ok: false, error: reanudaDe ? 'A todos los de la lista ya les llegó ese envío.' : 'No hay destinatarios con esos filtros.' });
    const adj = prepararAdjuntos(mail.adjuntos);
    if (adj.error) return res.status(400).json({ ok: false, error: adj.error });
    if (Number(confirmar) !== lista.length) return res.status(400).json({ ok: false, error: `Para enviar tenés que confirmar la cantidad exacta de destinatarios: son ${lista.length}.`, destinatarios: lista.length });
    const id = 'e' + Date.now();
    const t = trabajos[id] = { id, estado: 'enviando', total: lista.length, enviados: 0, fallidos: 0, asunto: limpiaLinea(asunto), por: req.sesion.email, inicio: new Date().toISOString(), errores: [], adjuntos: adj.files.map(f => f.filename) };
    anotar({ ts: t.inicio, tipo: 'inicio', id, por: t.por, asunto: t.asunto, total: t.total, adjuntos: t.adjuntos, htmlPropio: !!propio, ...(reanudaDe ? { reanudaDe } : {}) });
    if (reanudaDe) anotar({ ts: t.inicio, tipo: 'reanudado', id: reanudaDe, por: id });
    res.json({ ok: true, id, total: t.total });
    // Segundo plano: tandas de MAIL_LOTE con pausa; un fallo no frena al resto.
    (async () => {
      const tr = transporte(c, true);
      const espera = ms => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < lista.length; i += c.lote) {
        for (const d of lista.slice(i, i + c.lote)) {
          // Hasta 4 intentos: ante un error temporal se espera (30 s, 2 min, 5 min) y se reintenta; un error definitivo (mail inválido, rechazo) no.
          let ultimo = null;
          for (let intento = 0; intento < 4; intento++) {
            try { await enviarUno(tr, c, { a: d.email, mail, nombre: d.nombre, adjuntos: adj.files, propio }); ultimo = null; break; }
            catch (e) {
              ultimo = e;
              if (!esTemporal(e) || intento === 3) break;
              anotar({ ts: new Date().toISOString(), tipo: 'espera', id, a: d.email, error: String(e.message).slice(0, 100), intento: intento + 1 });
              await espera([30000, 120000, 300000][intento]);
            }
          }
          if (!ultimo) { t.enviados++; anotar({ ts: new Date().toISOString(), tipo: 'ok', id, a: d.email }); }
          else { t.fallidos++; t.errores.push({ a: d.email, error: String(ultimo.message).slice(0, 120) }); anotar({ ts: new Date().toISOString(), tipo: 'error', id, a: d.email, error: String(ultimo.message).slice(0, 160) }); }
        }
        if (i + c.lote < lista.length && c.pausa) await espera(c.pausa);
      }
      try { tr.close(); } catch (e) { /* ya cerrado */ }
      t.estado = 'terminado'; t.fin = new Date().toISOString();
      anotar({ ts: t.fin, tipo: 'fin', id, enviados: t.enviados, fallidos: t.fallidos });
    })().catch(e => { t.estado = 'error'; t.error = String(e.message).slice(0, 200); });
  });

  // Agregar o sacar un mail de la lista de difusión (no es la baja: no queda marcado como que pidió no recibir más).
  app.post('/api/mails/difusion', requireAuth, soloAlyc, async (req, res) => {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    if (!mailValido(email)) return res.status(400).json({ ok: false, error: 'Mail inválido.' });
    const todos = await destinatarios();
    // Sin archivo todavía: la lista es hoy todos los clientes, y recién ahora empieza a recortarse.
    const dif = leerDifusion() || { origen: 'todos los clientes', cargado: new Date().toISOString(), items: todos.filter(x => x.valido && !x.baja).map(x => ({ email: x.email, nombre: x.nombre, cuentas: x.cuentas })) };
    const i = dif.items.findIndex(x => x.email === email);
    if (req.body.quitar) { if (i >= 0) dif.items.splice(i, 1); }
    else if (i < 0) { const c = todos.find(x => x.email === email); dif.items.push({ email, nombre: (c && c.nombre) || limpiaLinea(req.body.nombre), cuentas: c ? c.cuentas : [] }); }
    guardarDifusion(dif);
    anotar({ ts: new Date().toISOString(), tipo: req.body.quitar ? 'lista-quitar' : 'lista-agregar', por: req.sesion.email, a: email });
    res.json({ ok: true, enLista: dif.items.length });
  });

  // Lista de baja con el nombre del cliente cuando el mail es de un comitente (puede haber mails dados de baja que no son clientes).
  app.get('/api/mails/bajas', requireAuth, soloAlyc, async (req, res) => {
    const nombres = Object.fromEntries((await destinatarios()).map(d => [d.email, d.nombre]));
    res.json({ ok: true, bajas: [...leerBajas()].sort().map(email => ({ email, nombre: nombres[email] || '' })) });
  });

  // ---------- Confirmación de operaciones ----------
  // Mail a UN cliente con el detalle de una operación (suscribir o rescatar un fondo, transferir a su cuenta bancaria, comprar o vender un
  // activo) para que responda OK. Es un mail de servicio, no una difusión: no pasa por la lista de difusión ni por el envío masivo.
  const fechaLarga = dias => new Date(Date.now() + dias * 86400000).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const filasDetalle = d =>(Array.isArray(d) ? d : []).map(r => ({ k: sinGuionLargo(limpiaLinea(r && (r.k || r.etiqueta))).slice(0, 60), v: sinGuionLargo(limpiaLinea(r && (r.v || r.valor))).slice(0, 220) })).filter(r => r.k && r.v).slice(0, 16);
  const camposConf = b => ({ asunto: sinGuionLargo(limpiaLinea(b.asunto)), titulo: sinGuionLargo(limpiaLinea(b.titulo) || limpiaLinea(b.asunto)), cuerpo: sinGuionLargo(String(b.intro || "").trim()), detalle: filasDetalle(b.detalle), nota: sinGuionLargo(limpiaLinea(b.nota)).slice(0, 300), transaccional: true });

  app.post('/api/mails/confirmacion/vista', requireAuth, soloAlyc, (req, res) => {
    const datos = {};
    Object.entries(IMAGENES).forEach(([cid, p]) => { if (fs.existsSync(p)) datos[cid] = 'data:image/png;base64,' + fs.readFileSync(p).toString('base64'); });
    res.json({ ok: true, html: htmlMail({ ...camposConf(req.body || {}), saludo: 'Estimados:' }, cid => datos[cid] || '') });
  });

  app.post('/api/mails/confirmacion/redactar', requireAuth, soloAlyc, async (req, res) => {
    const c = cfg();
    if (!c.ia) return res.status(503).json({ ok: false, error: 'Falta ANTHROPIC_API_KEY en el .env para redactar con IA. Podés completar el detalle a mano.' });
    const b = req.body || {}, instruccion = String(b.instruccion || '').trim().slice(0, 3000), tipo = limpiaLinea(b.tipo).slice(0, 60);
    const cliente = limpiaLinea(b.cliente).slice(0, 120), cuenta = limpiaLinea(b.cuenta).slice(0, 20);
    if (instruccion.length < 8) return res.status(400).json({ ok: false, error: 'Contá qué operación hay que confirmar: activo o fondo, monto o cantidad, fechas, cuenta de destino.' });
    try {
      const sistema = `Sos quien redacta en Equanima Securities S.A. (Agente de Liquidación y Compensación propio, CNV N.º 191) los mails con los que se le pide a un cliente que confirme una operación antes de cursarla: suscribir o rescatar un fondo, transferir fondos a su cuenta bancaria, comprar o vender un activo. El cliente confirma respondiendo OK al mail, así que el mail tiene que mostrar con claridad todos los datos de la operación.
Voz:
- Español rioplatense, SIEMPRE en plural: te dirigís al cliente como "ustedes" ("pueden", "tienen", "respondan"). Nunca uses "vos", "tenés", "podés" ni "usted"/"tú" en singular. Equanima habla en "nosotros".
- Tono sobrio, concreto y profesional. Frases cortas. Sin emojis, sin signos de exclamación y sin superlativos.
- Nunca uses el guion largo (—) ni el guion medio (–): usá punto, dos puntos, coma o paréntesis. Para rangos: "de 10 a 12".
- Números en formato argentino, tal como vienen en lo que te pasan (punto de miles, coma decimal). No los reformatees ni los redondees.
Reglas que no se rompen:
- Solo usás datos que estén en lo que te pasan: nada de conocimiento propio, estimaciones ni "aproximadamente". Si hace falta un dato y no te lo dieron, escribí exactamente TBD en ese lugar.
- No des recomendaciones de inversión ni prometas rendimientos o precios.
- No incluyas saludo, despedida, firma ni pie legal. Tampoco escribas el pedido de confirmación ("respondan OK"): la plantilla lo agrega sola.
Devolvé SOLO JSON válido con estas claves:
{"asunto": "hasta 80 caracteres, con el tipo de operación y el activo o monto", "titulo": "Confirmación de ...", "intro": "una o dos oraciones que expliquen qué operación se les propone confirmar", "detalle": [{"etiqueta": "Cuenta comitente", "valor": "..."}], "nota": "una aclaración corta opcional (plazo de liquidación, horario) o vacío"}
El detalle tiene de 4 a 10 filas con los datos de la operación, por ejemplo: Cuenta comitente, Operación, Activo o fondo, Cantidad o monto, Precio o valor de la cuotaparte, Moneda, Fecha de concertación, Fecha de liquidación, Cuenta bancaria de destino. Usá solo las filas que correspondan a lo que te pasan.`;
      const r = await postIA("https://api.anthropic.com/v1/messages", {
        model: MODELO_IA, max_tokens: 1500, system: sistema,
        messages: [{ role: "user", content: `Hoy es ${fechaLarga(0)} y mañana es ${fechaLarga(1)}. Si en los datos aparece "hoy" o "mañana", escribí la fecha completa con esas fechas; no inventes ninguna otra.\nCliente: ${cliente || "TBD"}. Cuenta comitente: ${cuenta || "TBD"}. Tipo de operación: ${tipo || "a definir"}.\nDatos de la operación que hay que informar: ${instruccion}` }],
      }, { headers: { "x-api-key": c.ia, "anthropic-version": "2023-06-01", "content-type": "application/json", ...(c.iaEspacio ? { "anthropic-workspace-id": c.iaEspacio } : {}) }, timeout: 60000 });
      const texto = ((r.data && r.data.content) || []).map(x => x.text || "").join("").trim();
      const json = jsonDeIA(texto, r.data && r.data.stop_reason);
      const out = camposConf({ asunto: String(json.asunto || "").slice(0, 100), titulo: json.titulo, intro: json.intro, detalle: json.detalle, nota: json.nota });
      if (!out.asunto || !out.detalle.length) throw new Error("La IA no devolvió el asunto y el detalle de la operación");
      if (cuenta && !out.detalle.some(x => /comitente/i.test(x.k))) out.detalle.unshift({ k: "Cuenta comitente", v: cuenta });
      res.json({ ok: true, asunto: out.asunto.slice(0, 100), titulo: out.titulo.slice(0, 120), intro: out.cuerpo, detalle: out.detalle, nota: out.nota });
    } catch (e) {
      const det = e.response && e.response.data && (e.response.data.error && e.response.data.error.message || JSON.stringify(e.response.data));
      res.status(502).json({ ok: false, error: 'No se pudo redactar con la IA: ' + String(det || e.message).slice(0, 200) });
    }
  });

  app.post('/api/mails/confirmacion/enviar', requireAuth, soloAlyc, async (req, res) => {
    const c = cfg();
    const b = req.body || {}, mail = camposConf(b), a = String(b.a || '').trim().toLowerCase(), prueba = !!b.prueba;
    if (!c.confFrom) return res.status(503).json({ ok: false, error: 'Falta MAIL_CONF_FROM en el .env: el remitente de las confirmaciones.' });
    if (!c.host) return res.status(503).json({ ok: false, error: 'Falta configurar el servidor de correo en el .env.' });
    // Un envío real a un cliente nunca sale de otra casilla: hasta que esté lista la de quien opera, solo se permite la prueba.
    if (!prueba && !confListo(c)) return res.status(503).json({ ok: false, error: `Todavía no se puede enviar desde ${c.confFrom}: falta cargar en el .env la contraseña de aplicación de esa casilla (MAIL_CONF_SMTP_USER y MAIL_CONF_SMTP_PASS) o configurarla como "Enviar como" en Gmail y poner MAIL_CONF_ALIAS_OK=1. La prueba sí se puede enviar.` });
    if (!mailValido(a)) return res.status(400).json({ ok: false, error: 'Falta el mail del destinatario.' });
    if (!mail.asunto || !mail.detalle.length) return res.status(400).json({ ok: false, error: 'Falta el asunto o el detalle de la operación.' });
    if (/\bTBD\b/.test([mail.asunto, mail.titulo, mail.cuerpo, mail.nota, ...mail.detalle.map(x => x.v)].join(' '))) return res.status(400).json({ ok: false, error: 'El mail todavía tiene un TBD: falta completar un dato. Reemplazalo antes de enviar.' });
    // Solo a mails de clientes (o, en la prueba, a quien se indique): no se manda una confirmación a una dirección cualquiera.
    if (!prueba && !(await destinatarios()).some(x => x.email === a)) return res.status(400).json({ ok: false, error: 'Ese mail no es de ningún cliente. Buscá al cliente y elegilo de la lista.' });
    const adjuntos = Object.entries(IMAGENES).filter(([, p]) => fs.existsSync(p)).map(([cid, p]) => ({ filename: cid + '.png', path: p, cid }));
    // Sale con las credenciales de la casilla de quien opera (o, con alias, las de difusión); siempre con copia visible al backoffice.
    const cred = c.confUser && c.confPass ? { user: c.confUser, pass: c.confPass } : { user: c.user, pass: c.pass };
    // Contactos fijos de la cuenta (solo en envíos reales, y solo si la cuenta es del mail elegido): se suman al destinatario y a la copia.
    const cuentaOp = limpiaLinea(b.cuenta);
    const fijos = !prueba && cuentaOp && (await destinatarios()).some(x => x.email === a && x.cuentas.includes(cuentaOp)) ? (leerContactos()[cuentaOp] || null) : null;
    const para = [...new Set([a, ...(fijos ? fijos.para : [])])];
    const cc = [...new Set([...c.confCc, ...(fijos ? fijos.cc : [])])].filter(x => !para.includes(x));
    try {
      await transporte({ ...c, ...cred }).sendMail({
        from: c.confFrom, to: para, cc: cc.length ? cc : undefined,
        subject: (prueba ? '[PRUEBA] ' : '') + mail.asunto,
        html: htmlMail({ ...mail, saludo: 'Estimados:' }), text: textoMail({ ...mail, saludo: 'Estimados:' }), attachments: adjuntos,
        headers: { 'X-Equanima-Origen': 'posiciones-clientes', 'X-Equanima-Tipo': 'confirmacion-operacion' },
      });
      anotar({ ts: new Date().toISOString(), tipo: prueba ? 'confirmacion-prueba' : 'confirmacion', por: req.sesion.email, a, para, cc, desde: c.confFrom, cuenta: limpiaLinea(b.cuenta), cliente: limpiaLinea(b.cliente), operacion: limpiaLinea(b.tipo), asunto: mail.asunto });
      res.json({ ok: true, enviado: a, para, cc, desde: c.confFrom });
    } catch (e) { res.status(502).json({ ok: false, error: 'No se pudo enviar: ' + String(e.message).slice(0, 200) }); }
  });

  app.get('/api/mails/confirmaciones', requireAuth, soloAlyc, (req, res) => {
    let lineas = [];
    try { lineas = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).slice(-4000); } catch (e) { /* sin log */ }
    const rec = lineas.map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(x => x && x.tipo === 'confirmacion').slice(-15).reverse();
    res.json({ ok: true, confirmaciones: rec });
  });

  // Lo que dejó el log de envíos, por id de envío. Sirve para ver los envíos que se cortaron (el servidor se reinició o cayó a mitad de camino:
  // no tienen "fin") y para saber a quiénes ya les llegó el mail.
  function enviosDelLog() {
    const por = {};
    let lineas = [];
    try { lineas = fs.readFileSync(LOG, 'utf8').split('\n'); } catch (e) { return por; }
    for (const l of lineas) {
      let x; try { x = JSON.parse(l); } catch (e) { continue; }
      if (!x || !x.id) continue;
      const t = por[x.id] || (por[x.id] = { id: x.id, ok: new Set(), fallidos: [], fin: null, reanudado: false });
      if (x.tipo === 'inicio') Object.assign(t, { asunto: x.asunto, total: x.total, inicio: x.ts, por: x.por });
      else if (x.tipo === 'ok') t.ok.add(x.a);
      else if (x.tipo === 'error') t.fallidos.push(x.a);
      else if (x.tipo === 'fin') t.fin = x.ts;
      else if (x.tipo === 'reanudado') t.reanudado = true;
    }
    return por;
  }
  app.get('/api/mails/envios', requireAuth, soloAlyc, (req, res) => {
    const log = enviosDelLog(), vivos = { ...trabajos };
    const delLog = Object.values(log).filter(t => t.inicio && !vivos[t.id]).map(t => ({
      id: t.id, asunto: t.asunto, total: t.total, enviados: t.ok.size, fallidos: t.fallidos.length, inicio: t.inicio, por: t.por, errores: [],
      estado: t.fin ? (t.fallidos.some(a => !t.ok.has(a)) && !t.reanudado ? 'con-fallas' : 'terminado') : t.reanudado ? 'reanudado' : 'cortado',
    }));
    const vivosConEstado = Object.values(vivos).map(v => { const l = log[v.id]; return v.estado === 'terminado' && l && !l.reanudado && l.fallidos.some(a => !l.ok.has(a)) ? { ...v, estado: 'con-fallas' } : v; });
    const todos = [...vivosConEstado, ...delLog].sort((a, b) => b.inicio.localeCompare(a.inicio)).slice(0, 10);
    res.json({ ok: true, envios: todos });
  });
  // Mails a los que ya les llegó un envío (para retomar uno cortado sin repetirle el mail a nadie).
  app.get('/api/mails/envio/:id/ok', requireAuth, soloAlyc, (req, res) => {
    const t = enviosDelLog()[req.params.id];
    if (!t) return res.status(404).json({ ok: false, error: 'Ese envío no existe.' });
    res.json({ ok: true, id: t.id, asunto: t.asunto, total: t.total, emails: [...t.ok] });
  });

  app.post('/api/mails/baja', requireAuth, soloAlyc, (req, res) => {
    const m = String((req.body || {}).email || '').trim().toLowerCase();
    if (!mailValido(m)) return res.status(400).json({ ok: false, error: 'Mail inválido.' });
    const s = leerBajas(); (req.body.quitar ? s.delete(m) : s.add(m)); guardarBajas(s);
    anotar({ ts: new Date().toISOString(), tipo: req.body.quitar ? 'alta' : 'baja', por: req.sesion.email, a: m });
    res.json({ ok: true, bajas: s.size });
  });
}

module.exports = { registrar, htmlMail, htmlVista, nombrePila, enviarUno, prepararHtmlPropio, leerContactos };
