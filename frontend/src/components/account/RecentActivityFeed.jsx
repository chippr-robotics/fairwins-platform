import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { getNetwork } from '../../config/networks'
import { networkName } from '../../lib/chains/estate'
import { formatUsd, formatRelativeTime, dayGroupLabel, weekGroupLabel } from '../../lib/account/format'
import SensitiveValue from '../common/SensitiveValue'
import NavIcon from '../nav/NavIcon'
import EmptyState from './EmptyState'
import './RecentActivityFeed.css'

/** kind → icon/label/tone for every ledger activity class (spec 051 US1). */
const KIND_META = {
  deposit: { icon: 'arrowOut', label: 'Deposit', tone: 'out' },
  payout: { icon: 'arrowIn', label: 'Payout', tone: 'in' },
  refund: { icon: 'arrowIn', label: 'Refund', tone: 'in' },
  send: { icon: 'transfer', label: 'Transfer', tone: 'out' },
  vault_deposit: { icon: 'sprout', label: 'Earn deposit', tone: 'out' },
  vault_withdraw: { icon: 'sprout', label: 'Earn withdrawal', tone: 'in' },
  reward_claim: { icon: 'gem', label: 'Rewards claimed', tone: 'in' },
  pool_join: { icon: 'users', label: 'Pool join', tone: 'out' },
  pool_claim: { icon: 'users', label: 'Pool claim', tone: 'in' },
  pool_refund: { icon: 'users', label: 'Pool refund', tone: 'in' },
  voucher_purchase: { icon: 'ticket', label: 'Voucher purchase', tone: 'out' },
  voucher_redeem: { icon: 'ticket', label: 'Voucher redeemed', tone: 'in' },
}

const CLASS_FILTERS = [
  { key: null, label: 'All activity' },
  { key: 'wager', label: 'Wagers' },
  { key: 'transfer', label: 'Transfers' },
  { key: 'earn', label: 'Earn' },
  { key: 'pool', label: 'Pools' },
  { key: 'membership', label: 'Membership' },
]

/** Group-by options for the activity list (spec 074 follow-up). 'day' is the default. */
const GROUP_OPTIONS = [
  { key: 'day', label: 'By day' },
  { key: 'week', label: 'By week' },
  { key: 'none', label: 'No grouping' },
]

function explorerTxUrl(chainId, txHash) {
  // Only real 66-char tx hashes are explorer-linkable (not userOp/intent ids).
  if (!txHash || String(txHash).length !== 66) return null
  const net = getNetwork(Number(chainId))
  const base = net?.explorer?.baseUrl
  if (!base) return null
  return `${base.replace(/\/$/, '')}/tx/${txHash}`
}

function amountLine(e) {
  if (e.valueUsd != null) return formatUsd(e.valueUsd)
  if (e.amount != null) return String(e.amount)
  return null
}

/**
 * Context line saying WHICH wager an entry belongs to: the wager's message
 * (its My Wagers display title, annotated upstream as `wagerTitle`), or the
 * wager id when no title is known — never nothing for a wager entry.
 */
function wagerContextLine(e) {
  if (e.class !== 'wager') return null
  if (e.wagerTitle) return e.wagerTitle
  const id = e.refs?.wagerId
  return id != null && id !== '' ? `Wager #${id}` : null
}

/**
 * Case-insensitive search across everything a member might remember about a
 * transaction: what it was (label/kind/class), the wager's message and id,
 * the token, the amounts (raw and USD-formatted), the tx hash, and a failure
 * reason.
 */
function entryMatchesQuery(e, meta, query) {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const haystack = [
    meta.label,
    e.kind,
    e.class,
    e.wagerTitle,
    e.refs?.wagerId != null ? `#${e.refs.wagerId}` : null,
    e.chainId != null ? networkName(e.chainId) : null,
    e.tokenSymbol,
    e.amount != null ? String(e.amount) : null,
    e.valueUsd != null ? formatUsd(e.valueUsd) : null,
    e.txHash,
    e.failureReason,
    e.status,
  ]
  return haystack.some((v) => v != null && String(v).toLowerCase().includes(q))
}

