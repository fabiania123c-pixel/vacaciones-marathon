import * as XLSX from 'xlsx'
import { normCedula, normPosicion } from './parserHC'

export const STATUS_OPCIONES = ['SE MANTIENE', 'SE OCUPA', 'INTERCAMBIO']

// ── Índices del HC (se arman una vez al cargar la página) ─────────────────
// maestroPosiciones (opcional): lista de TODAS las posiciones creadas, vacantes
// incluidas ({ posicion, nombre_posicion, unidad_organizativa, ciudad }). El HC
// solo trae posiciones con alguien sentado, así que sin esta lista no se puede
// distinguir una vacante de una posición que falta crear.
export function buildIndex(hcRows, maestroPosiciones = []) {
  const byCedula = new Map()
  const byPosicion = new Map()
  const maestro = new Map()
  for (const m of maestroPosiciones) maestro.set(normPosicion(m.posicion), m)
  for (const r of hcRows) {
    const prev = byCedula.get(r.cedula)
    // si una cédula sale dos veces en el HC, gana la fila Activa
    if (!prev || (prev.estatus !== 'Activo' && r.estatus === 'Activo')) byCedula.set(r.cedula, r)
    if (r.posicion) {
      if (!byPosicion.has(r.posicion)) byPosicion.set(r.posicion, [])
      byPosicion.get(r.posicion).push(r)
    }
  }
  return { byCedula, byPosicion, maestro, tieneMaestro: maestro.size > 0 }
}

export function buscarPersona(idx, cedula) {
  return idx.byCedula.get(normCedula(cedula)) || null
}

export function buscarPosicion(idx, pos) {
  const arr = idx.byPosicion.get(normPosicion(pos))
  if (arr) return arr.find((r) => r.estatus === 'Activo') || arr[0]
  return idx.maestro.get(normPosicion(pos)) || null
}

// Columnas A–H del formato: lo que se llena solo al digitar la cédula.
export function datosActuales(p) {
  return {
    cedula: p.cedula,
    region: p.region,
    nombre: p.nombre,
    nro_personal: p.nro_personal,
    nro_posicion: p.posicion,
    posicion: p.nombre_posicion,
    centro_actual: p.unidad_organizativa, // igual que el Excel de hoy: Unidad Organizativa
  }
}

// Lo que se llena solo al digitar el No. Posición 2.
export function datosPosicionNueva(r) {
  return {
    posicion_nueva: r.nombre_posicion,
    centro_nuevo: r.unidad_organizativa,
    ciudad: r.ciudad,
  }
}

const esNumerica = (p) => /^\d+$/.test(p)

// ── Pegar varias personas a la vez ────────────────────────────────────────
const sinAcentos = (s) => String(s ?? '').toUpperCase().trim()
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ')

// "intercambio", "Se ocupa " → "INTERCAMBIO", "SE OCUPA". Lo que no reconoce
// lo deja en mayúsculas tal cual lo escribió la persona.
export function normalizarStatus(v) {
  if (v == null || String(v).trim() === '') return ''
  const n = sinAcentos(v)
  return STATUS_OPCIONES.find((s) => sinAcentos(s) === n) || String(v).trim().toUpperCase()
}

// Texto pegado desde Excel → filas. Una persona por línea; columnas en este
// orden: Cédula · No. Posición 2 · Status · Motivo · Observación. Solo la
// cédula es obligatoria. Separador: Tab (lo que pone Excel al copiar), ";" o
// 2+ espacios. Una primera línea con "CÉDULA" se toma como encabezado.
export function parsearPegado(texto) {
  const lineas = String(texto ?? '').split(/\r?\n/).filter((l) => l.trim())
  const filas = []
  const ignoradas = []
  lineas.forEach((linea, i) => {
    let celdas
    if (linea.includes('\t')) celdas = linea.split('\t')
    else if (linea.includes(';')) celdas = linea.split(';')
    else celdas = linea.trim().split(/\s{2,}/)
    celdas = celdas.map((c) => c.trim())
    const crudo = (celdas[0] || '').replace(/\s+/g, '')
    if (!/^\d{9,13}$/.test(crudo)) {
      if (!(i === 0 && sinAcentos(celdas[0]).includes('CEDULA'))) ignoradas.push({ linea: i + 1, texto: linea.trim() })
      return
    }
    filas.push({
      cedula: normCedula(crudo),
      pos2: normPosicion(celdas[1]),
      status: normalizarStatus(celdas[2]),
      motivo: (celdas[3] || '').trim(),
      observacion: (celdas[4] || '').trim(),
    })
  })
  return { filas, ignoradas }
}

