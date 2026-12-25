// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IHashPerpAccount
/// @notice One member's trading account on HashPerp: the fee wrapper in front of the bare market
///         (spec 124). It is an immutable ERC-1167 clone that only its member can call. It
///         forwards to HashPerp, where it is the account of record, and takes the platform fee
///         on a request to open.
/// @dev    Invariants the implementation must hold:
///         - Only `owner()` can call a state-changing function. There is no operator, no factory
///           privilege after initialisation, and no rescue: no role anywhere can move what the
///           account holds on HashPerp.
///         - The account holds no native coin between transactions. Coin HashPerp pays it is
///           forwarded to the owner in the same call.
///         - The fee is taken on `requestOpen` only, at most `MAX_FEE_BPS` of the position's
///           notional at this block's index, never above the rate or the amount the member
///           consented to.
///         - Nothing that reduces exposure or returns value consults the factory: a pause, a
///           screening change or a broken fee router can stop a NEW position and nothing else.
interface IHashPerpAccount {
    /// @notice A position was requested through this account.
    /// @param id        HashPerp's position id.
    /// @param notional  `size * index / 1e18` at this block's index, rounded up: the fee base.
    /// @param feeBps    The rate charged (zero when no fee was taken).
    /// @param fee       Wei sent to `treasury`.
    event OpenRequested(
        uint256 indexed id,
        bool isLong,
        uint256 size,
        uint256 margin,
        uint256 notional,
        uint16 feeBps,
        uint256 fee,
        address indexed treasury
    );
    /// @notice `amount` wei left HashPerp for the owner's wallet.
    event Withdrawn(address indexed owner, uint256 amount);
    /// @notice Coin that reached the account outside a withdrawal was sent to the owner.
    event Swept(address indexed owner, uint256 amount);

    error NotOwner();
    error ZeroAddress();
    error ZeroAmount();
    /// @dev The live rate is above the rate the member was shown.
    error FeeAboveQuoted();
    /// @dev The fee in wei is above the most the member agreed to pay.
    error FeeAboveMaximum(uint256 fee, uint256 maxFee);
    /// @dev The factory reported a rate above the cap in this contract's code.
    error FeeAboveCap();
    /// @dev `msg.value` does not cover the fee.
    error InsufficientValue(uint256 sent, uint256 fee);
    error TreasuryTransferFailed();
    error OwnerTransferFailed();
    /// @dev Native coin arrived from an address other than HashPerp.
    error UnexpectedNativeValue();
    /// @dev The account would have kept native coin after the call.
    error ResidualFunds();

    /// @notice Hard ceiling on the fee, in basis points of notional (2.5%). In code, not config.
    function MAX_FEE_BPS() external view returns (uint16);

    /// @notice The HashPerp market this account trades on. Fixed in the template's code.
    function hashPerp() external view returns (address);

    /// @notice The member this account belongs to. Set once.
    function owner() external view returns (address);

    /// @notice The factory that created the account: the source of the fee rate, the treasury,
    ///         the pause and the screening for NEW positions. Set once.
    function factory() external view returns (address);

    /// @notice One-time initialisation by the factory, in the transaction that creates the clone.
    function initialize(address owner_) external;

    /// @notice Initialises and requests the member's first position in one transaction. Same
    ///         arguments and rules as `requestOpen`.
    function initializeAndOpen(
        address owner_,
        bool isLong,
        uint256 size,
        uint256 margin,
        uint16 maxFeeBps,
        uint256 maxFee
    ) external payable returns (uint256 id);

    /// @notice Requests a position. `msg.value`, less the fee, is credited to the account's
    ///         HashPerp balance, and HashPerp then takes `margin` and the price of a request
    ///         from that balance. What is not used stays in the balance.
    /// @dev    The fee base is `size` at the index of the block that includes the call, so the fee
    ///         in wei moves with the index after the member signs. `maxFeeBps` cannot bound that;
    ///         `maxFee` does. Without it a larger fee would be made up, unseen, from the balance
    ///         the account already has on HashPerp. Neither is read when no fee applies.
    /// @param maxFeeBps The rate the member was shown. A higher live rate reverts.
    /// @param maxFee    The most the member agrees to pay, in wei. A larger fee reverts.
    function requestOpen(bool isLong, uint256 size, uint256 margin, uint16 maxFeeBps, uint256 maxFee)
        external
        payable
        returns (uint256 id);

    /// @notice Requests the close of a position. Never paused, never charged a platform fee.
    function requestClose(uint256 positionId) external payable;

    /// @notice Adds margin to a position. Never paused.
    function addMargin(uint256 positionId, uint256 amount) external payable;

    /// @notice Takes margin out of an active position, into the account's HashPerp balance.
    function removeMargin(uint256 positionId, uint256 amount) external;

    /// @notice Credits `msg.value` to the account's HashPerp balance.
    function deposit() external payable;

    /// @notice Withdraws `amount` of the account's HashPerp balance to the owner's wallet.
    function withdraw(uint256 amount) external;

    /// @notice Executes up to `maxRequests` due requests on HashPerp. The bounties are credited
    ///         to the account's HashPerp balance.
    function poke(uint256 maxRequests) external returns (uint256 index, uint256 executed);

    /// @notice Sends any native coin the account holds to the owner. The account holds none in
    ///         normal operation; this is for coin forced into it.
    function sweep() external;

    /// @notice The account's withdrawable balance on HashPerp, in wei.
    function balance() external view returns (uint256);
}
