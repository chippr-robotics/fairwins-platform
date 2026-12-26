/**
 * Titles for a Verify verdict, shared by the result in the sheet and the row on the page, so the two
 * cannot say different things about one check.
 *
 * A status alone is not enough: "Signature does not match" is false for a retired key, and "Signature
 * is valid" says more than an offline match can know (spec 126). `VERDICT_CODE` names those cases.
 */
import { VERDICT_CODE, VERIFY_STATUS } from './verifyMessage'

const TITLE_BY_CODE = {
  [VERDICT_CODE.KEY_MATCH]: "Signed with this address's key",
  [VERDICT_CODE.SIGNER_FOUND]: 'Signer found',
  [VERDICT_CODE.KEY_RETIRED]: 'This key has been retired',
  [VERDICT_CODE.KEY_UNREAD]: 'Could not be checked',
  [VERDICT_CODE.ACCOUNT_DECLINED]: 'Not accepted by the account',
}

const TITLE_BY_STATUS = {
  [VERIFY_STATUS.VALID]: 'Signature is valid',
  [VERIFY_STATUS.INVALID]: 'Signature does not match',
  [VERIFY_STATUS.UNVERIFIABLE]: 'Could not be checked',
}

/**
 * The headline in the sheet.
 *
 * For an unsettled result, "Could not be checked" is right when we genuinely could not look, and
 * wrong when we looked offline and learned something definite. Leading with the established fact
 * means the member reads the answer they actually have.
 */
export function verdictTitle(verdict) {
  if (TITLE_BY_CODE[verdict.code]) return TITLE_BY_CODE[verdict.code]
  if (verdict.status === VERIFY_STATUS.UNVERIFIABLE && verdict.canCheckOnChain) {
    return verdict.signer ? 'Signed by a different address' : 'Only that account can answer'
  }
  return TITLE_BY_STATUS[verdict.status]
}

/** The one-line state on the entry row. A retired key names its network: nothing else on the row does. */
export function verdictSummary(verdict) {
  const title = TITLE_BY_CODE[verdict.code] ?? TITLE_BY_STATUS[verdict.status]
  const where = verdict.code === VERDICT_CODE.KEY_RETIRED && verdict.network ? ` on ${verdict.network}` : ''
  return `Last check: ${title[0].toLowerCase()}${title.slice(1)}${where}`
}
