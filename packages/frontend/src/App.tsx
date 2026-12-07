import { Routes, Route, Link, useLocation, Navigate } from 'react-router-dom'
import { useState, useEffect } from 'react'
import Dashboard from './components/Dashboard'
import PostsPage from './pages/PostsPage'
import Settings from './pages/Settings'
import Login from './pages/Login'
import AuthCallback from './pages/AuthCallback'
import './App.css'

interface User {
  id: string
  email: string
  name: string
  avatar_url: string | null
  linkedin_connected: boolean
}

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const location = useLocation()

  useEffect(() => {
    fetchUser()
  }, [])

  async function fetchUser() {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' })
      if (res.ok) {
        const data = await res.json()
        setUser(data.user)
      }
    } catch (e) {
      console.error('Failed to fetch user:', e)
    } finally {
      setLoading(false)
    }
  }

  if (loading) {
    return <div className="loading">Cargando...</div>
  }

  return (
    <div className="app">
      <header className="header">
        <Link to="/" className="logo">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="currentColor">
            <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.141-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.433zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/>
          </svg>
          <span>social-pilot</span>
        </Link>
        <nav>
          <Link to="/dashboard" className={location.pathname === '/dashboard' ? 'active' : ''}>Dashboard</Link>
          <Link to="/posts" className={location.pathname === '/posts' ? 'active' : ''}>Posts</Link>
          <Link to="/settings" className={location.pathname === '/settings' ? 'active' : ''}>Settings</Link>
        </nav>
        {user && (
          <div className="user-menu">
            {user.avatar_url ? (
              <img src={user.avatar_url} alt={user.name} className="avatar" />
            ) : (
              <div className="avatar-placeholder">{user.name?.[0]?.toUpperCase()}</div>
            )}
            <span>{user.name}</span>
            {user.linkedin_connected ? (
              <span className="badge connected">LinkedIn ✓</span>
            ) : (
              <Link to="/settings" className="btn-link">Conectar LinkedIn</Link>
            )}
          </div>
        )}
      </header>
      <main className="main">
        <Routes>
          <Route path="/dashboard" element={<Dashboard user={user} />} />
          <Route path="/posts" element={<PostsPage />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/login" element={<Login />} />
          <Route path="/auth/*" element={<AuthCallback />} />
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </main>
    </div>
  )
}

export default App