// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHashPerp} from "../hashperp/IHashPerp.sol";

/// @title MockHashPerp
/// @notice TEST-ONLY model of HashPerp v0.4.0's external surface: balances and positions keyed to
///         `msg.sender`, `msg.value` credited before a call draws on the balance, the same custom
///         errors. It has no accrual, notice or margin rules; test/hashperp's integration suite
///         runs against the real contract for those.
contract MockHashPerp is IHashPerp {
    struct Position {
        address owner;
        bool isLong;
        bool closing;
        uint256 size;
        uint256 margin;
    }

    error ZeroAmount();
    error InsufficientBalance(uint256 available, uint256 required);
    error TransferFailed();
    error UnknownPosition(uint256 id);
    error NotPositionOwner();
    error CloseAlreadyRequested(uint256 id);

    mapping(address => uint256) public marginBalance;
    mapping(uint256 => Position) public positions;
    uint256 public nextPositionId = 1;
    uint256 public index;
    uint256 public requestPrice;
    /// @notice Credited to the caller of the next state-changing call, as a bounty would be.
    uint256 public pendingBounty;
    /// @notice Withdrawals pay this much less than they debit: a market that breaks its word.
    uint256 public underpayBy;

    constructor(uint256 index_, uint256 requestPrice_) {
        index = index_;
        requestPrice = requestPrice_;
    }

    receive() external payable {
        marginBalance[msg.sender] += msg.value;
    }

    // ------------------------------------------------------------- test controls

    function setIndex(uint256 index_) external {
        index = index_;
    }

    function setRequestPrice(uint256 price) external {
        requestPrice = price;
    }

    function setUnderpayBy(uint256 amount) external {
        underpayBy = amount;
    }

    /// @notice Funds a bounty for the next caller.
    function fundBounty() external payable {
        pendingBounty += msg.value;
    }

    /// @notice Executes a close: removes the position and credits its owner. `msg.value` is profit.
    function settleClose(uint256 positionId) external payable {
        Position memory p = positions[positionId];
        if (p.owner == address(0)) revert UnknownPosition(positionId);
        delete positions[positionId];
        marginBalance[p.owner] += p.margin + msg.value;
    }

    // ------------------------------------------------------------- IHashPerp

    function deposit() external payable {
        if (msg.value == 0) revert ZeroAmount();
        _touch();
    }

    function withdraw(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _payBounty();
        _debit(msg.sender, amount);
        (bool ok, ) = msg.sender.call{value: amount - underpayBy}("");
        if (!ok) revert TransferFailed();
    }

    function requestOpen(bool isLong, uint256 size, uint256 margin) external payable returns (uint256 id) {
        _touch();
        _debit(msg.sender, margin + requestPrice);
        id = nextPositionId++;
        positions[id] = Position({owner: msg.sender, isLong: isLong, closing: false, size: size, margin: margin});
    }

    function requestClose(uint256 positionId) external payable {
        _touch();
        Position storage p = _owned(positionId);
        if (p.closing) revert CloseAlreadyRequested(positionId);
        _debit(msg.sender, requestPrice);
        p.closing = true;
    }

    function addMargin(uint256 positionId, uint256 amount) external payable {
        if (amount == 0) revert ZeroAmount();
        _touch();
        Position storage p = _owned(positionId);
        _debit(msg.sender, amount);
        p.margin += amount;
    }

    function removeMargin(uint256 positionId, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _payBounty();
        Position storage p = _owned(positionId);
        if (amount > p.margin) revert InsufficientBalance(p.margin, amount);
        p.margin -= amount;
        marginBalance[msg.sender] += amount;
    }

    function poke(uint256 maxRequests) external returns (uint256, uint256) {
        _payBounty();
        return (index, maxRequests);
    }

    function getIndex() external view returns (uint256) {
        return index;
    }

    function getMarginBalance(address account) external view returns (uint256) {
        return marginBalance[account];
    }

    /// @notice HashPerp's own notional, for comparison with the account's fee base.
    function notionalOf(uint256 size) external view returns (uint256) {
        return Math.mulDiv(size, index, 1e18, Math.Rounding.Ceil);
    }

    // ------------------------------------------------------------- internals

    function _touch() private {
        marginBalance[msg.sender] += msg.value;
        _payBounty();
    }

    function _payBounty() private {
        uint256 bounty = pendingBounty;
        pendingBounty = 0;
        marginBalance[msg.sender] += bounty;
    }

    function _debit(address account, uint256 amount) private {
        uint256 available = marginBalance[account];
        if (amount > available) revert InsufficientBalance(available, amount);
        marginBalance[account] = available - amount;
    }

    function _owned(uint256 positionId) private view returns (Position storage p) {
        p = positions[positionId];
        if (p.owner == address(0)) revert UnknownPosition(positionId);
        if (p.owner != msg.sender) revert NotPositionOwner();
    }
}
