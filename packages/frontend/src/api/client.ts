const API_BASE = '/api'

declare const window: unknown

async function fetchWithAuth(url: string, options: RequestInit = {}) {
  return fetch(`${API_BASE}${url}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })
}

export interface Post {
  id: string
  user_id: string
  text: string
  visibility: 'PUBLIC' | 'CONNECTIONS'
  status: 'draft' | 'pending' | 'published' | 'failed'
  linkedin_post_urn: string | null
  error_message: string | null
  created_at: string
  published_at: string | null
}

export interface PostsResponse {
  posts: Post[]
  pagination: {
    page: number
    limit: number
    total: number
    pages: number
  }
}

export interface LinkedInStatus {
  connected: boolean
  tokenExpired?: boolean
  expiresAt?: string
  scope?: string
}

export interface QuotaStatus {
  date: string
  timezone: string
  limits: {
    publish_post: number
    message_reply: number
    profile_update: number
  }
  used: {
    publish_post: number
    message_reply: number
    profile_update: number
  }
  remaining: {
    publish_post: number
    message_reply: number
    profile_update: number
  }
}

export interface PostWithPagination {
  posts: Post[]
  pagination: {
    page: number
    limit: number
    total: number
    pages: number
  }
}

export interface ApiResponse<T> {
  data?: T
  error?: string
  pagination?: {
    page: number
    limit: number
    total: number
    pages: number
  }
}

interface PostsListResponse {
  posts: Post[]
  pagination: {
    page: number
    limit: number
    total: number
    pages: number
  }
}

interface CreatePostResponse {
  id: string
  status: string
}

export async function getPosts(params: { page?: number; limit?: number; status?: string } = {}): Promise<PostsListResponse> {
  const searchParams = new URLSearchParams()
  if (params.page) searchParams.set('page', String(params.page))
  if (params.limit) searchParams.set('limit', String(params.limit))
  if (params.status && params.status !== 'all') searchParams.set('status', params.status)

  const res = await fetchWithAuth(`/posts?${searchParams.toString()}`)
  if (!res.ok) throw new Error('Failed to fetch posts')
  return res.json() as Promise<PostsListResponse>
}

export async function createPost(data: { text: string; visibility?: 'PUBLIC' | 'CONNECTIONS' }): Promise<CreatePostResponse> {
  const res = await fetchWithAuth('/posts', {
    method: 'POST',
    body: JSON.stringify({ text: data.text, visibility: data.visibility || 'PUBLIC' }),
  })
  if (!res.ok) throw new Error('Failed to create post')
  return res.json() as Promise<CreatePostResponse>
}

export async function updatePost(id: string, data: Partial<{ text: string; visibility: 'PUBLIC' | 'CONNECTIONS' }>): Promise<void> {
  const res = await fetchWithAuth(`/posts/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error('Failed to update post')
}

export async function deletePost(id: string): Promise<void> {
  const res = await fetchWithAuth(`/posts/${id}`, { method: 'DELETE' })
  if (!res.ok) throw new Error('Failed to delete post')
}

export async function approvePost(id: string): Promise<void> {
  const res = await fetchWithAuth(`/posts/${id}/approve`, { method: 'POST' })
  if (!res.ok) throw new Error('Failed to approve post')
}

export async function getLinkedInStatus(): Promise<LinkedInStatus> {
  const res = await fetchWithAuth('/linkedin/status')
  if (!res.ok) return { connected: false }
  return res.json() as Promise<LinkedInStatus>
}

export async function disconnectLinkedIn(): Promise<void> {
  const res = await fetchWithAuth('/linkedin/disconnect', { method: 'DELETE' })
  if (!res.ok) throw new Error('Failed to disconnect')
}

export async function getQuotaStatus(): Promise<QuotaStatus> {
  const res = await fetchWithAuth('/quota/status')
  if (!res.ok) throw new Error('Failed to fetch quota')
  return res.json() as Promise<QuotaStatus>
}

export async function loginWithLinkedIn(): Promise<void> {
  if (typeof window !== 'undefined') {
    (window as { location: { href: string } }).location.href = '/auth/linkedin'
  }
}

export async function logout(): Promise<void> {
  const res = await fetchWithAuth('/auth/logout', { method: 'POST' })
  if (!res.ok) throw new Error('Failed to logout')
}