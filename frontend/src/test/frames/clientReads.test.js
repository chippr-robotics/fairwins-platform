/**
 * What the installed viem and ethers really return for a type-6 receipt, transaction and block
 * (spec 126 SC-002) — through a local JSON-RPC server, not through a hand-made client.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { createPublicClient, http as viemHttp } from 'viem'
import { ethers } from 'ethers'
import { waitForReceipt, providerLike } from '../../lib/chains/ethersCompat'
import { assertCompleteOutcome, isFrameType } from '../../lib/chains/receiptOutcome'
import { PARTIAL, BLOCK_WITH_FRAME_TX } from '../fixtures/frameTransactions'

/** The suite's global `fetch` is a stub, so viem is given one that really opens the socket. */
function socketFetch(url, init) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: init.method, headers: init.headers }, (response) => {
      let body = ''
      response.on('data', (d) => (body += d))
      response.on('end', () =>
        resolve(new Response(body, { status: response.statusCode, headers: { 'content-type': 'application/json' } })),
      )
    })
    request.on('error', reject)
    request.end(init.body)
  })
}

let server
let client
let provider

beforeAll(async () => {
  server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (d) => (body += d))
    request.on('end', () => {
      const answer = ({ id, method, params }) => ({
        jsonrpc: '2.0',
        id,
        result:
          {
            eth_chainId: '0x89',
            eth_blockNumber: '0x20',
            eth_getTransactionReceipt: PARTIAL.receipt,
            eth_getTransactionByHash: PARTIAL.transaction,
            eth_getBlockByNumber: params?.[1]
              ? BLOCK_WITH_FRAME_TX
              : { ...BLOCK_WITH_FRAME_TX, transactions: BLOCK_WITH_FRAME_TX.transactions.map((t) => t.hash) },
          }[method] ?? null,
      })
      const json = JSON.parse(body)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(Array.isArray(json) ? json.map(answer) : answer(json)))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  client = createPublicClient({ transport: viemHttp(url, { fetchFn: socketFetch }) })
  provider = new ethers.JsonRpcProvider(url, 137, { staticNetwork: true })
})

afterAll(async () => {
  provider.destroy()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

describe('viem', () => {
  it('keeps the receipt type, payer and frame receipts', async () => {
    const receipt = await client.getTransactionReceipt({ hash: PARTIAL.hash })
    expect(receipt.type).toBe('0x6')
    expect(receipt.status).toBe('reverted')
    expect(receipt.payer).toBe(PARTIAL.receipt.payer)
    expect(receipt.frameReceipts).toHaveLength(4)
  })

  it('leaves `type`, `gas` and `value` off the transaction, and never zeroes them', async () => {
    const tx = await client.getTransaction({ hash: PARTIAL.hash })
    expect(tx.type).toBeUndefined()
    expect(tx.typeHex).toBe('0x6')
    expect(isFrameType(tx)).toBe(true)
    expect(tx.gas).toBeUndefined()
    expect(tx.value).toBeUndefined()
    expect(tx.to).toBeNull()
    expect(tx.frames).toHaveLength(4)
  })

  it('reads a block holding a frame transaction and an unknown type', async () => {
    const block = await client.getBlock({ includeTransactions: true })
    expect(block.transactions.map((t) => t.typeHex)).toEqual(['0x6', '0x7f'])
  })

  it('reads the partial result end to end', async () => {
    await expect(waitForReceipt(client, PARTIAL.hash)).rejects.toMatchObject({ code: 'PARTIAL_EXECUTION' })
    await expect(providerLike(client).getBlock(16)).resolves.toMatchObject({ number: 16 })
  })
})

describe('ethers', () => {
  it('drops payer and frame receipts from a receipt', async () => {
    const receipt = await provider.getTransactionReceipt(PARTIAL.hash)
    expect(receipt.type).toBe(6)
    expect(receipt.status).toBe(0)
    expect(receipt.payer).toBeUndefined()
    expect(receipt.frameReceipts).toBeUndefined()
  })

  it('refuses the transaction and a block with transactions', async () => {
    await expect(provider.getTransaction(PARTIAL.hash)).rejects.toThrow(/gasLimit/)
    await expect(provider.getBlock(16, true)).rejects.toThrow(/gasLimit/)
    await expect(provider.getBlock(16)).resolves.toMatchObject({ number: 16 })
  })

  it('gives waitForTransaction a status-0 receipt, which assertCompleteOutcome still reads', async () => {
    const receipt = await provider.waitForTransaction(PARTIAL.hash)
    expect(receipt.status).toBe(0)
    await expect(assertCompleteOutcome(receipt, client)).rejects.toMatchObject({ code: 'PARTIAL_EXECUTION' })
  })
})
