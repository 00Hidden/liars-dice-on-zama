// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IStakeToken} from "../interfaces/IStakeToken.sol";

/// @title Spike S2: can a contract that is an operator pull a stake from a confidential token?
/// @author Liar's Dice on Zama contributors
/// @notice Test-only. Pulls `amount` from the caller and publishes one flag: did all of it arrive.
contract StakeSpike is ZamaEthereumConfig {
    /// @notice Amount that arrived in the last pull.
    euint64 public lastTransferred;
    /// @notice Whether the last pull arrived in full (publicly decryptable).
    ebool public lastOk;

    /// @notice A pull was made.
    /// @param from the payer
    /// @param amount the amount asked for
    event Pulled(address indexed from, uint64 amount);

    /// @notice Pulls `amount` from the caller, who must have made this contract an operator.
    /// @param token the confidential token
    /// @param amount base units
    function pull(address token, uint64 amount) external {
        euint64 wanted = FHE.asEuint64(amount);
        FHE.allowTransient(wanted, token);
        euint64 transferred = IStakeToken(token).confidentialTransferFrom(msg.sender, address(this), wanted);
        ebool ok = FHE.eq(transferred, wanted);
        FHE.allowThis(transferred);
        FHE.allowThis(ok);
        FHE.makePubliclyDecryptable(ok);
        lastTransferred = transferred;
        lastOk = ok;
        emit Pulled(msg.sender, amount);
    }
}
