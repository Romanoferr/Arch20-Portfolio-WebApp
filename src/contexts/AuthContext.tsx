import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '@/lib/supabase/client'
import { getCurrentSession, signInWithEmail, signOut as signOutService } from '@/services/authService'
import type { Session, User } from '@supabase/supabase-js'

interface AuthContextValue {
  session: Session | null
  user: User | null
  loading: boolean
  error: string | null
  isAuthenticated: boolean
  isAdmin: boolean
  signIn: (email: string, password: string) => Promise<Session | null>
  signOut: () => Promise<void>
  setError: (value: string | null) => void
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

function isAdminUser(user: User | null): boolean {
  return user?.app_metadata?.role === 'admin'
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Tracks an in-flight explicit auth operation (signIn/signOut) so the
  // onAuthStateChange listener does not race and overwrite its result.
  const authOpRef = useRef<{ type: 'signIn' | 'signOut' } | null>(null)

  useEffect(() => {
    let isMounted = true

    const initializeSession = async () => {
      try {
        const { session: currentSession } = await getCurrentSession()

        if (!isMounted) {
          return
        }

        const currentUser = currentSession?.user ?? null

        if (currentSession && !isAdminUser(currentUser)) {
          await signOutService().catch(() => undefined)
          setSession(null)
          setUser(null)
          setError('Acesso restrito a administradores.')
          return
        }

        setSession(currentSession)
        setUser(currentUser)
      } catch (authError) {
        if (!isMounted) {
          return
        }

        setError(authError instanceof Error ? authError.message : 'Não foi possível recuperar a sessão.')
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    void initializeSession()

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      // During an explicit signIn/signOut the returned session is the source
      // of truth. Ignore listener events so they cannot clobber that result.
      if (authOpRef.current) {
        return
      }

      const nextUser = nextSession?.user ?? null

      if (nextSession && !isAdminUser(nextUser)) {
        setSession(null)
        setUser(null)
        setError('Acesso restrito a administradores.')
        setLoading(false)
        void supabase.auth.signOut()
        return
      }

      setSession(nextSession)
      setUser(nextUser)
      setError(null)
      setLoading(false)
    })

    return () => {
      isMounted = false
      authListener?.subscription.unsubscribe()
    }
  }, [])

  const signIn = async (email: string, password: string) => {
    setLoading(true)
    setError(null)
    authOpRef.current = { type: 'signIn' }

    try {
      const { session: nextSession } = await signInWithEmail(email, password)
      const nextUser = nextSession?.user ?? null

      if (!nextUser || !isAdminUser(nextUser)) {
        await signOutService().catch(() => undefined)
        throw new Error('Acesso restrito a administradores.')
      }

      setSession(nextSession)
      setUser(nextUser)
      return nextSession
    } catch (authError) {
      setSession(null)
      setUser(null)
      setError(authError instanceof Error ? authError.message : 'Credenciais inválidas. Tente novamente.')
      throw authError
    } finally {
      authOpRef.current = null
      setLoading(false)
    }
  }

  const signOut = async () => {
    setLoading(true)
    setError(null)
    authOpRef.current = { type: 'signOut' }

    try {
      await signOutService()
      setSession(null)
      setUser(null)
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : 'Não foi possível encerrar a sessão.')
      throw authError
    } finally {
      authOpRef.current = null
      setLoading(false)
    }
  }

  const isAdmin = isAdminUser(user)

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user,
      loading,
      error,
      isAuthenticated: Boolean(user),
      isAdmin,
      signIn,
      signOut,
      setError,
    }),
    [session, user, loading, error, isAdmin],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }

  return context
}