// Una línea pegada → fila lista para guardar, con todo lo que el HC puede llenar.
export function filaDesdePegado(item, idx) {
  const p = buscarPersona(idx, item.cedula)
  const fila = { ...(p ? datosActuales(p) : { cedula: normCedula(item.cedula) }) }
  if (item.pos2) {
    fila.nro_posicion_2 = item.pos2
    const d = buscarPosicion(idx, item.pos2)
    if (d) Object.assign(fila, datosPosicionNueva(d))
  }
  if (item.status) fila.status_vacante = item.status
  if (item.motivo) fila.motivo = item.motivo
  if (item.observacion) fila.observacion = item.observacion
  return fila
}

// ── Llenado automático ────────────────────────────────────────────────────
// Devuelve [{ id, campo, valor }]. Solo propone en campos VACÍOS: lo que
// Sandy ya escribió nunca se pisa.
//  · STATUS = INTERCAMBIO cuando dos personas cruzan sus posiciones.
//  · OBSERVACIÓN = "REMPLAZA A <nombre>" cuando el motivo es "CUBRE VACANTE…"
//    y la posición destino hoy la ocupa alguien Activo que no sale en este
//    lote (la persona que se va). Así lo escriben hoy en los cambios reales:
//    primer nombre + primer apellido. Si la posición no está en el HC no hay
//    de dónde sacar el nombre, y no se propone nada.
// ── Subir el Excel grande de Medidas de Cambio ────────────────────────────
// Lee la hoja de cambios por NOMBRE de encabezado (no por letra de columna).
// De cada fila toma lo que Sandy digitó (cédula, status, No. Posición 2, OBS.,
// vigencia, motivo, observación). Lo demás (A–H y posición nueva/centro/ciudad)
// se recalcula con el HC de la app; los valores del archivo solo sirven de
// respaldo si la cédula o la posición no están en el HC.
const claveEnc = (s) => sinAcentos(s).replace(/[.]/g, '').replace(/\s+/g, ' ').trim()
const limpio = (v) => (v == null ? '' : String(v).trim())

const COLUMNAS_CAMBIOS = {
  region: 'REGION', cedula: 'CEDULA', nombre: 'NOMBRE', nro_personal: 'NO PERSONAL',
  nro_posicion: 'NO POSICION', posicion: 'POSICION', centro_actual: 'CENTRO DE OPERACION ACTUAL',
  status: 'STATUS VACANTE', pos2: 'NO POSICION 2', obs_posicion: 'OBS POSICION',
  posicion_nueva: 'POSICION NUEVA', vigencia: 'VIGENCIA POSICION',
  centro_nuevo: 'CENTRO DE OPERACION NUEVO', ciudad: 'CIUDAD',
  motivo: 'MOTIVO DE MEDIDA', observacion: 'OBSERVACION',
}

function ubicarHojaCambios(wb) {
  const candidatas = [...wb.SheetNames].sort((a, b) => (/CAMBIO/i.test(b) ? 1 : 0) - (/CAMBIO/i.test(a) ? 1 : 0))
  for (const nombre of candidatas) {
    const filas = XLSX.utils.sheet_to_json(wb.Sheets[nombre], { header: 1, defval: '', raw: true })
    for (let i = 0; i < Math.min(filas.length, 12); i++) {
      const claves = filas[i].map(claveEnc)
      if (claves.includes('CEDULA') && claves.includes('NO POSICION 2')) return { nombre, filas, filaEnc: i, claves }
    }
  }
  return null
}

