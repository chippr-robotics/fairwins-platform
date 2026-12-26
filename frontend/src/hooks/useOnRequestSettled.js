/** B-054: call `reread` when the standing notice settles a request, so the page is not left stale. */
import { useEffect, useRef } from 'react'
import { onRequestSettled } from '../lib/relay/sentIntent'

export function useOnRequestSettled(reread) {
  const latest = useRef(reread)
  useEffect(() => {
    latest.current = reread
  })
  useEffect(() => onRequestSettled(() => latest.current()), [])
}
