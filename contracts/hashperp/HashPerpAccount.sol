// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IHashPerp} from "./IHashPerp.sol";
import {IHashPerpAccount} from "./IHashPerpAccount.sol";
import {IHashPerpAccountFactory} from "./IHashPerpAccountFactory.sol";

/// @title HashPerpAccount
/// @notice One member's trading account on HashPerp (spec 124). HashPerp keys every balance and
///         position to its caller, so a router shared by members would be a custody ledger. Each
///         member gets an immutable ERC-1167 clone of this contract instead. The clone is the
///         account of record on HashPerp, and only its member can call it.
/// @dev    There is no operator, no rescue function and no upgrade path, and the factory has no
///         privilege once `initialize` has run. The absence is the design: any of them would be a
///         way for somebody other than the member to move the member's margin.
///
///         The factory is read in ONE place, `_open`. Closing, margin changes, deposits and
///         withdrawals never read it, so a pause, a screening change, a broken FeeRouter or a
///         hostile factory upgrade can stop a new position and nothing else.
///
///         The market address is an immutable in the template's code. A clone delegates to that
///         code, so an account can never be pointed at another market.
contract HashPerpAccount is IHashPerpAccount, Initializable, ReentrancyGuardUpgradeable {
    /// @inheritdoc IHashPerpAccount
    uint16 public constant MAX_FEE_BPS = 250;

    uint256 private constant BPS = 10_000;
    /// @dev HashPerp sizes have 18 decimals.
    uint256 private constant SIZE_UNIT = 1e18;

    IHashPerp private immutable HASH_PERP;

    /// @inheritdoc IHashPerpAccount
    address public owner;
    /// @inheritdoc IHashPerpAccount
    address public factory;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param hashPerp_ The market every clone of this template trades on.
    constructor(address hashPerp_) {
        if (hashPerp_ == address(0)) revert ZeroAddress();
        HASH_PERP = IHashPerp(hashPerp_);
        _disableInitializers();
    }

    /// @notice Accepts coin from HashPerp, which pays it out during `withdraw`. Coin from anywhere
    ///         else is refused, because this contract does not account for it.
    receive() external payable {
        if (msg.sender != address(HASH_PERP)) revert UnexpectedNativeValue();
    }

    // ---------------------------------------------------------------- initialisation

    /// @inheritdoc IHashPerpAccount
    function initialize(address owner_) external initializer {
        _initialize(owner_);
    }

    /// @inheritdoc IHashPerpAccount
    function initializeAndOpen(
        address owner_,
        bool isLong,
        uint256 size,
        uint256 margin,
        uint16 maxFeeBps,
        uint256 maxFee
    )
        external
        payable
        initializer
        returns (uint256 id)
    {
        _initialize(owner_);
        return _open(isLong, size, margin, maxFeeBps, maxFee);
    }

    function _initialize(address owner_) private onlyInitializing {
        if (owner_ == address(0)) revert ZeroAddress();
        __ReentrancyGuard_init();
        owner = owner_;
        factory = msg.sender;
    }

    // ---------------------------------------------------------------- opening (the only fee path)

    /// @inheritdoc IHashPerpAccount
    function requestOpen(bool isLong, uint256 size, uint256 margin, uint16 maxFeeBps, uint256 maxFee)
        external
        payable
        onlyOwner
        returns (uint256 id)
    {
        return _open(isLong, size, margin, maxFeeBps, maxFee);
    }

    /// @dev `nonReentrant` sits here and not on the entrypoints because `initializeAndOpen` sets
    ///      the guard up in its own body, which would clear a guard already entered.
    ///
    ///      The account computes the fee itself. The factory supplies a rate and an address, never
    ///      an amount, so the cap binds what is taken whatever the factory reports.
    function _open(bool isLong, uint256 size, uint256 margin, uint16 maxFeeBps, uint256 maxFee)
        private
        nonReentrant
        returns (uint256 id)
    {
        // Robust against coin forced in earlier: only this call's value is accounted for.
        uint256 startBalance = address(this).balance - msg.value;

        // ---------------- checks ----------------
        // Reverts while new positions are paused and when the owner is sanctioned.
        (uint16 feeBps, address treasury) = IHashPerpAccountFactory(factory).openTerms(owner);
        if (feeBps > MAX_FEE_BPS) revert FeeAboveCap();
        // HashPerp's own notional: the same index, in the same block, rounded the same way.
        uint256 notional = Math.mulDiv(size, HASH_PERP.getIndex(), SIZE_UNIT, Math.Rounding.Ceil);

        uint256 fee;
        if (feeBps != 0 && treasury != address(0)) {
            // The member's ceilings only bite when there is a fee to consent to.
            if (feeBps > maxFeeBps) revert FeeAboveQuoted();
            fee = (notional * feeBps) / BPS;
            // The index can have moved since the member signed, and the amount with it.
            if (fee > maxFee) revert FeeAboveMaximum(fee, maxFee);
            if (msg.value < fee) revert InsufficientValue(msg.value, fee);
        } else {
            // No fee: report no rate and no payee.
            feeBps = 0;
            treasury = address(0);
        }

        // ---------------- interactions ----------------
        id = HASH_PERP.requestOpen{value: msg.value - fee}(isLong, size, margin);
        emit OpenRequested(id, isLong, size, margin, notional, feeBps, fee, treasury);

        if (fee != 0) {
            (bool ok, ) = treasury.call{value: fee}("");
            if (!ok) revert TreasuryTransferFailed();
        }
        if (address(this).balance != startBalance) revert ResidualFunds();
    }

    // ---------------------------------------------------------------- positions and balance
    //
    // Nothing below reads the factory.

    /// @inheritdoc IHashPerpAccount
    function requestClose(uint256 positionId) external payable onlyOwner nonReentrant {
        HASH_PERP.requestClose{value: msg.value}(positionId);
    }

    /// @inheritdoc IHashPerpAccount
    function addMargin(uint256 positionId, uint256 amount) external payable onlyOwner nonReentrant {
        HASH_PERP.addMargin{value: msg.value}(positionId, amount);
    }

    /// @inheritdoc IHashPerpAccount
    function removeMargin(uint256 positionId, uint256 amount) external onlyOwner nonReentrant {
        HASH_PERP.removeMargin(positionId, amount);
    }

    /// @inheritdoc IHashPerpAccount
    function deposit() external payable onlyOwner nonReentrant {
        if (msg.value == 0) revert ZeroAmount();
        HASH_PERP.deposit{value: msg.value}();
    }

    /// @inheritdoc IHashPerpAccount
    function poke(uint256 maxRequests)
        external
        onlyOwner
        nonReentrant
        returns (uint256 index, uint256 executed)
    {
        return HASH_PERP.poke(maxRequests);
    }

    // ---------------------------------------------------------------- coin out, to the owner only
    //
    // `onlyOwner` makes `msg.sender` the owner in both.

    /// @inheritdoc IHashPerpAccount
    function withdraw(uint256 amount) external onlyOwner nonReentrant {
        uint256 startBalance = address(this).balance;
        HASH_PERP.withdraw(amount);
        emit Withdrawn(msg.sender, amount);
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert OwnerTransferFailed();
        if (address(this).balance != startBalance) revert ResidualFunds();
    }

    /// @inheritdoc IHashPerpAccount
    function sweep() external onlyOwner nonReentrant {
        uint256 amount = address(this).balance;
        if (amount == 0) revert ZeroAmount();
        emit Swept(msg.sender, amount);
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert OwnerTransferFailed();
    }

    // ---------------------------------------------------------------- reads

    /// @inheritdoc IHashPerpAccount
    function hashPerp() external view returns (address) {
        return address(HASH_PERP);
    }

    /// @inheritdoc IHashPerpAccount
    function balance() external view returns (uint256) {
        return HASH_PERP.getMarginBalance(address(this));
    }
}
