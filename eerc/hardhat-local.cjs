const path = require("node:path");
const vendor = path.join(__dirname, "vendor", "EncryptedERC");
const upstream = require("node:module").createRequire(path.join(vendor, "package.json"));
upstream("@nomicfoundation/hardhat-ethers");

module.exports = {
  defaultNetwork: "hardhat",
  networks: { hardhat: { chainId: 31337 } },
  solidity: { version: "0.8.27", settings: { optimizer: { enabled: true, runs: 200 } } },
  paths: {
    root: vendor,
    cache: path.join(__dirname, ".cache", "compile"),
    artifacts: path.join(__dirname, ".cache", "artifacts"),
  },
};
