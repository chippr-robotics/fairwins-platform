// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IHashPerp
/// @notice The part of HashPerp v0.4.0 (chippr-robotics/hash_perp) that a member's trading account
///         calls. HashPerp is one immutable contract with no owner: a cash-settled, non-expiring
///         swap on the Ethereum Classic hashprice, collateralised and settled in the native coin.
/// @dev    Three properties of HashPerp shape everything built on it (spec 124):
///         1. Every balance and every position is keyed to `msg.sender`. Nothing acts for another
///            account, so whatever calls HashPerp owns what it opens.
///         2. Any `msg.value` sent with a payable call is credited to the caller's margin balance
///            first, and the call then draws on that balance. What is not used stays there.
///         3. Opening and closing are REQUESTS. They are binding, cannot be withdrawn, and are
///            executed a notice later by whoever next touches the contract, at the index of that
///            block. Every state-changing call also executes up to two due requests and may take
///            a reading of difficulty, and the caller is credited those bounties.
///         Only the functions the account uses are declared; the ABI of the views the app reads is
///         in `frontend/src/abis/HashPerp.js`.
interface IHashPerp {
    /// @notice Adds `msg.value` to the caller's withdrawable balance.
    function deposit() external payable;

    /// @notice Sends `amount` of the caller's withdrawable balance to the caller.
    function withdraw(uint256 amount) external;

    /// @notice Requests a position for the caller. `margin` and the price of a request are taken
    ///         from the caller's balance, after `msg.value` has been credited to it.
    function requestOpen(bool isLong, uint256 size, uint256 margin) external payable returns (uint256 id);

    /// @notice Requests the close of the caller's active position, for the price of a request.
    function requestClose(uint256 positionId) external payable;

    /// @notice Moves `amount` from the caller's balance into its position's margin.
    function addMargin(uint256 positionId, uint256 amount) external payable;

    /// @notice Moves `amount` of an active position's margin back to the caller's balance.
    function removeMargin(uint256 positionId, uint256 amount) external;

    /// @notice Takes a reading if one is due, accrues, and executes up to `maxRequests` due
    ///         requests. The caller is credited the bounty of each.
    function poke(uint256 maxRequests) external returns (uint256 index, uint256 executed);

    /// @notice The hashprice index as of this block, in wei per unit of hashrate per day.
    function getIndex() external view returns (uint256);

    /// @notice Withdrawable balance of `account`, in wei.
    function getMarginBalance(address account) external view returns (uint256);
}
