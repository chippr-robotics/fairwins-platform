/**
 * HashPerpAccount ABI (spec 124) — one member's trading account on HashPerp: the fee wrapper in
 * front of the bare market. An immutable ERC-1167 clone that only its member can call.
 *
 * Kept byte-compatible with contracts/hashperp/IHashPerpAccount.sol (gated by
 * test/hashperp/FrontendAbiParity.test.js). Human-readable fragments.
 */
export const HASH_PERP_ACCOUNT_ABI = [
  // --- reads ---
  'function MAX_FEE_BPS() view returns (uint16)',
  'function hashPerp() view returns (address)',
  'function owner() view returns (address)',
  'function factory() view returns (address)',
  'function balance() view returns (uint256)',
  // --- member actions (owner only) ---
  'function requestOpen(bool isLong, uint256 size, uint256 margin, uint16 maxFeeBps, uint256 maxFee) payable returns (uint256 id)',
  'function requestClose(uint256 positionId) payable',
  'function addMargin(uint256 positionId, uint256 amount) payable',
  'function removeMargin(uint256 positionId, uint256 amount)',
  'function deposit() payable',
  'function withdraw(uint256 amount)',
  'function poke(uint256 maxRequests) returns (uint256 index, uint256 executed)',
  'function sweep()',
  // --- events ---
  'event OpenRequested(uint256 indexed id, bool isLong, uint256 size, uint256 margin, uint256 notional, uint16 feeBps, uint256 fee, address indexed treasury)',
  'event Withdrawn(address indexed owner, uint256 amount)',
  'event Swept(address indexed owner, uint256 amount)',
  // --- errors ---
  'error NotOwner()',
  'error ZeroAddress()',
  'error ZeroAmount()',
  'error FeeAboveQuoted()',
  'error FeeAboveMaximum(uint256 fee, uint256 maxFee)',
  'error FeeAboveCap()',
  'error InsufficientValue(uint256 sent, uint256 fee)',
  'error TreasuryTransferFailed()',
  'error OwnerTransferFailed()',
  'error UnexpectedNativeValue()',
  'error ResidualFunds()',
]
