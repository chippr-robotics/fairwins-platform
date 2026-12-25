/**
 * HashPerpAccountFactory ABI (spec 124) — creates each member's HashPerp trading account and is
 * where the terms for a NEW position are read from: the fee rate and treasury (spec-060
 * FeeRouter), the pause, and sanctions screening. It never holds a member's coin.
 *
 * Kept byte-compatible with contracts/hashperp/IHashPerpAccountFactory.sol (gated by
 * test/hashperp/FrontendAbiParity.test.js). Human-readable fragments.
 */
export const HASH_PERP_ACCOUNT_FACTORY_ABI = [
  // --- reads ---
  'function hashPerpOpenServiceId() view returns (bytes32)',
  'function hashPerp() view returns (address)',
  'function accountTemplate() view returns (address)',
  'function feeRouter() view returns (address)',
  'function sanctionsGuard() view returns (address)',
  'function accountOf(address owner) view returns (address)',
  'function ownerOfAccount(address account) view returns (address)',
  'function openTerms(address owner) view returns (uint16 feeBps, address treasury)',
  'function paused() view returns (bool)',
  'function GUARDIAN_ROLE() view returns (bytes32)',
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  // --- member actions ---
  'function createAccount() returns (address account)',
  'function createAccountAndOpen(bool isLong, uint256 size, uint256 margin, uint16 maxFeeBps, uint256 maxFee) payable returns (address account, uint256 id)',
  // --- admin ---
  'function setAccountTemplate(address newTemplate)',
  'function setFeeRouter(address newRouter)',
  'function setSanctionsGuard(address newGuard)',
  'function pause()',
  'function unpause()',
  // --- events ---
  'event AccountCreated(address indexed owner, address indexed account)',
  'event TemplateUpdated(address indexed oldTemplate, address indexed newTemplate, address indexed actor)',
  'event FeeRouterUpdated(address indexed oldRouter, address indexed newRouter, address indexed actor)',
  'event SanctionsGuardUpdated(address indexed oldGuard, address indexed newGuard, address indexed actor)',
  // --- errors ---
  'error ZeroAddress()',
  'error AccountExists(address account)',
  'error TemplateMarketMismatch()',
  'error EnforcedPause()',
  'error SanctionedAddress(address account)',
]
