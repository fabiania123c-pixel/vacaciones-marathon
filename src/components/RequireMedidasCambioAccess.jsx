import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { tieneAcceso } from '../lib/queriesMedidasCambio'

// El acceso se decide en la base (tabla mc_accesos + RLS), no en esta lista:
// si alguien escribe la URL directo, igual no ve ningún dato. Esto solo lo
// manda de vuelta a Home para que no vea una pantalla vacía.
export default function RequireMedidasCambioAccess({ children }) {
  const [status, setStatus] = useState('checking') // checking | allowed | denied

  useEffect(() => {
    let mounted = true
    tieneAcceso().then((ok) => { if (mounted) setStatus(ok ? 'allowed' : 'denied') })
    return () => { mounted = false }
  }, [])

  if (status === 'checking') return <div className="page">Cargando…</div>
  if (status === 'denied') return <Navigate to="/" replace />
  return children
}