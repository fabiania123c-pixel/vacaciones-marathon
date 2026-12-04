import { useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { supabase } from './supabaseClient'
import Login from './pages/Login'
import Home from './pages/Home'
import Upload from './pages/Upload'
import Dashboard from './pages/Dashboard'
import GastoVentaDashboard from './pages/GastoVentaDashboard'
import GastoVentaUpload from './pages/GastoVentaUpload'
import MedidasCambio from './pages/MedidasCambio'
import RequireMedidasCambioAccess from './components/RequireMedidasCambioAccess'
import Sidebar from './components/Sidebar'

export default function App() {
  const [session, setSession] = useState(undefined) // undefined = loading

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  if (session === undefined) return <div className="page">Cargando…</div>
  if (!session) return <Login />

  return (
    <BrowserRouter>
      <div className="app-shell">
        <Sidebar />
        <div className="app-content">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/vacaciones" element={<Dashboard />} />
            <Route path="/vacaciones/upload" element={<Upload />} />
            {/* El botón "Cargar" del Dashboard de Vacaciones apunta a /upload */}
            <Route path="/upload" element={<Navigate to="/vacaciones/upload" replace />} />
            <Route path="/gasto-venta" element={<GastoVentaDashboard />} />
            <Route path="/gasto-venta/upload" element={<GastoVentaUpload />} />
            <Route
              path="/medidas-cambio"
              element={<RequireMedidasCambioAccess><MedidasCambio /></RequireMedidasCambioAccess>}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </div>
    </BrowserRouter>
  )
}