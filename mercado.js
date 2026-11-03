// Datos de mercado para calcular el resultado por período:
//   · dólar MEP diario (argentinadatos.com)
//   · cierres diarios por especie: **BYMA primero**, data912 de respaldo
// Todo se guarda en mercado/ (gitignored) para no pedirlo de nuevo en cada consulta.

const fs = require('fs');
const path = require('path');
const axios = require('axios');

const DIR = path.join(__dirname, 'mercado');
const VIGENCIA_MS = 10 * 3600 * 1000;      // las series y el MEP se vuelven a bajar a las 10 horas
const NEGATIVO_MS = 24 * 3600 * 1000;      // una especie sin serie no se vuelve a buscar por un día
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'application/json' };

fs.mkdirSync(DIR, { recursive: true });
const leer = f => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch (e) { return null; } };
const guardar = (f, v) => { try { fs.writeFileSync(path.join(DIR, f), JSON.stringify(v)); } catch (e) { /* ignorar */ } };

// ---------- Dólar MEP ----------
let mepMem = null;
async function mepSerie() {
  if (mepMem && Date.now() - mepMem.ts < VIGENCIA_MS) return mepMem;
  let guardada = leer('_mep.json');
  if (guardada && Date.now() - guardada.ts < VIGENCIA_MS) { mepMem = guardada; return mepMem; }
  try {
    const r = await axios.get('https://api.argentinadatos.com/v1/cotizaciones/dolares/bolsa', { timeout: 20000, headers: HEADERS });
    const dias = {};
    r.data.forEach(x => { if (x.fecha && x.compra && x.venta) dias[x.fecha] = (x.compra + x.venta) / 2; });
    mepMem = { ts: Date.now(), dias, orden: Object.keys(dias).sort() };
    guardar('_mep.json', mepMem);
  } catch (e) {
    if (guardada) mepMem = guardada;       // sin conexión: se usa la última copia
    else throw e;
  }
  return mepMem;
}
// MEP de un día (o del último día anterior con cotización).
function mepEn(serie, fecha) {
  if (serie.dias[fecha]) return serie.dias[fecha];
  let ult = serie.orden[0];
  for (const f of serie.orden) { if (f <= fecha) ult = f; else break; }
  return serie.dias[ult];
}

// ---------- Cierres diarios de BYMA ----------
// BYMA es el mercado donde se operan estas especies, así que su cierre ES el precio de la rueda.
//
// Por qué va primero (medido el 03/11/2026, cuenta 1234): data912 **no tiene** los CEDEARs nuevos
// —IREN, NBIS y SNDK— y sin serie el valor al inicio del período caía a "lo último que operó un
// cliente de Equanima", que es un precio INTRADÍA y con comisiones adentro: quedó entre 4,7% y
// 13,7% POR ENCIMA del cierre real. Con la cartera valuada 5,36 millones de más al inicio, un día
// de +4,91 millones salía en pantalla como **−198.620**. BYMA devuelve los cierres exactos del
// homebroker al peso (INTC 19.860 · IREN 3.040 · NBIS 8.665 · SNDK 10.450 al 02/11).
//
// POST /bnown/seriesHistoricas/especies, `symbol` en SINGULAR. No tiene tope de antigüedad; el
// único límite es que cada pedido abarque 30 días o menos (el sitio lo valida con
// "interval_thirty_days"). `homogeneous: "0"` es la serie que OPERÓ: la homogénea resta hacia
// atrás los pagos posteriores y se reescribe cada vez que el papel paga, así que para valuar una
// tenencia a una fecha da un precio que nunca existió.
const BYMA_SERIES = 'https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/bnown/seriesHistoricas/especies';
const BYMA_HEADERS = {
  'Content-Type': 'application/json', Accept: 'application/json, text/plain, */*',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
  Referer: 'https://open.bymadata.com.ar/', Origin: 'https://open.bymadata.com.ar',
};
const BYMA_VENTANA = 30;                   // tope del endpoint, en días corridos
const bymaAgent = new (require("https").Agent)({ rejectUnauthorized: false });
const masDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// Cierres de una especie en la ventana de 30 días que termina en `hasta`. Lo que ya vino queda
// cacheado por ticker y las ventanas se acumulan: pedir otro período no vuelve a bajar lo mismo.
async function cierresBYMA(ticker, hasta) {
  const t = String(ticker || '').trim().toUpperCase();
  if (!t || /[^A-Z0-9.]/.test(t) || !/^\d{4}-\d{2}-\d{2}$/.test(String(hasta || ''))) return null;
  const archivo = 'by_' + t.replace(/[^A-Z0-9]/g, '_') + '.json';
  const g = leer(archivo) || { cierre: {}, rangos: {} };
  g.cierre = g.cierre || {}; g.rangos = g.rangos || {};
  const desde = masDias(hasta, -BYMA_VENTANA), clave = desde + "|" + hasta;
  // Una ventana que ya se pidió no se vuelve a pedir mientras siga vigente — tampoco si vino
  // vacía: "BYMA no tiene esta especie" es una respuesta y se respeta por un rato.
  if (!(g.rangos[clave] && Date.now() - g.rangos[clave] < VIGENCIA_MS)) {
    try {
      const r = await axios.post(BYMA_SERIES,
        { symbol: t, maturity: '2', fromDate: desde, toDate: hasta, homogeneous: '0', period: '1' },
        { headers: BYMA_HEADERS, timeout: 20000, httpsAgent: bymaAgent });
      ((r.data && r.data.data) || []).forEach(x => {
        const f = String(x.fecha || '').slice(0, 10), c = Number(x.precioCierre);
        if (/^\d{4}-\d{2}-\d{2}$/.test(f) && c > 0) g.cierre[f] = c;
      });
      g.rangos[clave] = Date.now();
      g.ts = Date.now();
      guardar(archivo, g);
    } catch (e) { /* sin BYMA queda lo cacheado, y después data912 */ }
  }
  const fechas = Object.keys(g.cierre).sort();
  return fechas.length ? { fechas, cierre: g.cierre } : null;
}

