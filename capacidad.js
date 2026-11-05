// Capacidad de las cuentas con caución tomadora: cuánto vale la cartera, cuánto cuenta como garantía (valor x aforo), cuánta plata se debe y
// qué tan apalancada está la cuenta. Es la planilla "Capacidad Cliente Caución Tomadora" calculada sola, con los precios de mercado de
// ahora y la deuda real de la cuenta corriente de Gallo. Solo la ALyC.
//
//   caución              = lo que la cuenta debe en su cuenta corriente (pesos, USD MEP y USD cable en negativo, pasado a pesos con el cambio de Gallo)
//   valor de cartera     = suma del importe de cada tenencia
//   capacidad aforada    = suma de importe x aforo de cada tenencia
//   margen               = capacidad aforada - caución   (negativo: la garantía no alcanza)
//   patrimonio neto      = valor de cartera + efectivo   (lo que informa Gallo como total de la cuenta: la caución entra restando)
//   apalancamiento       = caución / patrimonio neto     (la misma cuenta de la planilla)
const fs = require('fs');
const path = require('path');

const AFOROS = path.join(__dirname, 'aforos.json');
const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : 0; };
const LETRA = /^S\d{1,2}[A-Z]\d$/;

function leerAforos() {
  try { return JSON.parse(fs.readFileSync(AFOROS, 'utf8')); } catch (e) { return { defecto: 0.85, letras: 0.9, fondos: 0.95, especies: {} }; }
}

// De dónde sale el aforo de una especie: la planilla (exacto), una regla por tipo (letras, fondos) o el valor por defecto.
function aforoDe(t, tipoActivo, A) {
  const e = A.especies || {};
  const base = String(t || '').toUpperCase();
  if (e[base] != null) return { v: e[base], de: 'planilla' };
  if (LETRA.test(base)) return { v: A.letras, de: 'regla' };
  if (/fondos comunes/i.test(tipoActivo || '')) return { v: A.fondos, de: 'regla' };
  return { v: A.defecto, de: 'defecto' };
}

function calcular(cliente, p, A) {
  const detalle = (p.resumen || {}).Detalle || [];
  const deuda = { pesos: 0, usdMep: 0, usdCable: 0 };
  let caja = 0;
  detalle.filter(x => /Cuenta Corriente/i.test(x.Detalle || '')).forEach(x => {
    const imp = num(x.Importe);
    caja += imp;
    if (!(imp < 0)) return;
    if (/^pesos$/i.test(x.Moneda || '')) deuda.pesos += -imp; else if (/mep/i.test(x.Moneda || '')) deuda.usdMep += -imp; else deuda.usdCable += -imp;
  });
  const caucion = deuda.pesos + deuda.usdMep + deuda.usdCable;
  const tenencias = (p.activos || []).filter(a => a.ticker && num(a.cantidad) && num(a.importe)).map(a => {
    const q = num(a.cantidad), imp = num(a.importe), af = aforoDe(a.ticker, a.tipoActivo, A);
    return { t: a.ticker, n: a.especie, cantidad: q, precio: imp / q, importe: imp, aforo: af.v, aforoDe: af.de, capacidad: imp * af.v };
  }).sort((x, y) => y.importe - x.importe);
  const valor = tenencias.reduce((s, x) => s + x.importe, 0);
  // Una cuenta sin cartera, o con un saldo negativo de unos pocos pesos, no está tomando caución.
  if (!(valor > 0) || caucion < 100000 || caucion < valor * 0.005) return null;
  const capacidad = tenencias.reduce((s, x) => s + x.capacidad, 0);
  const patrimonio = valor + caja; // cartera + efectivo (el negativo es la caución, el positivo la plata que sí tiene)
  return {
    id: cliente.id, nombre: cliente.nombre, productor: cliente.productor || '',
    caucion, deuda, valor, capacidad, margen: capacidad - caucion, patrimonio,
    apalancamiento: patrimonio > 0 ? caucion / patrimonio : null,
    uso: capacidad > 0 ? caucion / capacidad : null,
    sinAforo: tenencias.filter(x => x.aforoDe === 'defecto').length,
    preciosAl: p.preciosAl || null,
    tenencias,
  };
}

function registrar(app, { requireAuth, comitentes, leerPortafolios }) {
  const soloAlyc = (req, res, next) => (req.sesion.rol === 'alyc' || req.sesion.rol === 'admin' ? next() : res.status(403).json({ ok: false, error: 'Solo la ALyC ve la capacidad de las cuentas' }));
  app.get('/api/capacidad', requireAuth, soloAlyc, async (req, res) => {
    try {
      const A = leerAforos(), port = leerPortafolios();
      const lista = await comitentes();
      const clientes = lista.map(c => (port[c.id] ? calcular(c, port[c.id], A) : null)).filter(Boolean)
        .sort((a, b) => (b.apalancamiento == null ? 1e9 : b.apalancamiento) - (a.apalancamiento == null ? 1e9 : a.apalancamiento));
      const suma = k => clientes.reduce((s, c) => s + c[k], 0);
      const total = { clientes: clientes.length, caucion: suma('caucion'), valor: suma('valor'), capacidad: suma('capacidad'), margen: suma('margen'), patrimonio: suma('patrimonio') };
      total.apalancamiento = total.patrimonio > 0 ? total.caucion / total.patrimonio : null;
      res.json({ ok: true, ts: Math.max(0, ...clientes.map(c => c.preciosAl || 0)) || Date.now(), total, clientes });
    } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e).slice(0, 200) }); }
  });
}

module.exports = { registrar, calcular, aforoDe, leerAforos };
