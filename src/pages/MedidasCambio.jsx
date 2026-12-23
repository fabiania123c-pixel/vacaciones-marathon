import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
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
  vaciarLote, eliminarLote, eliminarMedidas,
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
  const [archivosMsg, setArchivosMsg] = useState(null) // { lineas: [], tipo: 'ok' | 'warn' }
  const [sel, setSel] = useState(() => new Set()) // ids de filas marcadas
  const [ultimoSel, setUltimoSel] = useState(null)
  const [dupBanner, setDupBanner] = useState(false)
  const [dupInfo, setDupInfo] = useState([]) // [{ loteId, loteNombre, cedula, nombre, filas, choque, textoChoque, otrosLotes }]

  const idx = useMemo(() => buildIndex(hc.rows), [hc.rows])
  const alertas = useMemo(() => {
    const out = validarLote(medidas, idx)
    for (const m of medidas) {
      const d = dupInfo.find((x) => x.loteId === m.lote_id && x.cedula === normCedula(m.cedula))
      const o = dupInfo.find((x) => x.loteId === m.lote_id && x.cedula === normCedula(m.cedula) && x.otrosLotes?.length)
      const pr = dupInfo.find((x) => x.loteId === m.lote_id && x.cedula === normCedula(m.cedula) && x.posRepetida)
      if (!d && !o && !pr) continue
      if (!out.has(m.id)) out.set(m.id, [])
      if (d && d.filas) out.get(m.id).unshift({ nivel: 'error', codigo: 'DUPLICADO_ARCHIVO', msg: `Cédula repetida en el archivo (filas ${d.filas.join(' y ')}). Solo se cargó la primera${d.textoChoque ? '. ' + d.textoChoque : ''}` })
      if (o) out.get(m.id).push({ nivel: 'aviso', codigo: 'DUPLICADO_LOTES', msg: `También está en: ${o.otrosLotes.join(', ')}` })
      if (pr) out.get(m.id).push({ nivel: 'error', codigo: 'POSICION_REPETIDA_LOTES', msg: `La posición ${pr.posRepetida} también está asignada en: ${pr.posOtros.join(', ')}` })
    }
    return out
  }, [medidas, idx, dupInfo])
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

  useEffect(() => { setSel(new Set()); setUltimoSel(null) }, [loteId])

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
    // Si el lote se llama "Cambio dd/mm/aaaa" el nombre sigue a la fecha; si viene de un archivo, se respeta.
    const nombre = /^Cambio /.test(lote.nombre || '') ? `Cambio ${fmt(fecha)}` : lote.nombre
    setLotes((ls) => ls.map((l) => (l.id === lote.id ? { ...l, fecha_efectiva: fecha, nombre } : l)))
    try { await actualizarLote(lote.id, { fecha_efectiva: fecha, nombre }) } catch (e) { setError(e.message) }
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

  // Cada archivo se convierte en su propio lote (así se pueden quitar por separado).
  // Se aceptan varios archivos a la vez.
  async function subirArchivos(fileList) {
    const files = Array.from(fileList || [])
    if (!files.length) return
    setError(null)
    setSubiendoArchivo(true)
    const lineas = []
    let hayAviso = false
    const nombresUsados = new Set(lotes.map((l) => l.nombre))
    let primero = null
    const nuevasDup = []
    const porCedula = new Map() // cédula → [{ loteId, nombre }]
    const porPos = new Map() // posición 2 → [{ loteId, nombre, cedula }]
    try {
      for (const file of files) {
        setArchivosMsg({ lineas: [`Leyendo ${file.name}…`], tipo: 'ok' })
        const r = await parsearArchivoCambios(file)
        if (!r) { lineas.push(`${file.name}: no encontré la hoja de cambios (debe tener las columnas CÉDULA y No. Posición 2).`); hayAviso = true; continue }
        if (!r.filas.length) { lineas.push(`${file.name}: la hoja "${r.hoja}" no tiene ninguna cédula.`); hayAviso = true; continue }

        let nombre = file.name.replace(/\.[^.]+$/, '')
        for (let k = 2; nombresUsados.has(nombre); k++) nombre = `${file.name.replace(/\.[^.]+$/, '')} (${k})`
        nombresUsados.add(nombre)
        const fecha = r.fechaSugerida || lote?.fecha_efectiva || hoyISO()
        const nuevo = await crearLote({ nombre, fechaEfectiva: fecha, hcCargaId: hc.carga?.id })
        setLotes((ls) => [nuevo, ...ls])

        const creadas = await agregarMedidas(nuevo.id, r.filas.map((it, i) => ({ orden: i, ...filaDesdeArchivo(it, idx) })))
        setLotes((ls) => ls.map((l) => (l.id === nuevo.id ? { ...l, n_medidas: creadas.length } : l)))
        // llenado automático: se guarda antes de abrir el lote para que se vea completo
        const { cambios } = aplicarAutomaticos(creadas, idx)
        let auto = 0
        for (const [id, patch] of cambios) {
          await actualizarMedida(id, patch)
          auto += Object.keys(patch).length
        }
        if (cambios.size) {
          setAutoSet((st) => {
            const n = new Set(st)
            cambios.forEach((patch, id) => Object.keys(patch).forEach((k) => n.add(`${id}:${k}`)))
            return n
          })
        }
        if (!primero) primero = nuevo.id
        for (const it of r.filas) {
          if (!porCedula.has(it.cedula)) porCedula.set(it.cedula, [])
          porCedula.get(it.cedula).push({ loteId: nuevo.id, nombre })
          if (/^\d{4,6}$/.test(it.pos2 || '')) {
            if (!porPos.has(it.pos2)) porPos.set(it.pos2, [])
            porPos.get(it.pos2).push({ loteId: nuevo.id, nombre, cedula: it.cedula })
          }
        }
        for (const d of r.repetidasEnArchivo) {
          const tx = d.choca ? `¡Datos distintos! Fila ${d.primera}: posición ${d.pos2Primera}; fila ${d.fila}: posición ${d.pos2}. Revisa cuál es la correcta.` : ''
          nuevasDup.push({ loteId: nuevo.id, loteNombre: nombre, cedula: d.cedula, nombre: d.nombre, filas: [d.primera, d.fila], choque: d.choca, textoChoque: tx })
        }

        const sinHC = creadas.filter((m) => !buscarPersona(idx, m.cedula)).length
        const partes = [`${nombre}: ${creadas.length} ${creadas.length === 1 ? 'persona' : 'personas'}`]
        if (r.repetidasEnArchivo.length) partes.push(`${r.repetidasEnArchivo.length} cédula repetida en el archivo (se usó la primera)`)
        if (r.ignoradas.length) partes.push(`${r.ignoradas.length} filas con cédula inválida sin cargar`)
        if (sinHC) partes.push(`${sinHC} no ${sinHC === 1 ? 'está' : 'están'} en el HC (en rojo)`)
        if (auto) partes.push(`${auto} ${auto === 1 ? 'campo llenado' : 'campos llenados'} por el sistema`)
        if (sinHC || r.repetidasEnArchivo.length || r.ignoradas.length) hayAviso = true
        lineas.push(partes.join(' · '))
      }
      // misma cédula en lotes distintos de esta carga
      for (const [ced, lista] of porCedula) {
        if (lista.length < 2) continue
        for (const a of lista) {
          nuevasDup.push({ loteId: a.loteId, loteNombre: a.nombre, cedula: ced, nombre: '', filas: null, otrosLotes: lista.filter((b) => b.loteId !== a.loteId).map((b) => b.nombre) })
        }
      }
      // misma posición destino en lotes distintos de esta carga
      for (const [pos, lista] of porPos) {
        for (const a of lista) {
          const otros = [...new Set(lista.filter((b) => b.loteId !== a.loteId).map((b) => b.nombre))]
          if (otros.length) nuevasDup.push({ loteId: a.loteId, loteNombre: a.nombre, cedula: a.cedula, nombre: '', filas: null, posRepetida: pos, posOtros: otros })
        }
      }
      if (nuevasDup.length) hayAviso = true
      setDupInfo(nuevasDup)
      setDupBanner(true)
      if (primero) setLoteId(primero)
      setArchivosMsg({ lineas, tipo: hayAviso ? 'warn' : 'ok' })
    } catch (e) {
      setError(e.message || 'No se pudo leer el archivo.')
      if (primero) setLoteId(primero)
      if (lineas.length) setArchivosMsg({ lineas, tipo: 'warn' })
      else setArchivosMsg(null)
    } finally { setSubiendoArchivo(false) }
  }

  // ── Selección de varias filas ───────────────────────────────────────────
  function marcarFila(i, conShift) {
    const id = medidas[i].id
    setSel((prev) => {
      const n = new Set(prev)
      if (conShift && ultimoSel != null && medidas[ultimoSel]) {
        const [d, h] = [Math.min(ultimoSel, i), Math.max(ultimoSel, i)]
        const marcar = !prev.has(id)
        for (let k = d; k <= h; k++) (marcar ? n.add(medidas[k].id) : n.delete(medidas[k].id))
      } else if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
    setUltimoSel(i)
  }

  function marcarTodas() {
    setSel((prev) => (prev.size === medidas.length ? new Set() : new Set(medidas.map((m) => m.id))))
  }

  async function onQuitarSeleccion() {
    const ids = medidas.filter((m) => sel.has(m.id)).map((m) => m.id)
    if (!ids.length) return
    if (!window.confirm(`¿Quitar a las ${ids.length} ${ids.length === 1 ? 'persona seleccionada' : 'personas seleccionadas'} de este lote? No se puede deshacer.`)) return
    try {
      await eliminarMedidas(ids)
      const quitar = new Set(ids)
      setMedidas((ms) => ms.filter((m) => !quitar.has(m.id)))
      setSel(new Set())
      setUltimoSel(null)
    } catch (e) { setError(e.message) }
  }

  async function quitar(m) {
    if (!window.confirm(`¿Quitar a ${m.nombre || m.cedula} de este lote?`)) return
    try {
      await eliminarMedida(m.id)
      setMedidas((ms) => ms.filter((x) => x.id !== m.id))
      setSel((st) => { const n = new Set(st); n.delete(m.id); return n })
    } catch (e) { setError(e.message) }
  }

  async function onVaciarLote() {
    if (!lote || !medidas.length) return
    if (!window.confirm(`¿Vaciar "${lote.nombre || fmt(lote.fecha_efectiva)}"? Se quitan las ${medidas.length} personas del lote para empezar de cero. El lote y su fecha se mantienen.`)) return
    try {
      await vaciarLote(lote.id)
      setMedidas([])
      setSel(new Set())
      setAutoSet(new Set())
      setPegadoMsg(null)
      setAviso(null)
    } catch (e) { setError(e.message) }
  }

  async function onEliminarLote(l = lote) {
    if (!l) return
    const n = l.id === loteId ? medidas.length : (l.n_medidas ?? null)
    const cuantas = n == null ? '' : `, con sus ${n} personas`
    if (!window.confirm(`¿Eliminar el lote "${l.nombre || fmt(l.fecha_efectiva)}" completo${cuantas}? Los demás lotes no se tocan. No se puede deshacer.`)) return
    try {
      await eliminarLote(l.id)
      const restantes = lotes.filter((x) => x.id !== l.id)
      setLotes(restantes)
      if (l.id === loteId) {
        setLoteId(restantes.length ? restantes[0].id : null)
        setAutoSet(new Set())
        setPegadoMsg(null)
        setAviso(null)
      }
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
                    {lotes.map((l) => {
                      const n = l.id === loteId ? medidas.length : l.n_medidas
                      return <option key={l.id} value={l.id}>{(l.nombre || fmt(l.fecha_efectiva)) + (n != null ? ` (${n})` : '')}</option>
                    })}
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
                {lote && <button className="btn" onClick={() => onEliminarLote(lote)}>Eliminar este lote</button>}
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
                      type="file" multiple accept=".xlsx,.xlsm,.xls" style={{ display: 'none' }} disabled={subiendoArchivo}
                      onChange={(e) => { const fs = Array.from(e.target.files || []); e.target.value = ''; subirArchivos(fs) }}
                    />
                  </label>
                  <span style={{ color: C.muted, fontSize: 13, marginLeft: 12 }}>
                    Puedes elegir varios archivos a la vez: cada archivo queda como su propio lote. Llena lo que falte desde el HC y valida.
                  </span>
                  {dupBanner && dupInfo.some((d) => d.filas) && (
                    <div style={{ marginTop: 10, padding: 10, border: `1px solid ${C.crit}`, borderRadius: 8, color: C.crit, fontSize: 13 }}>
                      <b>Cédulas repetidas dentro de un archivo (solo se cargó la primera):</b>
                      {dupInfo.filter((d) => d.filas).map((d, k) => (
                        <div key={k}>
                          • {d.cedula}{d.nombre ? ` · ${d.nombre}` : ''} — {d.loteNombre}, filas {d.filas.join(' y ')}{d.choque ? ` — ${d.textoChoque}` : ''}
                        </div>
                      ))}
                      <button className="btn" style={{ marginTop: 6 }} onClick={() => setDupBanner(false)}>Entendido</button>
                    </div>
                  )}
                  {archivosMsg && (
                    <div style={{ marginTop: 10, color: archivosMsg.tipo === 'ok' ? C.good : C.warn, fontSize: 13 }}>
                      {archivosMsg.lineas.map((t, k) => <div key={k}>{t}</div>)}
                    </div>
                  )}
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
                {sel.size > 0 && (
                  <>
                    <button className="btn" style={{ marginLeft: 'auto', borderColor: C.crit, color: C.crit }} onClick={onQuitarSeleccion}>
                      Quitar seleccionadas ({sel.size})
                    </button>
                    <button className="btn" onClick={() => { setSel(new Set()); setUltimoSel(null) }}>Limpiar selección</button>
                  </>
                )}
                <button className="btn" style={sel.size > 0 ? undefined : { marginLeft: 'auto' }} onClick={onVaciarLote} disabled={!medidas.length}>
                  Vaciar lote
                </button>
                <button className="btn btn-primary" onClick={descargar} disabled={!medidas.length}>
                  Descargar Excel
                </button>
              </div>

              {/* Tabla */}
              <datalist id="mc-motivos">{motivosLista.map((x) => <option key={x} value={x} />)}</datalist>
              <div className="card" style={{ padding: 6 }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', tableLayout: 'fixed', fontSize: 11 }}>
                  <colgroup>
                    {[2, 2, 3.5, 6.5, 9, 4, 4, 7, 8, 6.5, 4.5, 4, 8, 4, 8, 4.5, 7, 8, 2.5].map((w, k) => <col key={k} style={{ width: `${w}%` }} />)}
                  </colgroup>
                  <thead>
                    <tr>
                      {[null, '#', 'REGIÓN', 'CÉDULA', 'NOMBRE', 'No. PERSONAL', 'No. POSICIÓN', 'POSICIÓN', 'CENTRO OPERACIÓN ACTUAL',
                        'STATUS VACANTE', 'No. POSICIÓN 2', 'OBS. POSICIÓN', 'POSICIÓN NUEVA', 'VIGENCIA', 'CENTRO OPERACIÓN NUEVO',
                        'CIUDAD', 'MOTIVO DE MEDIDA', 'OBSERVACIÓN', ''].map((t, k) => (
                        <th key={k} style={{ textAlign: 'left', fontSize: 9, letterSpacing: '.02em', padding: '4px 2px', color: C.muted, verticalAlign: 'bottom', lineHeight: 1.15 }}>
                          {k === 0 ? (
                            <input type="checkbox" title="Marcar todas" checked={medidas.length > 0 && sel.size === medidas.length}
                              ref={(el) => { if (el) el.indeterminate = sel.size > 0 && sel.size < medidas.length }}
                              onChange={marcarTodas} />
                          ) : t}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {medidas.map((m, i) => {
                      const al = alertas.get(m.id) || []
                      const borde = al.some((a) => a.nivel === 'error') ? C.crit : al.length ? C.warn : 'transparent'
                      const esAuto = (k) => autoSet.has(`${m.id}:${k}`)
                      const marcaAuto = { border: `1px dashed ${C.accent}`, background: 'rgba(107,139,255,.10)' }
                      const mini = { ...inp, fontSize: 11, padding: '3px 3px', borderRadius: 4, textOverflow: 'ellipsis' }
                      const tdc = { padding: '3px 1px', verticalAlign: 'top' }
                      const campo = (k, extra = {}) => (
                        <td style={tdc}>
                          <input
                            title={esAuto(k) ? 'Lo llenó el sistema solo. Puedes cambiarlo.' : (m[k] ?? '')}
                            style={{ ...mini, ...extra, ...(esAuto(k) ? marcaAuto : null) }} value={m[k] ?? ''}
                            onChange={(e) => editar(m.id, k, e.target.value)}
                            onBlur={(e) => guardarCampo(m, k, e.target.value)}
                          />
                        </td>
                      )
                      return (
                        <Fragment key={m.id}>
                          <tr style={{ borderLeft: `3px solid ${borde}`, borderTop: `1px solid ${C.line}`, background: sel.has(m.id) ? 'rgba(255,123,114,.08)' : undefined }}>
                            <td style={{ ...tdc, paddingLeft: 4 }}>
                              <input type="checkbox" title="Marcar (con Shift marcas un rango)" checked={sel.has(m.id)}
                                onChange={() => {}} onClick={(e) => marcarFila(i, e.shiftKey)} />
                            </td>
                            <td style={{ ...tdc, color: C.muted }}>{i + 1}</td>
                            {campo('region', { color: C.muted })}
                            <td style={{ ...tdc, fontWeight: 600, paddingTop: 5, overflow: 'hidden' }}>{m.cedula}</td>
                            {campo('nombre', { color: C.muted })}
                            {campo('nro_personal', { color: C.muted })}
                            {campo('nro_posicion', { color: C.muted })}
                            {campo('posicion', { color: C.muted })}
                            {campo('centro_actual', { color: C.muted })}
                            <td style={tdc}>
                              <select
                                title={esAuto('status_vacante') ? 'Lo llenó el sistema solo. Puedes cambiarlo.' : undefined}
                                style={{ ...mini, ...(esAuto('status_vacante') ? marcaAuto : null) }} value={m.status_vacante ?? ''}
                                onChange={(e) => { editar(m.id, 'status_vacante', e.target.value); guardarCampo(m, 'status_vacante', e.target.value) }}
                              >
                                <option value="">—</option>
                                {m.status_vacante && !STATUS_OPCIONES.includes(m.status_vacante) && <option value={m.status_vacante}>{m.status_vacante}</option>}
                                {STATUS_OPCIONES.map((st) => <option key={st} value={st}>{st}</option>)}
                              </select>
                            </td>
                            <td style={tdc}>
                              <input
                                style={{ ...mini, fontWeight: 600 }} value={m.nro_posicion_2 ?? ''}
                                onChange={(e) => editar(m.id, 'nro_posicion_2', e.target.value)}
                                onBlur={(e) => guardarPos2(m, e.target.value)}
                              />
                            </td>
                            {campo('obs_posicion')}
                            {campo('posicion_nueva')}
                            {campo('vigencia_posicion')}
                            {campo('centro_nuevo')}
                            {campo('ciudad')}
                            <td style={tdc}>
                              <input
                                style={mini} list="mc-motivos" value={m.motivo ?? ''} title={m.motivo ?? ''}
                                onChange={(e) => editar(m.id, 'motivo', e.target.value)}
                                onBlur={(e) => guardarCampo(m, 'motivo', e.target.value)}
                              />
                            </td>
                            {campo('observacion')}
                            <td style={tdc}>
                              <button className="btn" title="Quitar del lote" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => quitar(m)}>✕</button>
                            </td>
                          </tr>
                          {al.length > 0 && (
                            <tr style={{ borderLeft: `3px solid ${borde}` }}>
                              <td colSpan={19} style={{ padding: '0 6px 5px 30px', fontSize: 11 }}>
                                {al.map((a, k) => (
                                  <span key={k} style={{ color: a.nivel === 'error' ? C.crit : C.warn, marginRight: 14, display: 'inline-block' }}>
                                    {a.nivel === 'error' ? '● ' : '○ '}{a.msg}
                                  </span>
                                ))}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                    {!medidas.length && (
                      <tr><td colSpan={19} style={{ padding: 18, color: C.muted }}>Aún no hay personas en este lote. Digita una cédula arriba.</td></tr>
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