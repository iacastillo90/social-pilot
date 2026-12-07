import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'

export default function AuthCallback() {
  const navigate = useNavigate()

  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get('error')
    if (error) {
      alert(error)
      navigate('/login')
    } else {
      navigate('/dashboard')
    }
  }, [navigate])

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900">
      <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-600 border-t-transparent"></div>
      <p className="mt-4 text-gray-600 dark:text-gray-400">Procesando autenticación...</p>
    </div>
  )
}