export function parsearLibroCambios(wb) {
  const hoja = ubicarHojaCambios(wb)
  if (!hoja) return null
  const col = {}
  for (const [campo, enc] of Object.entries(COLUMNAS_CAMBIOS)) col[campo] = hoja.claves.indexOf(enc)
  const val = (r, campo) => (col[campo] >= 0 ? limpio(r[col[campo]]) : '')

  const filas = [], ignoradas = [], repetidasEnArchivo = []
  const vistas = new Map()
  for (let i = hoja.filaEnc + 1; i < hoja.filas.length; i++) {
    const r = hoja.filas[i]
    const crudo = val(r, 'cedula').replace(/\s+/g, '')
    if (!crudo) continue // fila vacía de la plantilla
    const nroFila = i + 1
    if (!/^\d{9,13}$/.test(crudo)) { ignoradas.push({ fila: nroFila, texto: crudo }); continue }
    const cedula = normCedula(crudo)
    if (vistas.has(cedula)) { repetidasEnArchivo.push({ fila: nroFila, cedula, primera: vistas.get(cedula) }); continue }
    vistas.set(cedula, nroFila)
    filas.push({
      fila: nroFila,
      cedula,
      pos2: normPosicion(val(r, 'pos2')),
      status: normalizarStatus(val(r, 'status')),
      motivo: val(r, 'motivo'),
      observacion: val(r, 'observacion'),
      obs_posicion: val(r, 'obs_posicion'),
      vigencia: val(r, 'vigencia'),
      respaldo: {
        region: val(r, 'region'), nombre: val(r, 'nombre'), nro_personal: val(r, 'nro_personal'),
        nro_posicion: normPosicion(val(r, 'nro_posicion')), posicion: val(r, 'posicion'),
        centro_actual: val(r, 'centro_actual'), posicion_nueva: val(r, 'posicion_nueva'),
        centro_nuevo: val(r, 'centro_nuevo'), ciudad: val(r, 'ciudad'),
      },
    })
  }
  return { hoja: hoja.nombre, filas, ignoradas, repetidasEnArchivo }
}

export async function parsearArchivoCambios(file) {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array' })
  return parsearLibroCambios(wb)
}

export function filaDesdeArchivo(item, idx) {
  const fila = filaDesdePegado(item, idx)
  const r = item.respaldo || {}
  // El HC manda; el archivo solo rellena lo que el HC no trae (cédula fuera del HC,
  // o personas de temporada sin No. de personal / posición en el HC).
  for (const k of ['region', 'nombre', 'nro_personal', 'nro_posicion', 'posicion', 'centro_actual']) {
    if (!fila[k] && r[k]) fila[k] = r[k]
  }
  if (item.pos2) {
    for (const k of ['posicion_nueva', 'centro_nuevo', 'ciudad']) if (!fila[k] && r[k]) fila[k] = r[k]
  }
  if (item.obs_posicion) fila.obs_posicion = item.obs_posicion
  if (item.vigencia) fila.vigencia_posicion = item.vigencia
  return fila
}

export function nombreCorto(nombre) {
  const t = String(nombre || '').trim().split(/\s+/).filter(Boolean)
  if (t.length >= 4) return `${t[0]} ${t[2]}`
  if (t.length === 3) return `${t[0]} ${t[1]}`
  return t.join(' ')
}

export function sugerirAutomaticos(medidas, idx) {
  const out = []
  const enLote = new Set(medidas.map((m) => normCedula(m.cedula)))
  for (const m of medidas) {
    const pos = normPosicion(m.nro_posicion)
    const pos2 = normPosicion(m.nro_posicion_2)

    if (!m.status_vacante && esNumerica(pos) && esNumerica(pos2)) {
      const par = medidas.find((o) => o.id !== m.id
        && normPosicion(o.nro_posicion) === pos2
        && normPosicion(o.nro_posicion_2) === pos)
      if (par) out.push({ id: m.id, campo: 'status_vacante', valor: 'INTERCAMBIO' })
    }

    if (!m.observacion && esNumerica(pos2) && /^CUBRE VACANTE/i.test(String(m.motivo || '').trim())) {
      const salen = (idx.byPosicion.get(pos2) || [])
        .filter((r) => r.estatus === 'Activo' && !enLote.has(r.cedula))
      if (salen.length) {
        out.push({ id: m.id, campo: 'observacion', valor: 'REMPLAZA A ' + salen.map((r) => nombreCorto(r.nombre)).join(' / ') })
      }
    }
  }
  return out
}

