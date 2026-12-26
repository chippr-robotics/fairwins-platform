/**
 * HashPerpView (spec 124) — the Hashprice view inside Trade: the Ethereum Classic hashprice swap,
 * traded through the member's own on-chain trading account.
 *
 * The market shown is the one on the wallet's network where it is recorded there, else the one in
 * the build's cohort; it is read on ITS chain either way. Every read is three-state:
 * an unreadable market is a sentence and a retry, never zeros. Where the account factory is not
 * deployed the market is read-only and no control that would throw is rendered. A request is
 * "requested", never "opened", until the chain executes it.
 */
import { useIncompleteLock } from '../../hooks/useIncompleteLock'
import { useState } from 'react'
import NetworkPill from '../ui/NetworkPill'
import InfoTip from '../ui/InfoTip'
import SensitiveValue from '../common/SensitiveValue'
import { useNotification } from '../../hooks/useUI'
import { useHashPerpMarket } from '../../hooks/useHashPerpMarket'
import { useHashPerpAccount } from '../../hooks/useHashPerpAccount'
import { useHashPerpTrade } from '../../hooks/useHashPerpTrade'
import { NETWORKS } from '../../config/networks'
import { useHashPerpChainId } from '../../hooks/useHashPerpChainId'
import { getContractAddressForChain } from '../../config/contracts'
import { getBlockscoutUrl } from '../../config/blockExplorer'
import { maxFeeBpsFor } from '../../lib/fees/feeQuote'
import { openCall, pokeCall, requestedPositionId } from '../../lib/hashperp/calls'
import { unitLabel } from '../../lib/hashperp/math'
import HashPerpMarketTiles from './HashPerpMarketTiles'
import HashPerpTicket from './HashPerpTicket'
import HashPerpPositions from './HashPerpPositions'
import HashPerpActionSheet from './HashPerpActionSheet'
import { coin } from './display'
import './HashPerp.css'

const EMPTY_FORM = { isLong: false, size: '', margin: '' }

function outcomeText(kind, status, noticeBlocks, positionId = null) {
  if (status === 'proposed') return 'Proposed to the vault. Nothing happens until its signers approve and execute it.'
  if (status === 'submitted') return 'Submitted. It is not confirmed yet.'
  const notice = noticeBlocks.toLocaleString('en-US')
  return {
    open: `Position requested${positionId != null ? ` (number ${positionId})` : ''}. It opens after ${notice} blocks, at the index of the block that executes it.`,
    close: `Close requested. The position keeps its exposure for ${notice} blocks, until the close is executed.`,
    add: 'Margin added.',
    remove: 'Margin moved to your trading account balance.',
    withdraw: 'Withdrawal confirmed.',
    poke: 'Execution transaction confirmed. Any bounties are in your trading account balance.',
  }[kind]
}