// ---------- Cierres diarios por especie ----------
const GRUPOS = ['stocks', 'cedears', 'bonds'];
const enCurso = {};
// Devuelve { fechas: [...ordenadas], cierre: { fecha: precio } } o null si data912 no tiene la especie.
async function cierresDe(ticker, origen = 'ar') {
  const t = String(ticker || '').trim();
  if (!t || /[^A-Za-z0-9.$]/.test(t)) return null;
  const archivo = (origen === 'us' ? 'hu_' : 'h_') + t.replace(/[^A-Za-z0-9]/g, '_') + '.json';
  const g = leer(archivo);
  if (g && Date.now() - g.ts < (g.fechas ? VIGENCIA_MS : NEGATIVO_MS)) return g.fechas ? g : null;
  const clave = origen + ':' + t;
  if (enCurso[clave]) return enCurso[clave];
  enCurso[clave] = (async () => {
    try {
      if (origen === 'us') {
        try {
          const r = await axios.get('https://data912.com/historical/usa_stocks/' + encodeURIComponent(t), { timeout: 15000, headers: HEADERS });
          const cierre = {};
          (r.data.dates || []).forEach((f, i) => { const c = r.data.prices[i]; if (c > 0) cierre[f] = c; });
          const fechas = Object.keys(cierre).sort();
          if (fechas.length) { const out = { ts: Date.now(), grupo: 'usa_stocks', fechas, cierre }; guardar(archivo, out); return out; }
        } catch (e) { /* sin serie */ }
        guardar(archivo, { ts: Date.now(), fechas: null });
        return null;
      }
      for (const grupo of GRUPOS) {
        try {
          const r = await axios.get(`https://data912.com/historical/${grupo}/${encodeURIComponent(t)}`, { timeout: 15000, headers: HEADERS });
          if (!Array.isArray(r.data) || !r.data.length) continue;
          const cierre = {};
          r.data.forEach(x => { if (x && x.date && x.c != null && x.c > 0) cierre[x.date] = x.c; });
          const fechas = Object.keys(cierre).sort();
          if (!fechas.length) continue;
          const out = { ts: Date.now(), grupo, fechas, cierre };
          guardar(archivo, out);
          return out;
        } catch (e) { /* siguiente grupo */ }
      }
      guardar(archivo, { ts: Date.now(), fechas: null });
      return null;
    } finally { delete enCurso[clave]; }
  })();
  return enCurso[clave];
}
// Último cierre de la serie con fecha <= la pedida (con la fecha a la que corresponde).
function cierreEn(serie, fecha) {
  if (!serie) return null;
  let lo = 0, hi = serie.fechas.length - 1, mejor = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (serie.fechas[m] <= fecha) { mejor = m; lo = m + 1; } else hi = m - 1; }
  if (mejor < 0) return null;
  const f = serie.fechas[mejor];
  return { fecha: f, precio: serie.cierre[f] };
}

module.exports = { mepSerie, mepEn, cierresDe, cierresBYMA, cierreEn };
