import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { getDeployedNetworks } from '../config/contracts'
import DeployedNetworks from '../components/landing/DeployedNetworks'

describe('getDeployedNetworks()', () => {
  it('lists every chain with a live wagerRegistry, excluding local Hardhat', () => {
    const nets = getDeployedNetworks()
    const ids = nets.map((n) => n.chainId)

    // Public deployments (Polygon, Amoy, Mordor) are present...
    expect(ids).toEqual(expect.arrayContaining([137, 80002, 63]))
    // ...and the local-only Hardhat sandbox (1337) is not.
    expect(ids).not.toContain(1337)
  })

  it('orders mainnets before testnets', () => {
    const nets = getDeployedNetworks()
    const firstTestnetIdx = nets.findIndex((n) => n.isTestnet)
    const lastMainnetIdx = nets.map((n) => n.isTestnet).lastIndexOf(false)
    if (firstTestnetIdx !== -1 && lastMainnetIdx !== -1) {
      expect(lastMainnetIdx).toBeLessThan(firstTestnetIdx)
    }
  })

  it('links each item to the deployed escrow on the chain explorer', () => {
    const polygon = getDeployedNetworks().find((n) => n.chainId === 137)
    expect(polygon.contractUrl).toMatch(/^https:\/\/polygonscan\.com\/address\/0x/)
  })
})

describe('<DeployedNetworks />', () => {
  it('lists each deployed network once and links it to its published contract', () => {
    render(<DeployedNetworks />)
    const list = screen.getByRole('list', { name: 'Deployed contracts' })
    const networks = getDeployedNetworks()
    expect(within(list).getAllByRole('listitem')).toHaveLength(networks.length)
    networks
      .filter((net) => net.contractUrl)
      .forEach((net) => {
        const name = net.isTestnet ? `${net.name} (testnet)` : net.name
        expect(within(list).getByRole('link', { name })).toHaveAttribute('href', net.contractUrl)
      })
  })
})
