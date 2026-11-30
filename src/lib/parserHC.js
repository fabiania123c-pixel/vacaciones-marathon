import * as XLSX from 'xlsx'

function norm(s) {
  if (s == null) return ''
  return s.toString().toUpperCase().trim()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
}

// Cédula siempre como texto de 10 dígitos. El Excel de cambios a veces la trae
// como número (se pierde el cero inicial) o con espacios; el HC la trae como
// texto. Sin normalizar, el cruce falla en silencio.
export function normCedula(v) {
  if (v == null) return ''
  const s = String(v).replace(/\s+/g, '')
  if (/^\d{1,9}$/.test(s)) return s.padStart(10, '0')
  return s
}

// Los números de posición vienen como texto en el HC y como número en el
// Excel de cambios (21852 vs '21852'). Los comparamos siempre como texto.
export function normPosicion(v) {
  if (v == null) return ''
  return String(v).trim().replace(/\.0+$/, '')
}

function aISO(d) {
  if (!(d instanceof Date) || isNaN(d)) return null
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function detectarEncabezado(rows) {
  for (let r = 0; r < Math.min(6, rows.length); r++) {
    const h = (rows[r] || []).map(norm)
    if (h.includes('NOMBRE POSICION') && h.includes('ESTATUS')) return { idx: r, headers: h }
  }
  return null
}

// Lee el HC por NOMBRE de encabezado, no por letra de columna: el HC que baja
// de SAP no siempre trae las mismas columnas ni en el mismo orden (el HC
// dentro del .xlsm tiene una columna auxiliar extra al inicio).
export function parseHCWorkbook(wb) {
  let hoja = null
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: null })
    const enc = detectarEncabezado(rows)
    if (enc) { hoja = { sn, rows, ...enc }; break }
  }
  if (!hoja) {
    throw new Error('No encontré el encabezado del HC (busco las columnas "Nombre posición" y "Estatus").')
  }
  const { headers, rows, idx } = hoja
  const col = {
    cedula: headers.indexOf('CEDULA') >= 0 ? headers.indexOf('CEDULA') : headers.indexOf('NUMERO ID'),
    nombre: headers.indexOf('NUMERO DE PERSONAL'), // en el HC esta columna trae el NOMBRE
    nroPersonal: headers.findIndex((h) => h.includes('PERS.')),
    posicion: headers.indexOf('POSICION'),
    nombrePosicion: headers.indexOf('NOMBRE POSICION'),
    unidad: headers.indexOf('UNIDAD ORGANIZATIVA'),
    ciudad: headers.indexOf('CIUDAD'),
    region: headers.indexOf('REGION'),
    estatus: headers.indexOf('ESTATUS'),
    fechaActual: headers.indexOf('FECHA ACTUAL'),
  }
  const faltan = ['cedula', 'nombre', 'nroPersonal', 'posicion', 'nombrePosicion', 'unidad', 'ciudad', 'region', 'estatus']
    .filter((k) => col[k] < 0)
  if (faltan.length) throw new Error('Al HC le faltan columnas: ' + faltan.join(', '))

  const out = []
  let sinCiudadRegion = 0
  let sinPosicion = 0
  let fechaSugerida = null
  for (let r = idx + 1; r < rows.length; r++) {
    const row = rows[r]
    if (!row) continue
    const cedula = normCedula(row[col.cedula])
    if (!cedula) continue
    const s = (i) => (row[i] == null ? '' : String(row[i]).trim())
    const reg = {
      cedula,
      nombre: s(col.nombre),
      nro_personal: s(col.nroPersonal),
      posicion: normPosicion(row[col.posicion]),
      nombre_posicion: s(col.nombrePosicion),
      unidad_organizativa: s(col.unidad),
      ciudad: s(col.ciudad),
      region: s(col.region),
      estatus: s(col.estatus),
    }
    if (!reg.posicion) sinPosicion++
    if (!reg.ciudad || !reg.region) sinCiudadRegion++
    out.push(reg)
    if (!fechaSugerida && col.fechaActual >= 0) fechaSugerida = aISO(row[col.fechaActual])
  }
  if (out.length === 0) throw new Error('El HC no tiene filas con cédula.')
  return { rows: out, sinCiudadRegion, sinPosicion, hoja: hoja.sn, fechaSugerida }
}

export async function parseHCFile(file) {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array', cellDates: true })
  return parseHCWorkbook(wb)
}