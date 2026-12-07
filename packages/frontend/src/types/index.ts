export interface User {
  id: string
  email: string
  name: string
  avatar_url: string | null
  linkedin_connected: boolean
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
