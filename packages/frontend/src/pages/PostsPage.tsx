import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import type { Post } from '../types'

function PostRow({ post, onEdit, onApprove, onDelete, formatDate, getStatusBadge }: {
  post: Post
  onEdit: (id: string) => void
  onApprove: (post: Post) => void
  onDelete: (post: Post) => void
  formatDate: (dateStr: string) => string
  getStatusBadge: (status: Post['status']) => { class: string; label: string }
}) {
  const badge = getStatusBadge(post.status)

  return (
    <tr key={post.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
      <td className="px-6 py-4">
        <div className="max-w-xs">
          <p className="text-sm font-medium text-gray-900 dark:text-white truncate">{post.text}</p>
          {post.linkedin_post_urn && (
            <p className="text-xs text-blue-600 dark:text-blue-400 mt-1">URN: {post.linkedin_post_urn}</p>
          )}
          {post.error_message && (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">Error: {post.error_message}</p>
          )}
        </div>
      </td>
      <td className="px-6 py-4 whitespace-nowrap">
        <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${badge.class}`}>
          {badge.label}
        </span>
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 dark:text-gray-400">
        {post.visibility === 'PUBLIC' ? 'Público' : 'Conexiones'}
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 dark:text-gray-400">
        {formatDate(post.created_at)}
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2">
        <button
          onClick={() => onEdit(post.id)}
          className="text-blue-600 hover:text-blue-900 dark:text-blue-400 dark:hover:text-blue-300"
        >
          Editar
        </button>
        {post.status === 'draft' && (
          <button
            onClick={() => onApprove(post)}
            className="text-green-600 hover:text-green-900 dark:text-green-400 dark:hover:text-green-300 ml-2"
          >
            Aprobar
          </button>
        )}
        {(post.status === 'draft' || post.status === 'failed') && (
          <button
            onClick={() => onDelete(post)}
            className="text-red-600 hover:text-red-900 dark:text-red-400 dark:hover:text-red-300 ml-2"
          >
            Eliminar
          </button>
        )}
      </td>
    </tr>
  )
}

export default function PostsPage() {
  const navigate = useNavigate()
  const [posts, setPosts] = useState<Post[]>([])
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'pending' | 'published' | 'failed'>('all')
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalPosts, setTotalPosts] = useState(0)

  async function loadPosts() {
    setLoading(true)
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '20',
      })
      if (statusFilter !== 'all') {
        params.set('status', statusFilter)
      }

      const res = await fetch(`/api/posts?${params}`, { credentials: 'include' })
      if (!res.ok) throw new Error('Failed to load posts')
      const data = await res.json()
      setPosts(data.posts || [])
      setTotalPosts(data.pagination?.total || 0)
      setTotalPages(data.pagination?.pages || 1)
    } catch (error) {
      console.error('Failed to load posts:', error)
      toast.error('Error al cargar posts')
    } finally {
      setLoading(false)
    }
  }

  async function approvePost(post: Post) {
    if (!confirm(`¿Aprobar "${post.text.substring(0, 50)}..." para publicación?`)) return

    try {
      const res = await fetch(`/api/posts/${post.id}/approve`, {
        method: 'POST',
        credentials: 'include',
      })
      if (!res.ok) throw new Error('Failed to approve')
      toast.success('Post aprobado para publicación')
      loadPosts()
    } catch {
      toast.error('Error al aprobar')
    }
  }

  async function deletePost(post: Post) {
    if (!confirm(`¿Eliminar "${post.text.substring(0, 50)}..."?`)) return

    try {
      const res = await fetch(`/api/posts/${post.id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok) throw new Error('Failed to delete')
      toast.success('Post eliminado')
      loadPosts()
    } catch {
      toast.error('Error al eliminar')
    }
  }

  function formatDate(dateStr: string): string {
    return new Date(dateStr).toLocaleDateString('es-ES', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  function getStatusBadge(status: Post['status']) {
    const badges: Record<string, { class: string; label: string }> = {
      draft: { class: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300', label: 'Borrador' },
      pending: { class: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-300', label: 'Pendiente' },
      published: { class: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300', label: 'Publicado' },
      failed: { class: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-300', label: 'Error' },
    }
    return badges[status] || { class: 'bg-gray-100 text-gray-700', label: status }
  }

  useEffect(() => {
    loadPosts()
  }, [statusFilter, page])

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <svg className="animate-spin mx-auto h-8 w-8 text-blue-600" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"/>
        </svg>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Posts</h1>
          <p className="text-gray-600 dark:text-gray-400 mt-1">Gestiona tus borradores y publicaciones</p>
        </div>
        <Link to="/posts/new" className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors">
          <svg className="w-5 h-5 inline mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4" />
          </svg>
          Nuevo Post
        </Link>
      </div>

      <div className="bg-white dark:bg-gray-800 rounded-xl p-4 shadow-sm border border-gray-200 dark:border-gray-700">
        <div className="flex flex-wrap items-center gap-4">
          <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Filtrar:</label>
          <div className="flex gap-2">
            {(['all', 'draft', 'pending', 'published', 'failed'] as const).map((status) => (
              <button
                key={status}
                onClick={() => { setStatusFilter(status); setPage(1); loadPosts() }}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  statusFilter === status
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                }`}
              >
                {status === 'all' ? 'Todos' : status.charAt(0).toUpperCase() + status.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center h-64">
          <svg className="animate-spin mx-auto h-8 w-8 text-blue-600" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"/>
          </svg>
        </div>
      ) : posts.length === 0 ? (
        <div className="p-12 text-center">
          <svg className="mx-auto h-12 w-12 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v8a2 2 0 01-2 2h-4" />
          </svg>
          <h3 className="mt-2 text-lg font-medium text-gray-900 dark:text-white">No hay posts</h3>
          <p className="mt-1 text-gray-500 dark:text-gray-400">Crea tu primer borrador para empezar</p>
          <Link to="/posts/new" className="mt-4 inline-block px-4 py-2 bg-blue-600 text-white font-semibold rounded-lg hover:bg-blue-700 transition-colors">
            Crear primer post
          </Link>
        </div>
      ) : (
        <>
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
            <table className="w-full">
              <thead className="bg-gray-50 dark:bg-gray-800">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Post</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Estado</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Visibilidad</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Creado</th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {posts.map((post) => (
                  <PostRow
                    key={post.id}
                    post={post}
                    onEdit={navigate}
                    onApprove={approvePost}
                    onDelete={deletePost}
                    formatDate={formatDate}
                    getStatusBadge={getStatusBadge}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between">
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Página {page} de {totalPages} • {totalPosts} posts
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => { if (page > 1) { setPage(page - 1); loadPosts() } }}
                  disabled={page === 1}
                  className="px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Anterior
                </button>
                <button
                  onClick={() => { if (page < totalPages) { setPage(page + 1); loadPosts() } }}
                  disabled={page === totalPages}
                  className="px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Siguiente
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}