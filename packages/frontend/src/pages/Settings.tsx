import { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import { VoicePanel } from '../components/VoicePanel.js'

export default function Settings() {
  const [user, setUser] = useState<{ id: string; email: string; name: string; avatar_url: string | null; linkedin_connected: boolean } | null>(null)
  const [linkedinConnected, setLinkedinConnected] = useState(false)
  const [loading, setLoading] = useState(true)

  async function loadUser() {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' })
      if (res.ok) {
        const data = await res.json()
        setUser(data.user)
      }
    } catch (e) {
      console.error('Failed to fetch user:', e)
    }
  }

  async function loadStatus() {
    try {
      const res = await fetch('/api/linkedin/status', { credentials: 'include' })
      const data = await res.json()
      setLinkedinConnected(data.connected)
    } catch {
      setLinkedinConnected(false)
    } finally {
      setLoading(false)
    }
  }

  async function connectLinkedIn() {
    window.location.href = '/auth/linkedin'
  }

  async function disconnectLinkedIn() {
    if (!confirm('¿Desconectar LinkedIn? Perderás la capacidad de publicar.')) return

    try {
      const res = await fetch('/api/linkedin/disconnect', {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok) throw new Error('Failed to disconnect')
      toast.success('LinkedIn desconectado')
      setLinkedinConnected(false)
    } catch {
      toast.error('Error al desconectar')
    }
  }

  useEffect(() => {
    loadUser()
    loadStatus()
  }, [])

  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">Configuración</h1>
        <p className="text-gray-600 dark:text-gray-400 mt-1">Gestiona tu cuenta y conexiones</p>
      </div>

      {/* LinkedIn Connection */}
      <section className="bg-white dark:bg-gray-800 rounded-xl p-6 shadow-sm border border-gray-200 dark:border-gray-700">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">LinkedIn</h2>

        {loading ? (
          <div className="flex items-center gap-3">
            <svg className="animate-spin h-6 w-6 text-blue-600" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"/>
            </svg>
            <span className="text-gray-600 dark:text-gray-400">Verificando conexión...</span>
          </div>
        ) : linkedinConnected ? (
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-green-100 dark:bg-green-900 rounded-xl flex items-center justify-center">
                <svg className="w-6 h-6 text-green-600 dark:text-green-400" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.141-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.433zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/>
                </svg>
              </div>
              <div>
                <h3 className="font-semibold text-gray-900 dark:text-white">Conectado</h3>
                <p className="text-sm text-gray-500 dark:text-gray-400">Puedes publicar posts en LinkedIn</p>
              </div>
            </div>
            <button
              onClick={disconnectLinkedIn}
              disabled={loading}
              className="px-4 py-2 text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 font-medium disabled:opacity-50"
            >
              Desconectar
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-semibold text-gray-900 dark:text-white">No conectado</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">Conecta tu cuenta para publicar en LinkedIn</p>
            </div>
            <button
              onClick={connectLinkedIn}
              disabled={loading}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors"
            >
              Conectar LinkedIn
            </button>
          </div>
        )}

        <div className="mt-6 pt-6 border-t border-gray-200 dark:border-gray-700">
          <h3 className="font-semibold text-gray-900 dark:text-white mb-2">Información de la cuenta</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">Email</label>
              <p className="text-gray-900 dark:text-white">{user?.email}</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">Nombre</label>
              <p className="text-gray-900 dark:text-white">{user?.name}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Voice Interface */}
      <section className="bg-white dark:bg-gray-800 rounded-xl p-6 shadow-sm border border-gray-200 dark:border-gray-700 mt-8">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Interfaz de Voz</h2>
        <p className="text-gray-600 dark:text-gray-400 mb-4">Control de voz integrado</p>
        <VoicePanel onActionExecuted={() => {
          // Refresh dashboard when voice action completes
          console.log('Acción ejecutada, actualizando dashboard');
        }} />
      </section>

      {/* Danger Zone */}
      <section className="bg-red-50 dark:bg-red-900/20 rounded-xl p-6 shadow-sm border border-red-200 dark:border-red-800 mt-8">
        <h2 className="text-lg font-semibold text-red-800 dark:text-red-400 mb-2">Zona de peligro</h2>
        <p className="text-red-700 dark:text-red-300 mb-4">Estas acciones son irreversibles.</p>
        <button className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-medium rounded-lg transition-colors">
          Eliminar cuenta
        </button>
      </section>
    </div>
  )
}