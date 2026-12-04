// SPDX-License-Identifier: MIT
pragma solidity 0.8.19;

// Pulls the unmodified Morpho Blue core and AdaptiveCurveIrm into the build so scripts and tests can deploy them
// with `deployCode("Morpho.sol:Morpho")`. Morpho Blue is BUSL-1.1 (non-production use is permitted; we only deploy
// to Fuji testnet). AdaptiveCurveIrm is MIT.
import {Morpho} from "morpho-blue/Morpho.sol";
import {AdaptiveCurveIrm} from "morpho-blue-irm/adaptive-curve-irm/AdaptiveCurveIrm.sol";