// Aplica las sugerencias a la lista. Devuelve la lista nueva y los cambios
// agrupados por id, para guardarlos en la base y marcarlos en pantalla.
export function aplicarAutomaticos(medidas, idx) {
  const sug = sugerirAutomaticos(medidas, idx)
  if (!sug.length) return { lista: medidas, cambios: new Map() }
  const cambios = new Map()
  for (const s of sug) {
    if (!cambios.has(s.id)) cambios.set(s.id, {})
    cambios.get(s.id)[s.campo] = s.valor
  }
  const lista = medidas.map((m) => (cambios.has(m.id) ? { ...m, ...cambios.get(m.id) } : m))
  return { lista, cambios }
}

// ── Validación del lote ───────────────────────────────────────────────────
// Devuelve Map(id de medida → [{ nivel: 'error'|'aviso', codigo, msg }]).
// Nada bloquea: solo informa. (Lo único que se bloquea es agregar dos veces
// la misma cédula, y eso se controla al agregar.)
export function validarLote(medidas, idx) {
  const out = new Map()
  const add = (id, nivel, codigo, msg) => {
    if (!out.has(id)) out.set(id, [])
    out.get(id).push({ nivel, codigo, msg })
  }
  const porCedula = new Map(medidas.map((m) => [normCedula(m.cedula), m]))
  const destinos = new Map()
  for (const m of medidas) {
    const p = normPosicion(m.nro_posicion_2)
    if (!esNumerica(p)) continue // "CREAR POSICIÓN" se repite a propósito
    if (!destinos.has(p)) destinos.set(p, [])
    destinos.get(p).push(m)
  }

  for (const m of medidas) {
    const persona = buscarPersona(idx, m.cedula)
    if (!persona) {
      add(m.id, 'error', 'CEDULA_NO_HC', 'La cédula no está en el HC (ingreso nuevo o cédula mal digitada)')
    } else if (persona.estatus && persona.estatus !== 'Activo') {
      add(m.id, 'aviso', 'PASIVO', `La persona figura como ${persona.estatus} en el HC`)
    }
    if (persona && !normPosicion(m.nro_posicion)) {
      add(m.id, 'aviso', 'SIN_POSICION_ACTUAL', 'La persona no tiene No. de posición en el HC (¿temporada?). Completar a mano si aplica')
    }

    const pos2 = normPosicion(m.nro_posicion_2)
    if (!pos2) continue

    if (!esNumerica(pos2)) {
      if (/CREAR/i.test(pos2)) add(m.id, 'aviso', 'POR_CREAR', 'Marcada para crear: la posición aún no existe')
      else add(m.id, 'aviso', 'POSICION_NO_NUMERICA', `"${pos2}" no es un número de posición`)
      continue
    }

    const dest = buscarPosicion(idx, pos2)
    if (!dest) {
      if (idx.tieneMaestro) {
        add(m.id, 'error', 'POSICION_NO_CREADA', `Posición ${pos2} no creada: no está en el HC ni en el listado de posiciones`)
      } else {
        add(m.id, 'aviso', 'POSICION_NO_EN_HC', `Posición ${pos2} no aparece en el HC: puede estar vacante o no creada. Verificar`)
      }
    }
    if (pos2 === normPosicion(m.nro_posicion)) {
      add(m.id, 'aviso', 'MISMA_POSICION', 'Ya ocupa esa posición')
    }
    const mismos = destinos.get(pos2) || []
    if (mismos.length > 1) {
      add(m.id, 'error', 'DESTINO_REPETIDO', `La posición ${pos2} está asignada a ${mismos.length} personas en este lote`)
    }
    const ocupantes = (idx.byPosicion.get(pos2) || [])
      .filter((r) => r.estatus === 'Activo' && r.cedula !== normCedula(m.cedula))
      .filter((r) => !porCedula.has(r.cedula))
    if (ocupantes.length) {
      add(m.id, 'aviso', 'DESTINO_OCUPADO', `Hoy la ocupa ${ocupantes.map((o) => o.nombre).join(' / ')}, que no sale en este lote`)
    }
    if (m.status_vacante === 'INTERCAMBIO') {
      const par = medidas.find((o) => o.id !== m.id
        && normPosicion(o.nro_posicion_2) === normPosicion(m.nro_posicion)
        && normPosicion(o.nro_posicion) === pos2)
      if (!par) add(m.id, 'aviso', 'INTERCAMBIO_SIN_PAR', 'INTERCAMBIO sin la otra persona en el lote')
    }
  }
  return out
}

