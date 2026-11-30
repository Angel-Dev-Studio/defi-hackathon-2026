# contracts/

Put your Solidity project here (Foundry or Hardhat). A minimal Foundry setup:

```sh
forge init --no-git contracts && cd contracts
forge install OpenZeppelin/openzeppelin-contracts --no-git
forge test -vvv
```

Deploy to Fuji and verify (see HACKATHON.md, Procedure step 1), then add every contract to `hackathon.json` → `deployments` and to README section 3.
