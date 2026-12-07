import { useState, useEffect } from 'react'

interface Post {
  status: string
}

function TotalPostsIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
      <path d="M19 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2" />
    </svg>
  )
}

function PublishedPostsIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 011.414.293l3.293-3.293a1 1 0 00-.293-.707v-.001" />
    </svg>
  )
}

function PendingPostsIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  )
}

function DraftPostsIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 4a2 2 0 114 0v12a2 2 0 01-4 0V6z" />
    </svg>
  )
}

interface DashboardProps {
  user: {
    id: string
    email: string
    name: string
    avatar_url: string | null
    linkedin_connected: boolean
  } | null
}

export default function Dashboard({ user: _user }: DashboardProps) {
  const [stats, setStats] = useState({
    totalPosts: 0,
    publishedPosts: 0,
    pendingPosts: 0,
    draftPosts: 0,
  })

  useEffect(() => {
    loadStats()
  }, [])

  async function loadStats() {
    try {
      const res = await fetch('/api/posts?limit=100', { credentials: 'include' })
      if (res.ok) {
        const data = await res.json()
        const posts = data.posts || []
        setStats({
          totalPosts: posts.length,
          publishedPosts: posts.filter((p: Post) => p.status === 'published').length,
          pendingPosts: posts.filter((p: Post) => p.status === 'pending').length,
          draftPosts: posts.filter((p: Post) => p.status === 'draft').length,
        })
      }
    } catch (e) {
      console.error('Failed to load stats:', e)
    } finally {
      setStats({ totalPosts: 0, publishedPosts: 0, pendingPosts: 0, draftPosts: 0 })
    }
  }

  return (
    <div className="dashboard">
      <div className="dashboard-header">
        <h1>Dashboard</h1>
        <a href="/posts/new" className="btn-primary">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4" />
          </svg>
          Nuevo Post
        </a>
      </div>

      <div className="stats-grid">
        <StatCard title="Total Posts" value={stats.totalPosts} icon={<TotalPostsIcon />} color="blue" />
        <StatCard title="Publicados" value={stats.publishedPosts} icon={<PublishedPostsIcon />} color="green" />
        <StatCard title="Pendientes" value={stats.pendingPosts} icon={<PendingPostsIcon />} color="yellow" />
        <StatCard title="Borradores" value={stats.draftPosts} icon={<DraftPostsIcon />} color="gray" />
      </div>

      <div className="recent-actions">
        <h2>Acciones Recientes</h2>
        <div className="actions-list">
          <p className="empty-state">No hay acciones recientes</p>
        </div>
      </div>
    </div>
  )
}

function StatCard({ title, value, icon, color }: { title: string; value: number; icon: React.ReactNode; color: string }) {
  const colors = {
    blue: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
    green: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300',
    yellow: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-300',
    gray: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
  }

  return (
    <div className={`stat-card ${colors[color as keyof typeof colors] || colors.blue}`}>
      <div className="stat-icon">{icon}</div>
      <div className="stat-content">
        <p className="stat-value">{value}</p>
        <p className="stat-label">{title}</p>
      </div>
    </div>
  )
}