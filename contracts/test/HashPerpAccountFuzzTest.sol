// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {FeeRouter} from "../fees/FeeRouter.sol";
import {IFeeRouter} from "../fees/IFeeRouter.sol";
import {HashPerpAccount} from "../hashperp/HashPerpAccount.sol";
import {IHashPerpAccount} from "../hashperp/IHashPerpAccount.sol";
import {HashPerpAccountFactory} from "../hashperp/HashPerpAccountFactory.sol";
import {MockHashPerp} from "../mocks/MockHashPerp.sol";
import {MockLyingFeeRouter} from "../mocks/MockLyingFeeRouter.sol";
import {FuzzActor, FuzzCheats} from "./FuzzActor.sol";

/// @title HashPerpAccountFuzzTest
/// @notice Medusa property harness for the spec-124 HashPerp trading account.
/// @dev    The harness IS the member. It trades through a real account, created by the real factory
///         (UUPS proxy), on `MockHashPerp`: Medusa compiles with this repo's 0.8.24 toolchain and
///         cannot build the 0.8.28 original. The rate comes from the real `FeeRouter`, registered
///         with a cap ABOVE the account's 250 bps so the account's own ceiling is exercised, or
///         from a `MockLyingFeeRouter` reporting up to 100%.
contract HashPerpAccountFuzzTest {
    using FuzzCheats for uint256;

    address public constant TREASURY = address(0x40000);
    bytes32 internal constant SERVICE = keccak256("hashperp.open");
    uint256 internal constant MAX_BPS = 250;

    MockHashPerp public perp;
    FeeRouter public feeRouter;
    HashPerpAccountFactory public factory;
    HashPerpAccount public account;
    FuzzActor public stranger;

    bool public feeAboveCap;
    bool public feeAboveConsent;
    bool public feeAboveMaximum;
    bool public valueNotConserved;
    bool public strangerSucceeded;
    bool public strangerMovedBalance;
    bool public exitBlocked;
    uint256 public opensSucceeded;
    uint256 public feesCharged;
    uint256 public maximumRefusals;
    uint256 public withdrawalsSucceeded;

    constructor() payable {
        FuzzCheats.deal(address(this), 1e30);
        perp = new MockHashPerp(2e15, 1e15);

        feeRouter = FeeRouter(
            address(
                new ERC1967Proxy(
                    address(new FeeRouter()),
                    abi.encodeCall(FeeRouter.initialize, (address(this), TREASURY))
                )
            )
        );
        feeRouter.registerService(SERVICE, 500, IFeeRouter.ServiceKind.ConfigOnly);

        factory = HashPerpAccountFactory(
            address(
                new ERC1967Proxy(
                    address(new HashPerpAccountFactory()),
                    abi.encodeCall(
                        HashPerpAccountFactory.initialize,
                        (address(this), address(new HashPerpAccount(address(perp))), address(feeRouter), address(0))
                    )
                )
            )
        );
        account = HashPerpAccount(payable(factory.createAccount()));
        stranger = new FuzzActor();
    }

    receive() external payable {}

    // =====================================================================
    //  Handlers: configuration
    // =====================================================================

    function setFeeBps(uint16 bps) public {
        try feeRouter.setFeeBps(SERVICE, uint16(uint256(bps).bound(0, 500))) {} catch {}
    }

    function useLyingFeeRouter(uint16 reported) public {
        uint16 bps = uint16(uint256(reported).bound(0, 10_000));
        factory.setFeeRouter(address(new MockLyingFeeRouter(TREASURY, bps, bps)));
    }

    function useHonestFeeRouter() public {
        factory.setFeeRouter(address(feeRouter));
    }

    function togglePause(bool paused) public {
        if (paused && !factory.paused()) factory.pause();
        if (!paused && factory.paused()) factory.unpause();
    }

    function setMarket(uint96 index, uint96 requestPrice) public {
        perp.setIndex(uint256(index).bound(1, 1e18));
        perp.setRequestPrice(uint256(requestPrice).bound(0, 1e18));
    }

    // =====================================================================
    //  Handlers: the member
    // =====================================================================

    function open(
        bool isLong,
        uint96 sizeSeed,
        uint96 marginSeed,
        uint96 valueSeed,
        uint16 maxFeeBps,
        uint96 maxFee
    ) public {
        uint256 size = uint256(sizeSeed).bound(1, 1e24);
        uint256 margin = uint256(marginSeed).bound(0, 1e24);
        uint256 value = uint256(valueSeed).bound(0, 2e24);
        if (address(this).balance < value) return;

        uint256 treasuryBefore = TREASURY.balance;
        uint256 perpBefore = address(perp).balance;
        uint256 memberBefore = address(this).balance;
        try account.requestOpen{value: value}(isLong, size, margin, maxFeeBps, maxFee) {
            opensSucceeded++;
            uint256 fee = TREASURY.balance - treasuryBefore;
            uint256 notional = perp.notionalOf(size);
            if (fee != 0) feesCharged++;
            if (fee > (notional * MAX_BPS) / 10_000) feeAboveCap = true;
            if (fee > (notional * maxFeeBps) / 10_000) feeAboveConsent = true;
            if (fee > maxFee) feeAboveMaximum = true;
            if (memberBefore - address(this).balance != value) valueNotConserved = true;
            if (address(perp).balance - perpBefore + fee != value) valueNotConserved = true;
        } catch (bytes memory reason) {
            if (bytes4(reason) == IHashPerpAccount.FeeAboveMaximum.selector) maximumRefusals++;
        }
    }

    function deposit(uint96 valueSeed) public {
        uint256 value = uint256(valueSeed).bound(1, 1e24);
        if (address(this).balance < value) return;
        uint256 before = account.balance();
        try account.deposit{value: value}() {
            if (account.balance() != before + value) valueNotConserved = true;
        } catch {
            exitBlocked = true;
        }
    }

    function requestClose(uint8 id, uint96 valueSeed) public {
        uint256 value = uint256(valueSeed).bound(0, 1e18);
        if (address(this).balance < value) return;
        try account.requestClose{value: value}(id) {} catch {}
    }

    function settle(uint8 id) public {
        try perp.settleClose(id) {} catch {}
    }

    function addMargin(uint8 id, uint96 amount) public {
        try account.addMargin(id, amount) {} catch {}
    }

    function removeMargin(uint8 id, uint96 amount) public {
        try account.removeMargin(id, amount) {} catch {}
    }

    /// @notice Whatever the pause and the FeeRouter are doing, a covered withdrawal succeeds and
    ///         delivers exactly what was asked for.
    function withdraw(uint96 amountSeed) public {
        uint256 available = account.balance();
        if (available == 0) return;
        uint256 amount = uint256(amountSeed).bound(1, available);
        uint256 memberBefore = address(this).balance;
        try account.withdraw(amount) {
            withdrawalsSucceeded++;
            if (address(this).balance != memberBefore + amount) valueNotConserved = true;
        } catch {
            exitBlocked = true;
        }
    }

    // =====================================================================
    //  Handlers: somebody else
    // =====================================================================

    /// @notice A stranger tries every state-changing function, and re-initialisation.
    function strangerCalls(uint8 which, uint8 id, uint96 amount, uint16 bps) public {
        uint256 before = account.balance();
        bytes memory data;
        uint256 pick = uint256(which) % 9;
        if (pick == 0) data = abi.encodeCall(account.requestOpen, (true, 1e18, amount, bps, type(uint256).max));
        else if (pick == 1) data = abi.encodeCall(account.requestClose, (id));
        else if (pick == 2) data = abi.encodeCall(account.addMargin, (id, amount));
        else if (pick == 3) data = abi.encodeCall(account.removeMargin, (id, amount));
        else if (pick == 4) data = abi.encodeCall(account.withdraw, (amount));
        else if (pick == 5) data = abi.encodeCall(account.poke, (id));
        else if (pick == 6) data = abi.encodeCall(account.sweep, ());
        else if (pick == 7) data = abi.encodeCall(account.initialize, (address(stranger)));
        else data = abi.encodeCall(account.initializeAndOpen, (address(stranger), true, 1e18, amount, bps, type(uint256).max));
        (bool ok, ) = stranger.exec(address(account), data);
        if (ok) strangerSucceeded = true;
        if (account.balance() < before) strangerMovedBalance = true;
    }

    // =====================================================================
    //  Properties
    // =====================================================================

    /// @notice Neither the account nor the factory keeps coin between transactions.
    function property_no_native_coin_is_retained() public view returns (bool) {
        return address(account).balance == 0 && address(factory).balance == 0;
    }

    function property_fee_never_exceeds_cap() public view returns (bool) {
        return !feeAboveCap;
    }

    function property_fee_never_exceeds_member_consent() public view returns (bool) {
        return !feeAboveConsent && !feeAboveMaximum;
    }

    /// @notice Member value in = HashPerp credit + fee, and a withdrawal delivers what it debits.
    function property_value_is_conserved() public view returns (bool) {
        return !valueNotConserved;
    }

    function property_only_the_member_moves_the_account() public view returns (bool) {
        return !strangerSucceeded && !strangerMovedBalance && account.owner() == address(this);
    }

    /// @notice No pause and no fee router can stop a deposit or a covered withdrawal.
    function property_exit_is_never_blocked() public view returns (bool) {
        return !exitBlocked;
    }
}
