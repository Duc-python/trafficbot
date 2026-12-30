import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ControlEvent, ControlSnapshot } from '../types/control'
import { snapshot, UnauthorizedError, type Connection } from '../services/control'

export function useControl(connection: Connection | null) {
  const client = useQueryClient()
  const [live, setLive] = useState(false)
  const query = useQuery({
    queryKey: ['snapshot', connection?.baseUrl, connection?.token],
    queryFn: () => snapshot(connection!),
    enabled: !!connection,
    retry: (failureCount, error) => !(error instanceof UnauthorizedError) && failureCount < 1,
    refetchInterval: 10000,
  })
  useEffect(() => {
    if (!connection) { setLive(false); return }
    let disposed = false
    let socket: WebSocket | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    function open() {
      try {
        const protocols = connection!.token ? ['trafficbot', connection!.token] : ['trafficbot']
        socket = new WebSocket(connection!.baseUrl.replace(/^http/, 'ws') + '/events', protocols)
      } catch {
        return
      }
      socket.onopen = () => {
        setLive(true)
        void client.invalidateQueries({ queryKey: ['snapshot', connection!.baseUrl, connection!.token] })
      }
      socket.onmessage = message => {
        try {
          const event = JSON.parse(message.data) as ControlEvent
          const key = ['snapshot', connection!.baseUrl, connection!.token]
          if (event.type === 'snapshot') {
            client.setQueryData(key, event.data as ControlSnapshot)
          } else if (event.type === 'system.updated') {
            client.setQueryData<ControlSnapshot>(key, current => current ? { ...current, system: event.system } : current)
          } else if (event.type === 'worker.updated') {
            client.setQueryData<ControlSnapshot>(key, current => {
              if (!current) return current
              const exists = current.workers.some(w => w.id === event.worker.id)
              return { ...current, workers: exists ? current.workers.map(w => w.id === event.worker.id ? event.worker : w) : [...current.workers, event.worker] }
            })
          } else if (event.type === 'worker.offline') {
            client.setQueryData<ControlSnapshot>(key, current => current ? { ...current, workers: current.workers.filter(w => w.id !== event.workerId) } : current)
          }
        } catch { socket?.close() }
      }
      socket.onclose = () => {
        setLive(false)
        if (!disposed) timer = setTimeout(open, 2500)
      }
      socket.onerror = () => socket?.close()
    }
    open()
    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      socket?.close()
      setLive(false)
    }
  }, [connection, client])
  return { ...query, live }
}
