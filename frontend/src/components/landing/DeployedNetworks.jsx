import { getDeployedNetworks } from '../../config/contracts'

/**
 * The networks the contracts are deployed on, each linking to its published address on that
 * network's explorer. Absent when nothing is recorded.
 */
export default function DeployedNetworks() {
  const networks = getDeployedNetworks()
  if (networks.length === 0) return null

  return (
    <ul className="lp-networks" aria-label="Deployed contracts">
      {networks.map((net) => {
        const label = net.isTestnet ? `${net.name} (testnet)` : net.name
        return (
          <li key={net.chainId}>
            {net.contractUrl ? (
              <a href={net.contractUrl} target="_blank" rel="noopener noreferrer">{label}</a>
            ) : (
              label
            )}
          </li>
        )
      })}
    </ul>
  )
}