export function resumenAlertas(alertas) {
  let errores = 0
  let avisos = 0
  for (const lista of alertas.values()) {
    for (const a of lista) { if (a.nivel === 'error') errores++; else avisos++ }
  }
  return { errores, avisos }
}

// ── Export al formato de "CAMBIOS PERSONAL 1 DIC" ─────────────────────────
const MESES_ABR = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC']

function partes(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-')
  return { y, m, d }
}

export const ENCABEZADOS = [
  'REGION', 'CEDULA', 'NOMBRE', 'No personal', 'No. Posición', 'Posición', 'Centro de Operación actual',
  'STATUS VACANTE', 'No. Posición 2', 'OBS. POSICION', 'posición NUEVA', 'VIGENCIA POSICION',
  'Centro de Operación Nuevo', 'CIUDAD', 'MOTIVO DE MEDIDA', 'OBSERVACION',
]

export function construirHoja(medidas, { fechaCorte, fechaEfectiva }) {
  const c = partes(fechaCorte)
  const e = partes(fechaEfectiva)
  const aoa = []
  aoa.push(['MEDIDAS DE CAMBIO COLECTIVAS TIENDAS RETAIL'])
  aoa.push([])
  const fila3 = new Array(16).fill(null)
  fila3[0] = `SITUACION ACTUAL HASTA ${c.d}.${c.m}.${c.y.slice(2)}`
  fila3[8] = `CAMBIO A REALIZAR ${e.d}.${e.m}.${e.y}`
  aoa.push(fila3)
  aoa.push(ENCABEZADOS)
  const t = (v) => (v == null || v === '' ? null : String(v))
  for (const m of medidas) {
    aoa.push([
      t(m.region), t(m.cedula), t(m.nombre), t(m.nro_personal), t(m.nro_posicion), t(m.posicion), t(m.centro_actual),
      t(m.status_vacante), t(m.nro_posicion_2), t(m.obs_posicion), t(m.posicion_nueva), t(m.vigencia_posicion),
      t(m.centro_nuevo), t(m.ciudad), t(m.motivo), t(m.observacion),
    ])
  }
  return aoa
}

export function construirLibro(medidas, opts) {
  const ws = XLSX.utils.aoa_to_sheet(construirHoja(medidas, opts))
  ws['!merges'] = [
    { s: { r: 2, c: 0 }, e: { r: 2, c: 7 } },
    { s: { r: 2, c: 8 }, e: { r: 2, c: 15 } },
  ]
  ws['!cols'] = [10, 13, 36, 11, 12, 28, 34, 15, 13, 16, 28, 20, 34, 14, 30, 34].map((wch) => ({ wch }))
  const wb = XLSX.utils.book_new()
  const e = partes(opts.fechaEfectiva)
  XLSX.utils.book_append_sheet(wb, ws, `CAMBIO ${e.d}${e.m}${e.y}`)
  return wb
}

export function nombreArchivo(fechaEfectiva) {
  const e = partes(fechaEfectiva)
  return `CAMBIOS_PERSONAL_${Number(e.d)}_${MESES_ABR[Number(e.m) - 1]}_${e.y}.xlsx`
}

export function descargarExcel(medidas, opts) {
  XLSX.writeFile(construirLibro(medidas, opts), nombreArchivo(opts.fechaEfectiva))
}