// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuardUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

import {UUPSManaged} from "../upgradeable/UUPSManaged.sol";
import {IFeeRouter} from "../fees/IFeeRouter.sol";
import {ISanctionsGuard} from "../interfaces/ISanctionsGuard.sol";
import {IHashPerpAccount} from "./IHashPerpAccount.sol";
import {IHashPerpAccountFactory} from "./IHashPerpAccountFactory.sol";

/// @title HashPerpAccountFactory
/// @notice Creates each member's HashPerp trading account (spec 124) and answers, for a NEW
///         position, whether it is allowed and what it costs: the pause, sanctions screening, and
///         the `hashperp.open` rate and treasury from the spec-060 FeeRouter.
/// @dev    WHAT ITS ADMIN AND UPGRADER ARE TRUSTED WITH.
///
///         An account that ALREADY EXISTS: nothing it holds. No upgrade or setting here can move
///         its coin, change its owner, code or market, or stop it closing or withdrawing. For a new
///         position they can refuse it, name the treasury, and set the rate, and the account itself
///         bounds the fee by its 250 bps cap and the member's `maxFeeBps` and `maxFee`.
///
///         An account created AFTER a change: everything. DEFAULT_ADMIN_ROLE chooses the template
///         (`setAccountTemplate`) and UPGRADER_ROLE can replace this contract, so between them they
///         decide the code a new account runs. `setAccountTemplate` checks that the template names
///         the same market and nothing else about it.
///
///         Coin sent THROUGH this contract: the `msg.value` of `createAccountAndOpen`. This code
///         passes it on whole in the same call and keeps nothing; upgraded code could keep it. A
///         member who calls `createAccount` and then the account sends no coin through here.
///
///         `accountOf` and `ownerOfAccount` are this contract's word. A caller that needs to be sure
///         of an address can read `owner()` and `hashPerp()` on it and compare its code.
///
///         Storage is append-only with a trailing `__gap`. The accounts are immutable clones; only
///         this factory is upgradeable.
contract HashPerpAccountFactory is
    IHashPerpAccountFactory,
    UUPSManaged,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable
{
    /// @notice Holders may pause and unpause NEW positions.
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");

    /// @inheritdoc IHashPerpAccountFactory
    bytes32 public constant hashPerpOpenServiceId = keccak256("hashperp.open");

    // ---------------------------------------------------------------- storage (append-only)

    /// @inheritdoc IHashPerpAccountFactory
    address public accountTemplate;
    /// @inheritdoc IHashPerpAccountFactory
    address public hashPerp;
    /// @inheritdoc IHashPerpAccountFactory
    address public feeRouter;
    /// @notice Sanctions guard. Zero ⇒ screening is off.
    address public sanctionsGuard;
    /// @inheritdoc IHashPerpAccountFactory
    mapping(address owner => address account) public accountOf;
    /// @inheritdoc IHashPerpAccountFactory
    mapping(address account => address owner) public ownerOfAccount;

    uint256[44] private __gap;

    // ---------------------------------------------------------------- init

    /// @param admin Granted DEFAULT_ADMIN_ROLE + UPGRADER_ROLE (UUPSManaged) and GUARDIAN_ROLE.
    ///        A multisig in production.
    /// @param template The account template. Its market becomes this factory's market for good.
    /// @param feeRouter_ The spec-060 FeeRouter.
    /// @param sanctionsGuard_ Optional; zero turns screening off.
    function initialize(address admin, address template, address feeRouter_, address sanctionsGuard_)
        external
        initializer
    {
        if (admin == address(0) || template == address(0) || feeRouter_ == address(0)) revert ZeroAddress();
        __UUPSManaged_init(admin);
        __ReentrancyGuard_init();
        __Pausable_init();
        _grantRole(GUARDIAN_ROLE, admin);

        accountTemplate = template;
        hashPerp = IHashPerpAccount(template).hashPerp();
        feeRouter = feeRouter_;
        sanctionsGuard = sanctionsGuard_;
    }

    // ---------------------------------------------------------------- member actions

    /// @inheritdoc IHashPerpAccountFactory
    /// @dev Neither paused nor screened: an empty account can do nothing until `openTerms` allows
    ///      a position.
    function createAccount() external nonReentrant returns (address account) {
        account = _create();
        IHashPerpAccount(account).initialize(msg.sender);
    }

    /// @inheritdoc IHashPerpAccountFactory
    /// @dev The pause and the screening apply here too: the account reads `openTerms`.
    function createAccountAndOpen(bool isLong, uint256 size, uint256 margin, uint16 maxFeeBps, uint256 maxFee)
        external
        payable
        nonReentrant
        returns (address account, uint256 id)
    {
        account = _create();
        id = IHashPerpAccount(account).initializeAndOpen{value: msg.value}(
            msg.sender,
            isLong,
            size,
            margin,
            maxFeeBps,
            maxFee
        );
    }

    /// @dev Clones and records. The caller initialises the clone next, in the same transaction.
    function _create() private returns (address account) {
        address existing = accountOf[msg.sender];
        if (existing != address(0)) revert AccountExists(existing);
        account = Clones.clone(accountTemplate);
        accountOf[msg.sender] = account;
        ownerOfAccount[account] = msg.sender;
        emit AccountCreated(msg.sender, account);
    }

    // ---------------------------------------------------------------- terms of a new position

    /// @inheritdoc IHashPerpAccountFactory
    function openTerms(address owner) external view returns (uint16 feeBps, address treasury) {
        _requireNotPaused();
        address guard = sanctionsGuard;
        if (guard != address(0)) ISanctionsGuard(guard).checkBlocked(owner);

        IFeeRouter router = IFeeRouter(feeRouter);
        feeBps = router.feeBps(hashPerpOpenServiceId);
        treasury = router.treasury();
    }

    // ---------------------------------------------------------------- wiring (DEFAULT_ADMIN_ROLE)
    //
    // These name the code new accounts run and where a fee goes, so they sit above GUARDIAN_ROLE.

    /// @inheritdoc IHashPerpAccountFactory
    /// @dev Future accounts only. An account already created keeps the code it was created with.
    function setAccountTemplate(address newTemplate) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newTemplate == address(0)) revert ZeroAddress();
        if (IHashPerpAccount(newTemplate).hashPerp() != hashPerp) revert TemplateMarketMismatch();
        emit TemplateUpdated(accountTemplate, newTemplate, msg.sender);
        accountTemplate = newTemplate;
    }

    /// @inheritdoc IHashPerpAccountFactory
    function setFeeRouter(address newRouter) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newRouter == address(0)) revert ZeroAddress();
        emit FeeRouterUpdated(feeRouter, newRouter, msg.sender);
        feeRouter = newRouter;
    }

    /// @inheritdoc IHashPerpAccountFactory
    /// @dev Zero turns screening off.
    function setSanctionsGuard(address newGuard) external onlyRole(DEFAULT_ADMIN_ROLE) {
        emit SanctionsGuardUpdated(sanctionsGuard, newGuard, msg.sender);
        sanctionsGuard = newGuard;
    }

    // ---------------------------------------------------------------- pause (GUARDIAN_ROLE)

    /// @inheritdoc IHashPerpAccountFactory
    /// @dev Stops NEW positions only. Accounts do not read the pause for anything else.
    function pause() external onlyRole(GUARDIAN_ROLE) {
        _pause();
    }

    /// @inheritdoc IHashPerpAccountFactory
    function unpause() external onlyRole(GUARDIAN_ROLE) {
        _unpause();
    }
}
