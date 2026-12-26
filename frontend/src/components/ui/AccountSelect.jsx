import { useCallback, useEffect, useRef, useState } from 'react'
import AccountAvatar from '../account/AccountAvatar'
import { ACCOUNT_KIND_TAG, shortAccountAddr } from '../../hooks/useAccountSwitcher'
import './AccountSelect.css'

/**
 * Which account to act as: the personal wallet, a vault, or a recovered or hardware account. Takes
 * `accounts` and the chosen id from `useAccountSwitcher`. A lone account is a plain row, because there
 * is nothing to choose. Presentational: switching belongs to the caller.
 */
export default function AccountSelect({ accounts = [], value, onChange, disabled = false }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)

  const selected = accounts.find((a) => a.id === value) || accounts[0] || null
  const collapsible = accounts.length > 1

  useEffect(() => {
    if (!open) return undefined
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const handleSelect = useCallback(
    (account) => {
      onChange?.(account)
      setOpen(false)
    },
    [onChange],
  )

  const row = (account) => (
    <>
      <AccountAvatar address={account.address} size={20} />
      <span className="acct-select-label">
        {account.label || shortAccountAddr(account.address)}
        {ACCOUNT_KIND_TAG[account.kind] && <span className="acct-select-tag">{ACCOUNT_KIND_TAG[account.kind]}</span>}
      </span>
      {account.label && account.label !== shortAccountAddr(account.address) && (
        <span className="acct-select-addr">{shortAccountAddr(account.address)}</span>
      )}
    </>
  )

  if (!selected) {
    return (
      <div className="acct-select-static">
        <span className="acct-select-addr">No account</span>
      </div>
    )
  }

  if (!collapsible) {
    return (
      <div className="acct-select-static" aria-label="Sending account">
        {row(selected)}
      </div>
    )
  }

  return (
    <div className="acct-select" ref={wrapRef}>
      <button
        type="button"
        className="acct-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Sending account"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="acct-select-current">{row(selected)}</span>
        <span className="acct-select-chevron" aria-hidden="true">▾</span>
      </button>

      {open && (
        <ul className="acct-select-list" role="listbox" aria-label="Sending accounts">
          {accounts.map((account) => (
            <li key={account.id} className="acct-select-li">
              <button
                type="button"
                role="option"
                aria-selected={account.id === selected.id}
                className={`acct-select-option ${account.id === selected.id ? 'active' : ''}`}
                onClick={() => handleSelect(account)}
              >
                {row(account)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
