/**
 * A bundler rail with viem's own transport and errors, so that a test reads what the app reads.
 * Each URL answers from a list: `{ rpc: [code, message] }`, `{ page: [status, body] }`, `{ hash }`,
 * or `'silent'` (a timeout).
 */
import { vi } from 'vitest'
import { createClient, http, HttpRequestError, RpcRequestError, TimeoutError } from 'viem'
import { sendUserOperation } from 'viem/account-abstraction'
import { bundlerTransport } from '../../lib/passkey/bundlerTransport'

const SENDER = '0x000000000000000000000000000000000000a11c'

/** What `eth_sendUserOperation` throws for a JSON-RPC answer. */
export const rpcAnswer = (code, message, request = {}) =>
  new RpcRequestError({ body: { method: 'eth_sendUserOperation', ...request }, url: 'https://bundler.test', error: { code, message } })
export const httpAnswer = (status, details) => new HttpRequestError({ body: {}, url: 'https://bundler.test', status, details })
export const timeout = () => new TimeoutError({ body: {}, url: 'https://bundler.test' })

export function bundlerRail(answers) {
  const sent = []
  vi.stubGlobal('fetch', async (url, init) => {
    const { params, id } = JSON.parse(init.body)
    const host = new URL(url).hostname
    sent.push({ host, nonce: params[0].nonce, sponsored: params[0].paymasterAndData !== '0x' })
    const answer = answers[host].shift()
    if (answer === 'silent') throw timeout()
    if (answer.page) return new Response(answer.page[1], { status: answer.page[0], headers: { 'content-type': 'text/html' } })
    const body = answer.rpc ? { error: { code: answer.rpc[0], message: answer.rpc[1] } } : { result: answer.hash }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...body }), { headers: { 'content-type': 'application/json' } })
  })
  const client = createClient({ transport: bundlerTransport(Object.keys(answers).map((host) => `https://${host}`), { httpImpl: http }) })
  let nonces = 100n
  /** `prepare` runs before the prompt; `sign` is the prompt. Both may throw. */
  const buildAccount = ({ sponsored = true, prepare, sign, getNonce } = {}) =>
    vi.fn(async ({ deps }) => {
      const pays = sponsored && !deps.noPaymaster
      return {
        sponsored: pays,
        account: { getNonce: getNonce ?? (async () => nonces++) },
        bundlerClient: {
          getUserOperationReceipt: async () => ({ success: true, receipt: { transactionHash: '0xtx' } }),
          sendUserOperation: async ({ nonce = nonces++ }) => {
            await prepare?.(pays)
            await sign?.(pays)
            deps.beforeSend()
            return sendUserOperation(client, {
              sender: SENDER,
              nonce,
              callData: '0x',
              callGasLimit: 1n,
              verificationGasLimit: 1n,
              preVerificationGas: 1n,
              maxFeePerGas: 1n,
              maxPriorityFeePerGas: 1n,
              paymasterAndData: pays ? '0xabcd' : '0x',
              signature: '0xaa21aa31',
              entryPointAddress: '0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789',
            })
          },
        },
      }
    })
  return { sent, buildAccount }
}