/**
 * RecentActivityFeed — the Account tab's canonical activity record
 * (spec 051 US1): every ledger class, newest first, with honest failed states
 * and an explicit "date unavailable" state instead of a fabricated relative
 * time (FR-006).
 *
 * Spec 074 follow-up: the class-filter chip row moved behind a Filter button
 * (dropdown), and a search field lives behind a Search icon — the feed leads
 * with the transactions themselves, and the tools appear on demand. A Group
 * button (dropdown, default "By day") interleaves subtle date-bucket headers
 * ahead of the rows they cover.
 *
 * Spec 092: the record is merged across the cohort. Every row shows its own
 * network (text, from the entry's chainId), a network filter composes with
 * the class filter and search, unreachable networks are disclosed by name
 * (`partialChains`), and the pruning marker is per network (`prunedByChain`).
 */
function RecentActivityFeed({
  entries = [],
  chainId,
  staleClasses = [],
  partialChains = [],
  prunedByChain = [],
}) {
  const [classFilter, setClassFilter] = useState(null)
  const [networkFilter, setNetworkFilter] = useState(null)
  const [networkOpen, setNetworkOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [groupBy, setGroupBy] = useState('day')
  const [groupOpen, setGroupOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const filterRef = useRef(null)
  const networkRef = useRef(null)
  const groupRef = useRef(null)
  const searchInputRef = useRef(null)

  // Close the filter/network/group dropdowns on outside click / Escape.
  useEffect(() => {
    if (!filterOpen && !groupOpen && !networkOpen) return undefined
    const onDown = (event) => {
      if (filterOpen && filterRef.current && !filterRef.current.contains(event.target)) setFilterOpen(false)
      if (networkOpen && networkRef.current && !networkRef.current.contains(event.target)) setNetworkOpen(false)
      if (groupOpen && groupRef.current && !groupRef.current.contains(event.target)) setGroupOpen(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setFilterOpen(false)
        setNetworkOpen(false)
        setGroupOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [filterOpen, groupOpen, networkOpen])

  // Opening search focuses the field so "icon → type" is one motion.
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus()
  }, [searchOpen])

  // Networks present in the record (spec 092): derived from the entries, so
  // the filter offers exactly what the member can actually narrow to.
  const networkOptions = useMemo(() => {
    const ids = [...new Set(entries.map((e) => e.chainId).filter((id) => id != null))]
    return [
      { key: null, label: 'All networks' },
      ...ids.map((id) => ({ key: id, label: networkName(id) })),
    ]
  }, [entries])

  const rows = useMemo(() => {
    const byNetwork = networkFilter != null ? entries.filter((e) => e.chainId === networkFilter) : entries
    const byClass = classFilter ? byNetwork.filter((e) => e.class === classFilter) : byNetwork
    if (!query.trim()) return byClass
    return byClass.filter((e) =>
      entryMatchesQuery(e, KIND_META[e.kind] || { label: e.kind }, query),
    )
  }, [entries, classFilter, networkFilter, query])

  const activeFilter = CLASS_FILTERS.find((f) => f.key === classFilter) || CLASS_FILTERS[0]
  const activeNetwork = networkOptions.find((n) => n.key === networkFilter) || networkOptions[0]
  const activeGroup = GROUP_OPTIONS.find((g) => g.key === groupBy) || GROUP_OPTIONS[0]
  const isFiltering = classFilter != null || networkFilter != null || query.trim() !== ''

  // Interleave date-group headers (default: by day) ahead of the rows they
  // cover. Entries arrive newest-first, so same-bucket rows are always
  // contiguous and a header only needs to print when the bucket changes.
  /*
   * Grouped as [{ label, entries }] rather than a flat [header|entry] stream, so each day/week
   * bucket renders as its OWN <ul> preceded by a heading.
   *
   * The previous flat shape put group headers inside the <ul> as `<li role="presentation">`. That
   * strips the element's implicit `listitem` role, which leaves the <ul> directly containing a
   * non-list-item — an axe `list` violation (surfaced by axe-core 4.12; 4.11 missed it), and a
   * real WCAG problem rather than a lint nit.
   *
   * Making the header a plain <li> would fix axe but break the contract these tests document:
   * "group headers are presentational, not list rows". Lifting headers OUT of the list satisfies
   * both — `getAllByRole('listitem')` still returns activity rows only.
   */
  const groupedRows = useMemo(() => {
    if (groupBy === 'none') return [{ label: null, entries: rows }]
    const labelFor = groupBy === 'week' ? weekGroupLabel : dayGroupLabel
    const groups = []
    let current = null
    for (const entry of rows) {
      const label = labelFor(entry.timestamp)
      if (current == null || current.label !== label) {
        current = { label, entries: [] }
        groups.push(current)
      }
      current.entries.push(entry)
    }
    return groups
  }, [rows, groupBy])

  return (
    <section className="account-feed" aria-label="Recent activity">
      <div className="account-feed-header">
        <h3 className="account-feed-title">Recent activity</h3>
        <div className="account-feed-tools">
          <button
            type="button"
            className={`account-feed-tool${searchOpen || query ? ' active' : ''}`}
            aria-label={searchOpen ? 'Hide activity search' : 'Search activity'}
            aria-expanded={searchOpen}
            onClick={() => {
              setSearchOpen((open) => {
                if (open) setQuery('')
                return !open
              })
            }}
          >
            <NavIcon name="search" size={16} />
          </button>
          <div className="account-feed-filter-wrap" ref={filterRef}>
            <button
              type="button"
              className={`account-feed-tool${classFilter != null ? ' active' : ''}`}
              aria-label="Filter activity by type"
              aria-haspopup="menu"
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen((o) => !o)}
            >
              <NavIcon name="sliders" size={16} />
              {classFilter != null && (
                <span className="account-feed-tool-badge">{activeFilter.label}</span>
              )}
            </button>
            {filterOpen && (
              <ul className="account-feed-filter-menu" role="menu" aria-label="Filter activity by type">
                {CLASS_FILTERS.map((f) => (
                  <li key={f.label} role="none">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={classFilter === f.key}
                      className={`account-feed-filter-option${classFilter === f.key ? ' active' : ''}`}
                      onClick={() => {
                        setClassFilter(f.key)
                        setFilterOpen(false)
                      }}
                    >
                      <span className="account-feed-filter-check" aria-hidden="true">
                        {classFilter === f.key ? <NavIcon name="check" size={14} /> : null}
                      </span>
                      {f.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {networkOptions.length > 2 && (
            <div className="account-feed-filter-wrap" ref={networkRef}>
              <button
                type="button"
                className={`account-feed-tool${networkFilter != null ? ' active' : ''}`}
                aria-label="Filter activity by network"
                aria-haspopup="menu"
                aria-expanded={networkOpen}
                onClick={() => setNetworkOpen((o) => !o)}
              >
                <NavIcon name="globe" size={16} />
                {networkFilter != null && (
                  <span className="account-feed-tool-badge">{activeNetwork.label}</span>
                )}
              </button>
              {networkOpen && (
                <ul className="account-feed-filter-menu" role="menu" aria-label="Filter activity by network">
                  {networkOptions.map((n) => (
                    <li key={n.label} role="none">
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={networkFilter === n.key}
                        className={`account-feed-filter-option${networkFilter === n.key ? ' active' : ''}`}
                        onClick={() => {
                          setNetworkFilter(n.key)
                          setNetworkOpen(false)
                        }}
                      >
                        <span className="account-feed-filter-check" aria-hidden="true">
                          {networkFilter === n.key ? <NavIcon name="check" size={14} /> : null}
                        </span>
                        {n.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="account-feed-filter-wrap" ref={groupRef}>
            <button
              type="button"
              className={`account-feed-tool${groupBy !== 'day' ? ' active' : ''}`}
              aria-label="Group activity"
              aria-haspopup="menu"
              aria-expanded={groupOpen}
              onClick={() => setGroupOpen((o) => !o)}
            >
              <NavIcon name="layers" size={16} />
              {groupBy !== 'day' && (
                <span className="account-feed-tool-badge">{activeGroup.label}</span>
              )}
            </button>
            {groupOpen && (
              <ul className="account-feed-filter-menu" role="menu" aria-label="Group activity by">
                {GROUP_OPTIONS.map((g) => (
                  <li key={g.key} role="none">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={groupBy === g.key}
                      className={`account-feed-filter-option${groupBy === g.key ? ' active' : ''}`}
                      onClick={() => {
                        setGroupBy(g.key)
                        setGroupOpen(false)
                      }}
                    >
                      <span className="account-feed-filter-check" aria-hidden="true">
                        {groupBy === g.key ? <NavIcon name="check" size={14} /> : null}
                      </span>
                      {g.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      {searchOpen && (
        <div className="account-feed-search">
          <input
            ref={searchInputRef}
            type="search"
            className="account-feed-search-input"
            placeholder="Search by type, wager, token, amount, or tx hash"
            aria-label="Search activity"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}

      {partialChains.length > 0 && (
        <p className="account-feed-stale" role="status">
          Some networks could not be read: {partialChains.join(', ')}. Their activity is not
          included below.
        </p>
      )}
      {staleClasses.length > 0 && (
        <p className="account-feed-stale" role="status">
          Some activity may be out of date: {staleClasses.join(', ')} could not be refreshed.
        </p>
      )}
      {rows.length === 0 ? (
        isFiltering ? (
          <EmptyState
            compact
            title="No matching activity"
            message="Nothing matches the current filter or search. Clear them to see all activity."
          />
        ) : (
          <EmptyState
            compact
            title="No recent activity"
            message="Your wagers, transfers, earn, pool, and membership activity will appear here."
          />
        )
      ) : (
        <div className="account-feed-list">
          {groupedRows.map((group, gi) => (
          <Fragment key={group.label ?? `group-${gi}`}>
          {group.label != null && (
            // <h4>: the section is already titled by an <h3>, so a group heading sits one level
            // below it. Styling is unchanged — the CSS class carries it.
            <h4 className="account-feed-group-header">{group.label}</h4>
          )}
          <ul className="account-feed-group-items">
          {group.entries.map((e) => {
            const meta = KIND_META[e.kind] || { icon: 'list', label: e.kind, tone: 'out' }
            const url = explorerTxUrl(e.chainId ?? chainId, e.txHash)
            const relative = e.timestamp != null ? formatRelativeTime(e.timestamp) : null
            const amount = amountLine(e)
            const context = wagerContextLine(e)
            const failed = e.status === 'failed'
            return (
              <li className={`account-feed-row${failed ? ' failed' : ''}`} key={e.entryId}>
                <span className={`account-feed-icon tone-${failed ? 'failed' : meta.tone}`} aria-hidden="true">
                  <NavIcon name={failed ? 'close' : meta.icon} size={16} />
                </span>
                <span className="account-feed-main">
                  <span className="account-feed-label">
                    {meta.label}
                    {failed && <span className="account-feed-badge-failed"> Failed</span>}
                    {e.valuationStatus === 'unvalued' && (
                      <span className="account-feed-badge-unvalued" title="No USD value could be determined for this entry"> · unvalued</span>
                    )}
                  </span>
                  {context != null && (
                    <span className="account-feed-context" title={context}>{context}</span>
                  )}
                  {amount != null && (
                    <span className="account-feed-amount">
                      <SensitiveValue>{amount}</SensitiveValue>{' '}
                      <span className="account-feed-token">{e.tokenSymbol || ''}</span>
                    </span>
                  )}
                  {failed && e.failureReason && (
                    <span className="account-feed-reason">{e.failureReason}</span>
                  )}
                </span>
                <span className="account-feed-meta">
                  {e.chainId != null && (
                    <span className="account-feed-network">{networkName(e.chainId)}</span>
                  )}
                  {relative != null ? (
                    <time>{relative}</time>
                  ) : (
                    <span className="account-feed-nodate">date unavailable</span>
                  )}
                  {url && (
                    <a href={url} target="_blank" rel="noopener noreferrer" className="account-feed-link">
                      View tx
                    </a>
                  )}
                </span>
              </li>
            )
          })}
          </ul>
          </Fragment>
          ))}
        </div>
      )}
      {prunedByChain.map((p) => (
        <p className="account-feed-pruned" key={p.chainId}>
          Entries on {p.network} before {new Date(p.before).toLocaleDateString()} were pruned from
          device history; on-chain activity remains recoverable.
        </p>
      ))}
    </section>
  )
}

export default RecentActivityFeed
