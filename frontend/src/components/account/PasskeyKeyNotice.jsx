import { useEffect, useRef, useState } from 'react'
import { useNotification } from '../../hooks/useUI'
import { keyName } from '../../lib/passkey/keyName'
import { onOtherKeyRegistered } from '../../lib/passkey/keyRegistration'
import { onPasskeyKeyUsed } from '../../lib/passkey/passkeyKeyEvents'
import { keyUseCopy } from './keyUseCopy'

const madeByPasskey = ({ seedId }) => ({
  type: 'info',
  text:
    `This browser now uses the encryption key your passkey makes, ${keyName(seedId)}. If you switched to another ` +
    'key on a different device and did not register it, restore that one under Recovery ▸ Encryption key phrase.',
})
const otherRegistered = ({ seedId, networks }) => ({
  type: 'warning',
  text:
    `Another encryption key is registered for your account on ${networks.join(' and ')}. This browser still uses ` +
    `${keyName(seedId)}${keyUseCopy().notRegisteredHere} To compare the keys, open Recovery ▸ Encryption key phrase.`,
})

/**
 * Two things a member must hear about the encryption key a browser opened (B-040), whatever screen
 * opened it. It started using the key their passkey makes: a published key or backup fits it, but a
 * switch that was never registered leaves no trace, and only the member knows of one. Or another key is
 * registered by now, which is what a switch on another device looks like from here.
 *
 * The app shows one message at a time and a later one takes its place. These wait for their turn, and
 * come back after another message until the member closes them.
 */
export default function PasskeyKeyNotice() {
  const { notification, showNotification } = useNotification()
  const [waiting, setWaiting] = useState([])
  const onScreen = useRef(null)
  const current = notification?.message ?? null
  const next = waiting[0]

  useEffect(() => {
    const add = (say) => (event) => setWaiting((all) => [...all, say(event)])
    const stops = [onPasskeyKeyUsed(add(madeByPasskey)), onOtherKeyRegistered(add(otherRegistered))]
    return () => stops.forEach((stop) => stop())
  }, [])

  useEffect(() => {
    const before = onScreen.current
    onScreen.current = current
    if (!next || current) return
    // Ours was there and nothing replaced it: the member closed it.
    if (before === next.text) setWaiting((all) => all.slice(1))
    else showNotification(next.text, next.type, 0)
  }, [current, next, showNotification])

  return null
}
