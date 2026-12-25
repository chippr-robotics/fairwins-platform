// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IHashPerpAccount} from "../hashperp/IHashPerpAccount.sol";

/// @notice TEST-ONLY. Pushes its whole value into `target` past any `receive` check.
contract MockForceSend {
    constructor(address payable target) payable {
        selfdestruct(target);
    }
}

/// @title MockHashPerpActor
/// @notice TEST-ONLY contract wallet that can be a member, a treasury, or both at once, and can
///         misbehave when it is paid.
contract MockHashPerpActor {
    enum OnReceive {
        Accept,
        Reject,
        Reenter,
        ForceBack
    }

    error Rejected();

    OnReceive public mode;
    address public reenterTarget;
    bytes public reenterData;
    /// @notice What the re-entrant call did. Recorded, not bubbled, so a test sees which guard held.
    uint256 public reentries;
    bool public reenterOk;
    bytes public reenterResult;

    function setMode(OnReceive mode_) external {
        mode = mode_;
    }

    function setReenter(address target, bytes calldata data) external {
        mode = OnReceive.Reenter;
        reenterTarget = target;
        reenterData = data;
    }

    /// @notice Calls `target` as this contract, bubbling a revert.
    function exec(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call{value: msg.value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return ret;
    }

    receive() external payable {
        if (mode == OnReceive.Reject) revert Rejected();
        if (mode == OnReceive.ForceBack) {
            new MockForceSend{value: msg.value}(payable(msg.sender));
        } else if (mode == OnReceive.Reenter) {
            reentries++;
            address target = reenterTarget == address(0) ? msg.sender : reenterTarget;
            (reenterOk, reenterResult) = target.call(reenterData);
        }
    }
}

/// @title MockHashPerpAccountFactory
/// @notice TEST-ONLY factory that reports any terms it likes, standing in for a hostile upgrade.
contract MockHashPerpAccountFactory {
    error FactoryBroken();

    uint16 public feeBps;
    address public treasury;
    bool public broken;
    address public lastAccount;

    function setTerms(uint16 feeBps_, address treasury_) external {
        feeBps = feeBps_;
        treasury = treasury_;
    }

    function setBroken(bool broken_) external {
        broken = broken_;
    }

    function openTerms(address) external view returns (uint16, address) {
        if (broken) revert FactoryBroken();
        return (feeBps, treasury);
    }

    function create(address template, address owner) external returns (address account) {
        account = Clones.clone(template);
        lastAccount = account;
        IHashPerpAccount(account).initialize(owner);
    }

    function createAndOpen(
        address template,
        address owner,
        bool isLong,
        uint256 size,
        uint256 margin,
        uint16 maxFeeBps,
        uint256 maxFee
    )
        external
        payable
        returns (address account)
    {
        account = Clones.clone(template);
        lastAccount = account;
        IHashPerpAccount(account).initializeAndOpen{value: msg.value}(
            owner, isLong, size, margin, maxFeeBps, maxFee
        );
    }

    /// @notice Tries to initialise an existing account again.
    function reinitialize(address account, address owner) external {
        IHashPerpAccount(account).initialize(owner);
    }
}

/// @notice TEST-ONLY FeeRouter whose reads all fail.
contract MockBrokenFeeRouter {
    error RouterBroken();

    function feeBps(bytes32) external pure returns (uint16) {
        revert RouterBroken();
    }

    function treasury() external pure returns (address) {
        revert RouterBroken();
    }
}
