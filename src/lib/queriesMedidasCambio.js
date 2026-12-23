import { supabase } from '../supabaseClient'

// Supabase corta cada consulta a 1000 filas: el HC tiene ~2000, así que se
// lee por páginas (si no, faltarían cédulas y saldrían alertas falsas).
const PAGE = 1000
const CHUNK = 500

export async function tieneAcceso() {
  const { data, error } = await supabase.rpc('mc_tiene_acceso')
  if (error) return false
  return data === true
}

export async function getHCVigente() {
  const { data: cargas, error } = await supabase
    .from('mc_hc_cargas').select('*').eq('vigente', true)
    .order('created_at', { ascending: false }).limit(1)
  if (error) throw error
  if (!cargas?.length) return { carga: null, rows: [] }
  const carga = cargas[0]
  const rows = []
  for (let from = 0; ; from += PAGE) {
    const { data, error: e2 } = await supabase
      .from('mc_hc')
      .select('cedula,nombre,nro_personal,posicion,nombre_posicion,unidad_organizativa,ciudad,region,estatus')
      .eq('carga_id', carga.id).order('id').range(from, from + PAGE - 1)
    if (e2) throw e2
    rows.push(...data)
    if (data.length < PAGE) break
  }
  return { carga, rows }
}

// Sube un HC nuevo: se inserta completo y recién al final pasa a vigente;
// si algo falla a la mitad, el HC anterior sigue siendo el vigente.
export async function subirHC(rows, { fechaCorte, sourceFile }, onProgress) {
  const report = (m) => onProgress && onProgress(m)
  report('Creando la carga…')
  const { data: carga, error } = await supabase
    .from('mc_hc_cargas')
    .insert({ fecha_corte: fechaCorte, source_file: sourceFile, n_filas: rows.length, vigente: false })
    .select().single()
  if (error) throw new Error('No se pudo crear la carga: ' + error.message)

  try {
    for (let i = 0; i < rows.length; i += CHUNK) {
      report(`Guardando HC… ${Math.min(i + CHUNK, rows.length)} / ${rows.length}`)
      const batch = rows.slice(i, i + CHUNK).map((r) => ({ ...r, carga_id: carga.id }))
      const { error: e2 } = await supabase.from('mc_hc').insert(batch)
      if (e2) throw new Error('Error guardando el HC: ' + e2.message)
    }
  } catch (err) {
    await supabase.from('mc_hc_cargas').delete().eq('id', carga.id) // limpia la carga a medias
    throw err
  }

  report('Activando el HC nuevo…')
  const { error: e3 } = await supabase.from('mc_hc_cargas').update({ vigente: true }).eq('id', carga.id)
  if (e3) throw new Error('No se pudo activar el HC: ' + e3.message)
  await supabase.from('mc_hc_cargas').update({ vigente: false }).neq('id', carga.id)
  await supabase.from('mc_hc_cargas').delete().neq('id', carga.id) // borra cargas anteriores
  return carga
}

export async function listarLotes() {
  // Con el conteo de personas de cada lote; si la consulta con conteo falla, cae a la simple.
  const conteo = await supabase.from('mc_lotes').select('*, mc_medidas(count)').order('created_at', { ascending: false })
  if (!conteo.error) {
    return conteo.data.map(({ mc_medidas, ...l }) => ({ ...l, n_medidas: mc_medidas?.[0]?.count ?? 0 }))
  }
  const { data, error } = await supabase.from('mc_lotes').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function crearLote({ nombre, fechaEfectiva, hcCargaId }) {
  const { data, error } = await supabase
    .from('mc_lotes').insert({ nombre, fecha_efectiva: fechaEfectiva, hc_carga_id: hcCargaId || null })
    .select().single()
  if (error) throw error
  return data
}

export async function actualizarLote(id, patch) {
  const { error } = await supabase.from('mc_lotes').update(patch).eq('id', id)
  if (error) throw error
}

export async function listarMedidas(loteId) {
  const { data, error } = await supabase.from('mc_medidas').select('*').eq('lote_id', loteId).order('orden')
  if (error) throw error
  return data
}

export async function agregarMedida(loteId, fila) {
  const { data, error } = await supabase.from('mc_medidas').insert({ ...fila, lote_id: loteId }).select().single()
  if (error) throw error
  return data
}

// Inserta varias filas de una vez (pegado desde Excel). Devuelve las filas
// creadas, con su id, en el mismo orden.
export async function agregarMedidas(loteId, filas) {
  const creadas = []
  for (let i = 0; i < filas.length; i += CHUNK) {
    const batch = filas.slice(i, i + CHUNK).map((f) => ({ ...f, lote_id: loteId }))
    const { data, error } = await supabase.from('mc_medidas').insert(batch).select()
    if (error) throw error
    creadas.push(...data)
  }
  return creadas.sort((a, b) => a.orden - b.orden)
}

export async function actualizarMedida(id, patch) {
  const { error } = await supabase.from('mc_medidas').update(patch).eq('id', id)
  if (error) throw error
}

export async function eliminarMedidas(ids) {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await supabase.from('mc_medidas').delete().in('id', ids.slice(i, i + 100))
    if (error) throw error
  }
}

export async function vaciarLote(loteId) {
  const { error } = await supabase.from('mc_medidas').delete().eq('lote_id', loteId)
  if (error) throw error
}

export async function eliminarLote(id) {
  // las medidas del lote se borran solas (on delete cascade)
  const { error } = await supabase.from('mc_lotes').delete().eq('id', id)
  if (error) throw error
}

export async function eliminarMedida(id) {
  const { error } = await supabase.from('mc_medidas').delete().eq('id', id)
  if (error) throw error
}