export default function HashPerpView() {
  const chainId = useHashPerpChainId()
  const { showNotification } = useNotification()
  const trade = useHashPerpTrade(chainId)
  const { reading, feeQuote, refresh: refreshMarket } = useHashPerpMarket(chainId)
  const { account, positions, refresh: refreshAccount, findPosition } = useHashPerpAccount(chainId, trade.owner)
  const [form, setForm] = useState(EMPTY_FORM)
  const [action, setAction] = useState(null)
  const [openError, setOpenError] = useState(null)
  const [openNotice, setOpenNotice] = useState(null)
  const [footerError, setFooterError] = useState(null)
  // Spec 126. The poke has no input, so only leaving the view releases it.
  const openLock = useIncompleteLock(JSON.stringify(form))
  const pokeLock = useIncompleteLock('poke')

  if (chainId == null) {
    return (
      <div className="hp-view">
        <p className="hp-notice" role="status">
          The hashprice market is not deployed on any network this app uses.
        </p>
      </div>
    )
  }

  const network = NETWORKS[chainId]
  const symbol = network.nativeCurrency.symbol
  const contract = getContractAddressForChain('hashPerp', chainId)
  const factoryDeployed = Boolean(getContractAddressForChain('hashPerpAccountFactory', chainId))
  const explorer = getBlockscoutUrl(chainId, contract)

  const header = (
    <header className="hp-header">
      <div className="hp-title">
        <h3>Hashprice</h3>
        <InfoTip label="About the hashprice swap">
          A hashprice swap tracks what one unit of Ethereum Classic mining hashrate earns per day, paid in {symbol}. A long
          receives that index and a short pays it, so a miner can short to fix revenue. It does not expire.
        </InfoTip>
        <NetworkPill chainId={chainId} name={network.name} />
      </div>
      <p className="hp-warning">
        Unaudited research contract on {network.isTestnet ? `a test network (${network.name})` : network.name}. Do not use
        funds that matter.
      </p>
    </header>
  )

  if (!reading || reading.status !== 'read') {
    return (
      <div className="hp-view">
        {header}
        {!reading ? (
          <p className="hp-hint" role="status">
            Reading the market…
          </p>
        ) : (
          <div className="hp-notice" role="alert">
            <p>The market on {network.name} could not be read, so no figures are shown.</p>
            <button type="button" className="hp-btn-quiet" onClick={refreshMarket}>
              Try again
            </button>
          </div>
        )}
      </div>
    )
  }

  const { market, params, maxRequestPrice, minSize } = reading.value
  const accountValue = account?.status === 'read' ? account.value : null
  const tradingAccount = accountValue?.account ?? null
  const unit = unitLabel(params.unitHashrate)
  const canWrite = trade.writeRail.kind !== 'unavailable'
  const due = market.dueRequests

  const run = async (kind, call) => {
    const result = await trade.execute(call)
    const message = outcomeText(kind, result.status, params.noticeBlocks, kind === 'open' ? requestedPositionId(result.logs) : null)
    showNotification(message, result.status === 'mined' ? 'success' : 'info')
    refreshMarket()
    refreshAccount()
    return message
  }

  const open = async (quote) => {
    setOpenError(null)
    setOpenNotice(null)
    try {
      const call = openCall({
        account: tradingAccount,
        factory: accountValue.factory,
        isLong: form.isLong,
        size: quote.size,
        margin: quote.margin,
        maxFeeBps: maxFeeBpsFor(feeQuote),
        maxFee: quote.maxFee,
        value: quote.total,
      })
      setOpenNotice(await run('open', call))
      setForm(EMPTY_FORM)
    } catch (err) {
      openLock.note(err)
      setOpenError(err.message)
    }
  }

  const poke = async () => {
    setFooterError(null)
    try {
      await run('poke', pokeCall({ account: tradingAccount, due }))
    } catch (err) {
      pokeLock.note(err)
      setFooterError(err.message)
    }
  }

  return (
    <div className="hp-view">
      {header}
      <HashPerpMarketTiles market={market} params={params} symbol={symbol} />

      {!factoryDeployed ? (
        <p className="hp-notice" role="status">
          Trading through FairWins is not available on {network.name} yet because the trading-account contract has not
          been deployed there.
        </p>
      ) : (
        <>
          <HashPerpTicket
            form={form}
            onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
            market={market}
            params={params}
            maxRequestPrice={maxRequestPrice}
            minSize={minSize}
            feeQuote={feeQuote}
            account={account}
            writeRail={trade.writeRail}
            symbol={symbol}
            busy={trade.busy}
            locked={openLock.locked}
            onSubmit={open}
            error={openError}
            notice={openNotice}
            isVault={trade.isVault}
          />

          {trade.owner && (
            <>
              <section className="hp-card" aria-label="Your trading account">
                <h4>Your trading account</h4>
                {!account ? (
                  <p className="hp-hint">Reading your trading account…</p>
                ) : account.status !== 'read' ? (
                  <p className="hp-notice" role="alert">
                    Your trading account could not be read.{' '}
                    <button type="button" className="hp-btn-quiet" onClick={refreshAccount}>
                      Try again
                    </button>
                  </p>
                ) : !tradingAccount ? (
                  <p className="hp-hint">
                    Created with your first position, in the same transaction.
                    {trade.isVault && ' It will belong to the vault address.'}
                  </p>
                ) : (
                  <>
                    <dl className="hp-stats">
                      <div>
                        <dt>Address{trade.isVault ? ' (belongs to the vault)' : ''}</dt>
                        <dd className="hp-address">{tradingAccount}</dd>
                      </div>
                      <div>
                        <dt>Balance on HashPerp</dt>
                        <dd>
                          <SensitiveValue>{coin(accountValue.balance, symbol)}</SensitiveValue>
                        </dd>
                      </div>
                    </dl>
                    <p className="hp-hint">Unused request price and closed positions&apos; payouts collect here.</p>
                    {canWrite && (
                      <div className="hp-actions">
                        <button
                          type="button"
                          className="hp-btn-quiet"
                          disabled={!(accountValue.balance > 0n)}
                          onClick={() => setAction({ type: 'withdraw' })}
                        >
                          Withdraw
                        </button>
                      </div>
                    )}
                    {!canWrite && (
                      <p className="hp-notice" role="status">
                        {trade.writeRail.reason}
                      </p>
                    )}
                  </>
                )}
              </section>
              {accountValue && (
                <HashPerpPositions
                  positions={positions}
                  hasAccount={Boolean(tradingAccount)}
                  onRetry={refreshAccount}
                  onFind={findPosition}
                  market={market}
                  params={params}
                  unit={unit}
                  symbol={symbol}
                  canWrite={canWrite}
                  onAction={(type, view) => setAction({ type, view })}
                />
              )}
            </>
          )}
        </>
      )}

      <footer className="hp-footer">
        <p>
          Request queue: {market.queuedRequests.toString()} waiting, {due.toString()} due.
        </p>
        {factoryDeployed && tradingAccount && canWrite && due > 0n && (
          <>
            <p>Executing due requests pays a bounty for each into your trading account balance. You pay the network fee.</p>
            <button type="button" className="hp-btn-quiet" disabled={trade.busy || pokeLock.locked} onClick={poke}>
              Execute due requests
            </button>
          </>
        )}
        {footerError && (
          <p className="hp-error" role="alert">
            {footerError}
          </p>
        )}
        <p>
          The price of a request pays whoever executes requests and takes the index&apos;s readings.
          {feeQuote?.available && feeQuote.bps > 0 &&
            ' The FairWins fee is taken once, when a position is requested, and sent to the FairWins treasury. Closing, margin and withdrawal carry no platform fee.'}
        </p>
        {explorer && (
          <a className="hp-link" href={explorer} target="_blank" rel="noopener noreferrer">
            View the market contract on the explorer
          </a>
        )}
      </footer>

      {action && tradingAccount && (
        <HashPerpActionSheet
          action={action}
          onClose={() => setAction(null)}
          account={tradingAccount}
          balance={accountValue.balance}
          walletBalance={accountValue.walletBalance}
          maxRequestPrice={maxRequestPrice}
          noticeBlocks={params.noticeBlocks}
          symbol={symbol}
          busy={trade.busy}
          deferred={trade.isVault}
          onSubmit={run}
        />
      )}
    </div>
  )
}
