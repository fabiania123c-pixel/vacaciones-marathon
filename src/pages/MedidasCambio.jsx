import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../supabaseClient'
import { parseHCFile, normCedula } from '../lib/parserHC'
import {
  buildIndex, buscarPersona, buscarPosicion, datosActuales, datosPosicionNueva,
  validarLote, resumenAlertas, descargarExcel, STATUS_OPCIONES,
  parsearPegado, filaDesdePegado, aplicarAutomaticos,
  parsearArchivoCambios, filaDesdeArchivo,
} from '../lib/medidasCambio'
import {
  getHCVigente, subirHC, listarLotes, crearLote, actualizarLote,
  listarMedidas, agregarMedida, agregarMedidas, actualizarMedida, eliminarMedida,
  vaciarLote, eliminarLote,
} from '../lib/queriesMedidasCambio'

const MOTIVOS = [
  'CAMBIO DE POSICIÓN', 'CAMBIO DE POSICIÓN TEMPORADA', 'CAMBIO ENTRE TIENDA', 'CAMBIO DE SUPERVISION',
  'CUBRE VACANTE', 'CUBRE VACANTE DE JEFATURA', 'ASCENSO', 'CAMBIO SOLO MES DE DICIEMBRE',
]

const C = {
  crit: 'var(--crit, #ff7b72)',
  warn: 'var(--warn, #e3b341)',
  good: 'var(--good, #8ecf8e)',
  accent: 'var(--accent, #6b8bff)',
  muted: 'var(--muted, #8b93a7)',
  line: 'var(--line, #2a3150)',
}

const inp = {
  background: 'transparent', color: 'inherit', border: `1px solid ${C.line}`, borderRadius: 6,
  padding: '5px 7px', font: 'inherit', fontSize: 13, width: '100%', boxSizing: 'border-box',
}
const th = { textAlign: 'left', fontSize: 11, letterSpacing: '.04em', padding: '8px 6px', color: C.muted, whiteSpace: 'nowrap', position: 'sticky', top: 0 }
const td = { padding: '5px 4px', verticalAlign: 'top', fontSize: 13 }

