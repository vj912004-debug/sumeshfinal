import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { App } from './shell.tsx'
import './styles.css'
import { useApp } from './api.ts'

if (useApp.getState().dark) document.documentElement.classList.add('dark')
export const client = new QueryClient({ defaultOptions: { queries: { retry: (n, e: any) => n < 1 && !(e?.status >= 400 && e.status < 500), staleTime: 15_000, networkMode: 'always', refetchOnWindowFocus: false }, mutations: { networkMode: 'always' } } })
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><App /></QueryClientProvider></StrictMode>)
if (import.meta.env.PROD && 'serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}))
