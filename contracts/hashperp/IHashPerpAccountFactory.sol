// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IHashPerpAccountFactory
/// @notice Creates each member's HashPerp trading account (spec 124) and is the one place the
///         terms for a NEW position are read from: the fee rate and treasury (from the spec-060
///         FeeRouter), the pause, and sanctions screening.
/// @dev    The factory has no power over an account once it is initialised; accounts consult it on
///         `requestOpen` only. It does choose the code of accounts not yet created, and the coin of
///         `createAccountAndOpen` passes through it.
interface IHashPerpAccountFactory {
    event AccountCreated(address indexed owner, address indexed account);
    event TemplateUpdated(address indexed oldTemplate, address indexed newTemplate, address indexed actor);
    event FeeRouterUpdated(address indexed oldRouter, address indexed newRouter, address indexed actor);
    event SanctionsGuardUpdated(address indexed oldGuard, address indexed newGuard, address indexed actor);

    error ZeroAddress();
    error AccountExists(address account);
    /// @dev The template trades a different HashPerp market than the factory's.
    error TemplateMarketMismatch();

    /// @notice The FeeRouter service id for the fee on a request to open: keccak256("hashperp.open").
    function hashPerpOpenServiceId() external view returns (bytes32);

    /// @notice The HashPerp market every account of this factory trades on.
    function hashPerp() external view returns (address);

    /// @notice The account template new accounts are cloned from.
    function accountTemplate() external view returns (address);

    function feeRouter() external view returns (address);

    function sanctionsGuard() external view returns (address);

    /// @notice The account of `owner`, or the zero address if it has none.
    function accountOf(address owner) external view returns (address);

    /// @notice The member an account was created for, or the zero address if this factory did
    ///         not create it.
    function ownerOfAccount(address account) external view returns (address);

    /// @notice Creates the caller's account.
    function createAccount() external returns (address account);

    /// @notice Creates the caller's account and requests its first position, in one transaction.
    ///         `msg.value` is forwarded whole to the account.
    /// @dev    `maxFeeBps` and `maxFee` are the member's ceilings on the fee's rate and its amount in
    ///         wei, as in `IHashPerpAccount.requestOpen`.
    function createAccountAndOpen(bool isLong, uint256 size, uint256 margin, uint16 maxFeeBps, uint256 maxFee)
        external
        payable
        returns (address account, uint256 id);

    /// @notice The terms for a new position of `owner`, as of this block. Reverts while new
    ///         positions are paused and when `owner` is sanctioned.
    /// @return feeBps   The live rate for `hashperp.open`. Zero when the service is not registered.
    /// @return treasury Where the fee goes. The zero address means no fee is taken.
    function openTerms(address owner) external view returns (uint16 feeBps, address treasury);

    function setAccountTemplate(address newTemplate) external;

    function setFeeRouter(address newRouter) external;

    function setSanctionsGuard(address newGuard) external;

    function pause() external;

    function unpause() external;
}
