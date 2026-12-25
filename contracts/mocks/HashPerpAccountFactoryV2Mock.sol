// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {HashPerpAccountFactory} from "../hashperp/HashPerpAccountFactory.sol";

/// @title HashPerpAccountFactoryV2Mock
/// @notice TEST-ONLY upgrade target proving the factory proxy upgrades in place and keeps its state.
contract HashPerpAccountFactoryV2Mock is HashPerpAccountFactory {
    function version() external pure returns (uint256) {
        return 2;
    }
}