function fmt(iso) {
  if (!iso) return '—'
  const [y, m, d] = String(iso).slice(0, 10).split('-')
  return `${d}.${m}.${y}`
}
const hoyISO = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function MedidasCambio() {
  const [hc, setHc] = useState({ carga: null, rows: [] })
  const [cargando, setCargando] = useState(true)
  const [error, setError] = useState(null)

  const [hcNuevo, setHcNuevo] = useState(null) // { parsed, fecha, fileName }
  const [hcEstado, setHcEstado] = useState(null)
  const [mostrarSubirHC, setMostrarSubirHC] = useState(false)

  const [lotes, setLotes] = useState([])
  const [loteId, setLoteId] = useState(null)
  const [nuevoLoteFecha, setNuevoLoteFecha] = useState('')
  const [mostrarNuevoLote, setMostrarNuevoLote] = useState(false)

  const [medidas, setMedidas] = useState([])
  const [cedulaInput, setCedulaInput] = useState('')
  const [aviso, setAviso] = useState(null) // { texto, ok, permiteAgregar, cedula }

  // Pegado masivo y campos que llenó el sistema solo
  const [mostrarPegar, setMostrarPegar] = useState(false)
  const [pegado, setPegado] = useState('')
  const [pegadoMsg, setPegadoMsg] = useState(null) // { texto, tipo: 'ok' | 'warn' }
  const [autoSet, setAutoSet] = useState(() => new Set()) // "idMedida:campo"
  const [subiendoArchivo, setSubiendoArchivo] = useState(false)

  const idx = useMemo(() => buildIndex(hc.rows), [hc.rows])
  const alertas = useMemo(() => validarLote(medidas, idx), [medidas, idx])
  const resumen = useMemo(() => resumenAlertas(alertas), [alertas])
  const lote = lotes.find((l) => l.id === loteId) || null

  const cargarHC = useCallback(async () => {
    const data = await getHCVigente()
    setHc(data)
    return data
  }, [])

  useEffect(() => {
    let vivo = true
    ;(async () => {
      try {
        const [, ls] = await Promise.all([cargarHC(), listarLotes()])
        if (!vivo) return
        setLotes(ls)
        if (ls.length) setLoteId(ls[0].id)
      } catch (e) {
        if (vivo) setError(e.message || 'No se pudo cargar. ¿Corriste el SQL en Supabase?')
      } finally {
        if (vivo) setCargando(false)
      }
    })()
    return () => { vivo = false }
  }, [cargarHC])

  useEffect(() => {
    if (!loteId) { setMedidas([]); return }
    let vivo = true
    listarMedidas(loteId)
      .then((ms) => { if (vivo) setMedidas(ms) })
      .catch((e) => vivo && setError(e.message))
    return () => { vivo = false }
  }, [loteId])

  // ── HC ──────────────────────────────────────────────────────────────────
  async function onArchivoHC(file) {
    if (!file) return
    setError(null)
    setHcEstado('Leyendo el HC…')
    try {
      const parsed = await parseHCFile(file)
      setHcNuevo({ parsed, fecha: parsed.fechaSugerida || hoyISO(), fileName: file.name })
      setHcEstado(null)
    } catch (e) {
      setHcEstado(null)
      setError(e.message || 'No se pudo leer el HC.')
    }
  }

  async function guardarHC() {
    if (!hcNuevo) return
    setError(null)
    try {
      await subirHC(hcNuevo.parsed.rows, { fechaCorte: hcNuevo.fecha, sourceFile: hcNuevo.fileName }, setHcEstado)
      await cargarHC()
      setHcNuevo(null)
      setHcEstado(null)
      setMostrarSubirHC(false)
    } catch (e) {
      setHcEstado(null)
      setError(e.message)
    }
  }

  // ── Lotes ───────────────────────────────────────────────────────────────
  async function onCrearLote() {
    if (!nuevoLoteFecha) return
    try {
      const l = await crearLote({ nombre: `Cambio ${fmt(nuevoLoteFecha)}`, fechaEfectiva: nuevoLoteFecha, hcCargaId: hc.carga?.id })
      setLotes((ls) => [l, ...ls])
      setLoteId(l.id)
      setMostrarNuevoLote(false)
      setNuevoLoteFecha('')
    } catch (e) { setError(e.message) }
  }

  async function onCambiarFechaLote(fecha) {
    if (!lote || !fecha) return
    setLotes((ls) => ls.map((l) => (l.id === lote.id ? { ...l, fecha_efectiva: fecha, nombre: `Cambio ${fmt(fecha)}` } : l)))
    try { await actualizarLote(lote.id, { fecha_efectiva: fecha, nombre: `Cambio ${fmt(fecha)}` }) } catch (e) { setError(e.message) }
  }

  // ── Cédula → llena A–H ──────────────────────────────────────────────────
  async function agregar(ced, { igual = false } = {}) {
    const c = normCedula(ced)
    if (!c) return
    setError(null)
    if (!lote) { setAviso({ texto: 'Primero crea un lote con la fecha del cambio.' }); return }
    if (medidas.some((m) => normCedula(m.cedula) === c)) {
      setAviso({ texto: `La cédula ${c} ya está en este lote: no se agrega dos veces.` })
      return
    }
    const p = buscarPersona(idx, c)
    if (!p && !igual) {
      setAviso({ texto: `La cédula ${c} no está en el HC vigente. Revisa que esté bien digitada; si es un ingreso nuevo puedes agregarla igual.`, permiteAgregar: true, cedula: c })
      return
    }
    try {
      const nueva = await agregarMedida(lote.id, { orden: medidas.length, ...(p ? datosActuales(p) : { cedula: c }) })
      setMedidas(conAutomaticos([...medidas, nueva]).lista)
      setCedulaInput('')
      setAviso(p ? null : { texto: 'Agregada sin datos del HC: completa las columnas de la izquierda a mano.', ok: true })
    } catch (e) {
      setError(e.message)
    }
  }

  // ── Edición de celdas ───────────────────────────────────────────────────
  // Si la persona edita un campo que había llenado el sistema, deja de marcarse.
  const editar = (id, campo, valor) => {
    setMedidas((ms) => ms.map((m) => (m.id === id ? { ...m, [campo]: valor } : m)))
    setAutoSet((s) => {
      const k = `${id}:${campo}`
      if (!s.has(k)) return s
      const n = new Set(s)
      n.delete(k)
      return n
    })
  }

  async function guardar(id, patch) {
    try { await actualizarMedida(id, patch) } catch (e) { setError(e.message) }
  }

  // Llenado automático (INTERCAMBIO, REMPLAZA A…): solo campos vacíos. Se
  // guarda en la base y se marca en pantalla para que se note y se pueda cambiar.
  function conAutomaticos(lista) {
    const { lista: nueva, cambios } = aplicarAutomaticos(lista, idx)
    let cantidad = 0
    if (cambios.size) {
      setAutoSet((s) => {
        const n = new Set(s)
        cambios.forEach((patch, id) => Object.keys(patch).forEach((k) => n.add(`${id}:${k}`)))
        return n
      })
      cambios.forEach((patch, id) => {
        cantidad += Object.keys(patch).length
        guardar(id, patch)
      })
    }
    return { lista: nueva, cantidad }
  }

  function guardarCampo(m, campo, valor) {
    guardar(m.id, { [campo]: valor === '' ? null : valor })
    // el motivo "CUBRE VACANTE" habilita la sugerencia "REMPLAZA A …"
    if (campo === 'motivo') {
      setMedidas(conAutomaticos(medidas.map((x) => (x.id === m.id ? { ...x, motivo: valor } : x))).lista)
    }
  }

  // Al terminar de escribir el No. Posición 2: se autollenan posición nueva,
  // centro nuevo y ciudad (si la posición está en el HC).
  function guardarPos2(m, valor) {
    const v = valor.trim()
    const patch = { nro_posicion_2: v || null }
    const dest = v ? buscarPosicion(idx, v) : null
    if (dest) Object.assign(patch, datosPosicionNueva(dest))
    guardar(m.id, patch)
    setMedidas(conAutomaticos(medidas.map((x) => (x.id === m.id ? { ...x, ...patch } : x))).lista)
  }

  // Pegar varias personas a la vez desde Excel.
  // Agrega varias personas de una vez (lista pegada o archivo completo) y resume qué pasó.
  async function agregarItems(items, filaFn, { lineasMalas = 0, repetidasArchivo = 0, etiquetaMalas = 'líneas sin cédula válida' } = {}) {
    const ya = new Set(medidas.map((m) => normCedula(m.cedula)))
    const nuevas = []
    let yaEstaban = 0
    for (const it of items) {
      if (ya.has(it.cedula)) { yaEstaban++; continue }
      ya.add(it.cedula)
      nuevas.push({ orden: medidas.length + nuevas.length, ...filaFn(it, idx) })
    }
    if (!nuevas.length) {
      setPegadoMsg({ texto: 'Todas esas cédulas ya estaban en el lote.', tipo: 'warn' })
      return false
    }
    const creadas = await agregarMedidas(lote.id, nuevas)
    const r = conAutomaticos([...medidas, ...creadas])
    setMedidas(r.lista)
    const sinHC = creadas.filter((m) => !buscarPersona(idx, m.cedula)).length
    const partes = [`Se agregaron ${creadas.length} ${creadas.length === 1 ? 'persona' : 'personas'}.`]
    if (yaEstaban) partes.push(`${yaEstaban} ya estaban en el lote: no se repitieron.`)
    if (repetidasArchivo) partes.push(`${repetidasArchivo} cédula${repetidasArchivo === 1 ? '' : 's'} repetida${repetidasArchivo === 1 ? '' : 's'} dentro del archivo: se usó solo la primera.`)
    if (lineasMalas) partes.push(`${lineasMalas} ${etiquetaMalas}: no se agregaron.`)
    if (sinHC) partes.push(`${sinHC} ${sinHC === 1 ? 'cédula no está' : 'cédulas no están'} en el HC: revísalas en rojo.`)
    if (r.cantidad) partes.push(`El sistema llenó ${r.cantidad} ${r.cantidad === 1 ? 'campo' : 'campos'} solo (borde azul punteado): revísalos.`)
    setPegadoMsg({ texto: partes.join(' '), tipo: sinHC || lineasMalas || repetidasArchivo ? 'warn' : 'ok' })
    return true
  }

  async function pegarLista() {
    setError(null)
    if (!lote) { setPegadoMsg({ texto: 'Primero crea un lote con la fecha del cambio.', tipo: 'warn' }); return }
    const { filas, ignoradas } = parsearPegado(pegado)
    if (!filas.length) {
      setPegadoMsg({ texto: 'No encontré ninguna cédula. Pega una persona por línea, con la cédula primero.', tipo: 'warn' })
      return
    }
    try {
      if (await agregarItems(filas, filaDesdePegado, { lineasMalas: ignoradas.length })) setPegado('')
    } catch (e) { setError(e.message) }
  }

  async function subirArchivoCambios(file) {
    if (!file) return
    setError(null)
    if (!lote) { setPegadoMsg({ texto: 'Primero crea un lote con la fecha del cambio.', tipo: 'warn' }); return }
    setSubiendoArchivo(true)
    setPegadoMsg({ texto: `Leyendo ${file.name}…`, tipo: 'ok' })
    try {
      const r = await parsearArchivoCambios(file)
      if (!r) {
        setPegadoMsg({ texto: 'No encontré la hoja de cambios. Debe tener las columnas CÉDULA y No. Posición 2 (como en el archivo de Medidas de Cambio).', tipo: 'warn' })
        return
      }
      if (!r.filas.length) {
        setPegadoMsg({ texto: `La hoja "${r.hoja}" no tiene ninguna cédula digitada.`, tipo: 'warn' })
        return
      }
      await agregarItems(r.filas, filaDesdeArchivo, {
        lineasMalas: r.ignoradas.length, repetidasArchivo: r.repetidasEnArchivo.length, etiquetaMalas: 'filas con cédula inválida',
      })
    } catch (e) {
      setError(e.message || 'No se pudo leer el archivo.')
    } finally { setSubiendoArchivo(false) }
  }

  async function quitar(m) {
    if (!window.confirm(`¿Quitar a ${m.nombre || m.cedula} de este lote?`)) return
    try {
      await eliminarMedida(m.id)
      setMedidas((ms) => ms.filter((x) => x.id !== m.id))
    } catch (e) { setError(e.message) }
  }

  async function onVaciarLote() {
    if (!lote || !medidas.length) return
    if (!window.confirm(`¿Vaciar "${lote.nombre || fmt(lote.fecha_efectiva)}"? Se quitan las ${medidas.length} personas del lote para empezar de cero. El lote y su fecha se mantienen.`)) return
    try {
      await vaciarLote(lote.id)
      setMedidas([])
      setAutoSet(new Set())
      setPegadoMsg(null)
      setAviso(null)
    } catch (e) { setError(e.message) }
  }

  async function onEliminarLote() {
    if (!lote) return
    if (!window.confirm(`¿Eliminar el lote "${lote.nombre || fmt(lote.fecha_efectiva)}" completo, con sus ${medidas.length} personas? No se puede deshacer.`)) return
    try {
      await eliminarLote(lote.id)
      const restantes = lotes.filter((l) => l.id !== lote.id)
      setLotes(restantes)
      setLoteId(restantes.length ? restantes[0].id : null)
      setAutoSet(new Set())
      setPegadoMsg(null)
      setAviso(null)
    } catch (e) { setError(e.message) }
  }

  // ── Export ──────────────────────────────────────────────────────────────
  function descargar() {
    if (!lote || !medidas.length || !hc.carga) return
    if (resumen.errores > 0 && !window.confirm(`Hay ${resumen.errores} alerta(s) en rojo. ¿Descargar el Excel igual?`)) return
    descargarExcel(medidas, { fechaCorte: hc.carga.fecha_corte, fechaEfectiva: lote.fecha_efectiva })
  }

  if (cargando) return <div className="page">Cargando…</div>

  const sinHC = !hc.carga
  const motivosLista = [...new Set([...MOTIVOS, ...medidas.map((m) => m.motivo).filter(Boolean)])]

  return (
    <div className="page">
      <div className="topnav">
        <div>
          <div className="eyebrow">Gestión de personas · Medidas de cambio</div>
          <h1 style={{ fontSize: 30 }}>Medidas de cambio</h1>
        </div>
        <div className="navlinks">
          <Link to="/">← Volver al panel</Link>
          <button className="btn" onClick={() => supabase.auth.signOut()}>Salir</button>
        </div>
      </div>

      {error && (
        <div className="card" style={{ color: C.crit, marginBottom: 16 }}>
          <b>Error:</b> {error}
        </div>
      )}

      {/* HC vigente */}
      <div className="card" style={{ marginBottom: 16 }}>
        {sinHC ? (
          <div><b>Primero sube el HC.</b> Es el archivo base: de ahí salen los datos de cada cédula y las validaciones.</div>
        ) : (
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <div>
              HC vigente · corte <b>{fmt(hc.carga.fecha_corte)}</b> · {hc.carga.n_filas?.toLocaleString()} personas
              <span style={{ color: C.muted }}> · {hc.carga.source_file}</span>
            </div>
            <button className="btn" onClick={() => setMostrarSubirHC((v) => !v)}>
              {mostrarSubirHC ? 'Cancelar' : 'Subir HC nuevo'}
            </button>
          </div>
        )}

        {(sinHC || mostrarSubirHC) && !hcNuevo && (
          <div style={{ marginTop: 12 }}>
            <input type="file" accept=".xlsx,.xlsm,.xls" onChange={(e) => onArchivoHC(e.target.files?.[0])} />
          </div>
        )}

        {hcNuevo && (
          <div style={{ marginTop: 12 }}>
            <div>
              Leído <b>{hcNuevo.fileName}</b>: {hcNuevo.parsed.rows.length.toLocaleString()} personas.
              {hcNuevo.parsed.sinCiudadRegion > 0 && <span style={{ color: C.warn }}> {hcNuevo.parsed.sinCiudadRegion} sin ciudad o región.</span>}
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
              <label>Situación actual hasta:&nbsp;
                <input type="date" value={hcNuevo.fecha} style={{ ...inp, width: 'auto' }}
                  onChange={(e) => setHcNuevo({ ...hcNuevo, fecha: e.target.value })} />
              </label>
              <button className="btn btn-primary" onClick={guardarHC} disabled={!hcNuevo.fecha}>Guardar HC</button>
              <button className="btn" onClick={() => setHcNuevo(null)}>Cancelar</button>
            </div>
          </div>
        )}
        {hcEstado && <div style={{ marginTop: 10, color: C.muted }}>{hcEstado}</div>}
      </div>

      {!sinHC && (
        <>
          {/* Lote */}
          <div className="card" style={{ marginBottom: 16, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {lotes.length > 0 && (
              <>
                <label>Lote:&nbsp;
                  <select value={loteId || ''} onChange={(e) => setLoteId(e.target.value)} style={{ ...inp, width: 'auto' }}>
                    {lotes.map((l) => <option key={l.id} value={l.id}>{l.nombre || fmt(l.fecha_efectiva)}</option>)}
                  </select>
                </label>
                {lote && (
                  <label>Cambio a realizar:&nbsp;
                    <input type="date" value={lote.fecha_efectiva} style={{ ...inp, width: 'auto' }}
                      onChange={(e) => onCambiarFechaLote(e.target.value)} />
                  </label>
                )}
              </>
            )}
            {!mostrarNuevoLote ? (
              <>
                <button className="btn" onClick={() => setMostrarNuevoLote(true)}>+ Nuevo lote</button>
                {lote && <button className="btn" onClick={onEliminarLote}>Eliminar lote</button>}
              </>
            ) : (
              <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                <input type="date" value={nuevoLoteFecha} style={{ ...inp, width: 'auto' }} onChange={(e) => setNuevoLoteFecha(e.target.value)} />
                <button className="btn btn-primary" onClick={onCrearLote} disabled={!nuevoLoteFecha}>Crear lote</button>
                <button className="btn" onClick={() => setMostrarNuevoLote(false)}>Cancelar</button>
              </span>
            )}
          </div>

          {lote && (
            <>
              {/* Cédula */}
              <div className="card" style={{ marginBottom: 16 }}>
                <form onSubmit={(e) => { e.preventDefault(); agregar(cedulaInput) }} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <label style={{ fontWeight: 600 }}>Cédula</label>
                  <input
                    autoFocus value={cedulaInput} placeholder="Digita la cédula y Enter"
                    onChange={(e) => { setCedulaInput(e.target.value); setAviso(null) }}
                    style={{ ...inp, width: 230, fontSize: 15 }}
                  />
                  <button className="btn btn-primary" type="submit" disabled={!cedulaInput.trim()}>Agregar</button>
                </form>
                {aviso && (
                  <div style={{ marginTop: 10, color: aviso.ok ? C.good : C.warn }}>
                    {aviso.texto}
                    {aviso.permiteAgregar && (
                      <button className="btn" style={{ marginLeft: 10 }} onClick={() => agregar(aviso.cedula, { igual: true })}>
                        Agregar igual
                      </button>
                    )}
                  </div>
                )}

                {/* Subir el Excel completo */}
                <div style={{ marginTop: 14, borderTop: `1px solid ${C.line}`, paddingTop: 12 }}>
                  <label className="btn" style={{ cursor: subiendoArchivo ? 'wait' : 'pointer', display: 'inline-block' }}>
                    {subiendoArchivo ? 'Leyendo archivo…' : '📂 Subir el Excel de Medidas de Cambio'}
                    <input
                      type="file" accept=".xlsx,.xlsm,.xls" style={{ display: 'none' }} disabled={subiendoArchivo}
                      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; subirArchivoCambios(f) }}
                    />
                  </label>
                  <span style={{ color: C.muted, fontSize: 13, marginLeft: 12 }}>
                    Carga todas las filas con cédula de una vez, llena lo que falte desde el HC y las valida.
                  </span>
                </div>

                {/* Pegar varias a la vez */}
                <div style={{ marginTop: 14, borderTop: `1px solid ${C.line}`, paddingTop: 12 }}>
                  {!mostrarPegar ? (
                    <button className="btn" type="button" onClick={() => setMostrarPegar(true)}>
                      ¿Tienes la lista en Excel? Pégala aquí
                    </button>
                  ) : (
                    <div>
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>Pega la lista desde Excel</div>
                      <div style={{ color: C.muted, fontSize: 13, marginBottom: 8 }}>
                        Una persona por línea. Columnas en este orden: <b>Cédula</b> · No. Posición 2 · Status · Motivo · Observación.
                        Solo la cédula es obligatoria. Copia las celdas en Excel y pégalas aquí tal cual.
                      </div>
                      <textarea
                        value={pegado} rows={6}
                        onChange={(e) => { setPegado(e.target.value); setPegadoMsg(null) }}
                        placeholder={'1751364264   21791   SE MANTIENE   ASCENSO\n1724359060   20322   INTERCAMBIO   CAMBIO ENTRE TIENDA\n0605536960'}
                        style={{ ...inp, fontFamily: 'ui-monospace, Menlo, Consolas, monospace', minHeight: 110, resize: 'vertical' }}
                      />
                      <div style={{ display: 'flex', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                        <button className="btn btn-primary" type="button" onClick={pegarLista} disabled={!pegado.trim()}>Agregar todas</button>
                        <button className="btn" type="button" onClick={() => { setMostrarPegar(false); setPegado(''); setPegadoMsg(null) }}>Cerrar</button>
                      </div>
                    </div>
                  )}
                  {pegadoMsg && (
                    <div style={{ marginTop: 10, color: pegadoMsg.tipo === 'ok' ? C.good : C.warn }}>{pegadoMsg.texto}</div>
                  )}
                </div>
              </div>

              {/* Resumen + descarga */}
              <div style={{ display: 'flex', gap: 14, alignItems: 'center', margin: '0 0 10px', flexWrap: 'wrap' }}>
                <div><b>{medidas.length}</b> {medidas.length === 1 ? 'persona' : 'personas'} en el lote</div>
                <div style={{ color: resumen.errores ? C.crit : C.muted }}>{resumen.errores} alertas rojas</div>
                <div style={{ color: resumen.avisos ? C.warn : C.muted }}>{resumen.avisos} avisos</div>
                {autoSet.size > 0 && (
                  <div style={{ color: C.accent, fontSize: 13 }}>
                    Borde azul punteado = lo llenó el sistema solo. Puedes cambiarlo.
                  </div>
                )}
                <button className="btn" style={{ marginLeft: 'auto' }} onClick={onVaciarLote} disabled={!medidas.length}>
                  Vaciar lote
                </button>
                <button className="btn btn-primary" onClick={descargar} disabled={!medidas.length}>
                  Descargar Excel
                </button>
              </div>

              {/* Tabla */}
              <datalist id="mc-motivos">{motivosLista.map((x) => <option key={x} value={x} />)}</datalist>
              <div className="card" style={{ padding: 8, overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', minWidth: 2100 }}>
                  <thead>
                    <tr>
                      <th style={th}>#</th>
                      <th style={th}>REGIÓN</th><th style={th}>CÉDULA</th><th style={th}>NOMBRE</th>
                      <th style={th}>No. PERSONAL</th><th style={th}>No. POSICIÓN</th><th style={th}>POSICIÓN</th>
                      <th style={th}>CENTRO DE OPERACIÓN ACTUAL</th>
                      <th style={th}>STATUS VACANTE</th><th style={th}>No. POSICIÓN 2</th><th style={th}>OBS. POSICIÓN</th>
                      <th style={th}>POSICIÓN NUEVA</th><th style={th}>VIGENCIA POSICIÓN</th>
                      <th style={th}>CENTRO DE OPERACIÓN NUEVO</th><th style={th}>CIUDAD</th>
                      <th style={th}>MOTIVO DE MEDIDA</th><th style={th}>OBSERVACIÓN</th>
                      <th style={th}>ALERTAS</th><th style={th}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {medidas.map((m, i) => {
                      const al = alertas.get(m.id) || []
                      const borde = al.some((a) => a.nivel === 'error') ? C.crit : al.length ? C.warn : 'transparent'
                      const esAuto = (k) => autoSet.has(`${m.id}:${k}`)
                      const marcaAuto = { border: `1px dashed ${C.accent}`, background: 'rgba(107,139,255,.10)' }
                      const campo = (k, ancho, extra = {}) => (
                        <td style={{ ...td, minWidth: ancho }}>
                          <input
                            title={esAuto(k) ? 'Lo llenó el sistema solo. Puedes cambiarlo.' : undefined}
                            style={{ ...inp, ...extra, ...(esAuto(k) ? marcaAuto : null) }} value={m[k] ?? ''}
                            onChange={(e) => editar(m.id, k, e.target.value)}
                            onBlur={(e) => guardarCampo(m, k, e.target.value)}
                          />
                        </td>
                      )
                      return (
                        <tr key={m.id} style={{ borderLeft: `3px solid ${borde}`, borderTop: `1px solid ${C.line}` }}>
                          <td style={{ ...td, color: C.muted }}>{i + 1}</td>
                          {campo('region', 90, { color: C.muted })}
                          <td style={{ ...td, minWidth: 110, fontWeight: 600 }}>{m.cedula}</td>
                          {campo('nombre', 260, { color: C.muted })}
                          {campo('nro_personal', 80, { color: C.muted })}
                          {campo('nro_posicion', 90, { color: C.muted })}
                          {campo('posicion', 210, { color: C.muted })}
                          {campo('centro_actual', 260, { color: C.muted })}
                          <td style={{ ...td, minWidth: 140 }}>
                            <select
                              title={esAuto('status_vacante') ? 'Lo llenó el sistema solo. Puedes cambiarlo.' : undefined}
                              style={{ ...inp, ...(esAuto('status_vacante') ? marcaAuto : null) }} value={m.status_vacante ?? ''}
                              onChange={(e) => { editar(m.id, 'status_vacante', e.target.value); guardarCampo(m, 'status_vacante', e.target.value) }}
                            >
                              <option value="">—</option>
                              {m.status_vacante && !STATUS_OPCIONES.includes(m.status_vacante) && <option value={m.status_vacante}>{m.status_vacante}</option>}
                              {STATUS_OPCIONES.map((s) => <option key={s} value={s}>{s}</option>)}
                            </select>
                          </td>
                          <td style={{ ...td, minWidth: 110 }}>
                            <input
                              style={inp} value={m.nro_posicion_2 ?? ''}
                              onChange={(e) => editar(m.id, 'nro_posicion_2', e.target.value)}
                              onBlur={(e) => guardarPos2(m, e.target.value)}
                            />
                          </td>
                          {campo('obs_posicion', 130)}
                          {campo('posicion_nueva', 210)}
                          {campo('vigencia_posicion', 140)}
                          {campo('centro_nuevo', 260)}
                          {campo('ciudad', 110)}
                          <td style={{ ...td, minWidth: 230 }}>
                            <input
                              style={inp} list="mc-motivos" value={m.motivo ?? ''}
                              onChange={(e) => editar(m.id, 'motivo', e.target.value)}
                              onBlur={(e) => guardarCampo(m, 'motivo', e.target.value)}
                            />
                          </td>
                          {campo('observacion', 260)}
                          <td style={{ ...td, minWidth: 280 }}>
                            {al.map((a, k) => (
                              <div key={k} style={{ color: a.nivel === 'error' ? C.crit : C.warn, fontSize: 12, marginBottom: 3 }}>
                                {a.nivel === 'error' ? '● ' : '○ '}{a.msg}
                              </div>
                            ))}
                          </td>
                          <td style={td}>
                            <button className="btn" title="Quitar del lote" onClick={() => quitar(m)}>✕</button>
                          </td>
                        </tr>
                      )
                    })}
                    {!medidas.length && (
                      <tr><td colSpan={19} style={{ ...td, padding: 18, color: C.muted }}>Aún no hay personas en este lote. Digita una cédula arriba.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {!lote && (
            <div className="card">Crea un lote con la fecha del cambio (ej. 01.12.2026) para empezar a digitar cédulas.</div>
          )}
        </>
      )}
    </div>
  )
}