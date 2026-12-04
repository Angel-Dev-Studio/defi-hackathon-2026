const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");

module.exports = async function run({ hre, upstream, build, cache, revision }) {
  const { ethers } = hre;
  const { chainId } = await ethers.provider.getNetwork();
  assert.equal(hre.network.name, "hardhat");
  assert.equal(hre.network.config.forking?.enabled ?? false, false);
  assert.equal(chainId, 31337n);
  const [owner, signerA, signerB, signerAudit] = await ethers.getSigners();
  const { User } = upstream("./test/user.ts");
  const { encryptMessage, decryptPoint, processPoseidonEncryption, processPoseidonDecryption } = upstream("./src");
  const { Base8, mulPointEscalar } = upstream("@zk-kit/baby-jubjub");
  const { groth16 } = upstream("snarkjs");
  const rows = [];
  const evidence = {};
  const localStart = performance.now();
  let proofMs = null;

  async function transact(step, send) {
    proofMs = null;
    const start = performance.now();
    const tx = await send();
    const receipt = await tx.wait();
    assert.equal(receipt.status, 1);
    rows.push({ step, ms: performance.now() - start, proofMs, gas: Number(receipt.gasUsed), tx: tx.hash });
    console.log(step, `${(rows.at(-1).ms / 1000).toFixed(3)} s`, receipt.gasUsed.toString(), "gas");
    return receipt;
  }

  async function deploy(name, args = [], libraries = {}) {
    const factory = await ethers.getContractFactory(name, { signer: owner, libraries });
    let contract;
    await transact(name, async () => {
      contract = await factory.deploy(...args);
      return contract.deploymentTransaction();
    });
    return contract;
  }

  async function prove(circuit, input) {
    const zkey = circuit === "transfer" ? "transfer.zkey" : "circuit_final.zkey";
    const start = performance.now();
    const { proof, publicSignals } = await groth16.fullProve(
      input, path.join(build, circuit, circuit + ".wasm"), path.join(build, circuit, zkey),
    );
    proofMs = performance.now() - start;
    // snarkjs produces the Solidity G2 coordinate order via its standard ABI encoder.
    const encoded = await groth16.exportSolidityCallData(proof, publicSignals);
    const [a, b, c, signals] = JSON.parse("[" + encoded + "]");
    return { proofPoints: { a, b, c }, publicSignals: signals };
  }

  const registration = await deploy("RegistrationVerifier");
  const mint = await deploy("MintVerifier");
  const withdraw = await deploy("WithdrawVerifier");
  const transfer = await deploy("TransferVerifier");
  const burn = await deploy("BurnVerifier");
  const library = await deploy("BabyJubJub");
  const registrar = await deploy("Registrar", [registration.target]);
  const converter = await deploy("EncryptedERC", [{
    registrar: registrar.target, isConverter: true, name: "", symbol: "", decimals: 6,
    mintVerifier: mint.target, withdrawVerifier: withdraw.target,
    transferVerifier: transfer.target, burnVerifier: burn.target,
  }], { BabyJubJub: library.target });
  const token = await deploy("SimpleERC20", ["Test Vault Share", "tpvUSDC", 6]);
  assert.equal(await converter.isConverter(), true);
  assert.equal(await converter.decimals(), 6n);
  assert.equal(await token.decimals(), 6n);
  const depositAmount = ethers.parseUnits("1000", 6);
  const transferAmount = ethers.parseUnits("250", 6);
  const withdrawAmount = ethers.parseUnits("100", 6);
  const alice = new User(signerA);
  const bob = new User(signerB);
  const auditor = new User(signerAudit);
  async function register(user, name) {
    await transact(name, async () => {
      const proof = await prove("registration", {
        SenderPrivateKey: user.formattedPrivateKey, SenderPublicKey: user.publicKey,
        SenderAddress: BigInt(user.signer.address), ChainID: chainId,
        RegistrationHash: user.genRegistrationHash(chainId),
      });
      return registrar.connect(user.signer).register(proof);
    });
    assert.deepEqual(Array.from(await registrar.getUserPublicKey(user.signer.address)), user.publicKey);
  }
  await register(auditor, "register auditor");
  await transact("set auditor", () => converter.setAuditorPublicKey(signerAudit.address));
  const auditKey = Array.from(await converter.auditorPublicKey());
  assert.deepEqual(auditKey, auditor.publicKey);
  await transact("mint to A", () => token.mint(signerA.address, depositAmount));
  await register(alice, "register A");
  await register(bob, "register B");
  await transact("approve", () => token.connect(signerA).approve(converter.target, depositAmount));

  const encrypt = (value, key) => processPoseidonEncryption([value], key);
  const pack = ({ ciphertext, authKey, nonce }) => [...ciphertext, ...authKey, nonce];
  function decrypt(user, pct) {
    return processPoseidonDecryption(pct.slice(0, 4), pct.slice(4, 6), pct[6], user.privateKey, 1)[0];
  }
  function pctInputs(role, key, encrypted) {
    return {
      [role + "PublicKey"]: key, [role + "PCT"]: encrypted.ciphertext,
      [role + "PCTAuthKey"]: encrypted.authKey, [role + "PCTNonce"]: encrypted.nonce,
      [role + "PCTRandom"]: encrypted.encRandom,
    };
  }
  const deposit = await transact("deposit A", () => converter.connect(signerA)["deposit(uint256,address,uint256[7])"](
    depositAmount, token.target, pack(encrypt(depositAmount, alice.publicKey)),
  ));
  const tokenId = await converter.tokenIds(token.target);
  assert.ok(tokenId > 0n);
  async function balance(user) {
    const state = await converter.balanceOf(user.signer.address, tokenId);
    let amount = state.balancePCT.some(x => x !== 0n) ? decrypt(user, state.balancePCT) : 0n;
    for (const { pct } of state.amountPCTs) amount += decrypt(user, pct);
    const [c1, c2] = state.eGCT;
    assert.deepEqual(decryptPoint(user.privateKey, c1, c2), mulPointEscalar(Base8, amount));
    return { amount, c1: Array.from(c1), c2: Array.from(c2) };
  }
  function senderInputs(user, state) {
    return {
      SenderPrivateKey: user.formattedPrivateKey, SenderPublicKey: user.publicKey,
      SenderBalance: state.amount, SenderBalanceC1: state.c1, SenderBalanceC2: state.c2,
    };
  }
  const privateTransfer = await transact("transfer A to B", async () => {
    const state = await balance(alice);
    assert.equal(state.amount, depositAmount);
    const senderVtt = encryptMessage(alice.publicKey, transferAmount);
    const receiverVtt = encryptMessage(bob.publicKey, transferAmount);
    const proof = await prove("transfer", {
      ...senderInputs(alice, state), ValueToTransfer: transferAmount,
      SenderVTTC1: senderVtt.cipher[0], SenderVTTC2: senderVtt.cipher[1],
      ReceiverVTTC1: receiverVtt.cipher[0], ReceiverVTTC2: receiverVtt.cipher[1],
      ReceiverVTTRandom: receiverVtt.random,
      ...pctInputs("Receiver", bob.publicKey, encrypt(transferAmount, bob.publicKey)),
      ...pctInputs("Auditor", auditKey, encrypt(transferAmount, auditKey)),
    });
    assert.ok(!proof.publicSignals.some(value => BigInt(value) === transferAmount));
    return converter.connect(signerA).transfer(signerB.address, tokenId, proof,
      pack(encrypt(state.amount - transferAmount, alice.publicKey)));
  });
  const withdrawal = await transact("withdraw B", async () => {
    const state = await balance(bob);
    assert.equal(state.amount, transferAmount);
    const proof = await prove("withdraw", {
      ...senderInputs(bob, state), ValueToWithdraw: withdrawAmount,
      ...pctInputs("Auditor", auditKey, encrypt(withdrawAmount, auditKey)),
    });
    return converter.connect(signerB).withdraw(tokenId, proof, pack(encrypt(state.amount - withdrawAmount, bob.publicKey)));
  });

  // Re-read mined logs, selecting the ABI by emitting contract, including the underlying ERC-20.
  async function readEvents(receipt) {
    const mined = await ethers.provider.getTransactionReceipt(receipt.hash);
    return mined.logs.map(log => {
      const contract = [token, converter].find(item => item.target === log.address);
      assert.ok(contract, "unexpected log emitter");
      const parsed = contract.interface.parseLog(log);
      return { emitter: log.address, name: parsed.name, args: parsed.args.toObject() };
    });
  }
  evidence.deposit = await readEvents(deposit);
  evidence.transfer = await readEvents(privateTransfer);
  evidence.withdraw = await readEvents(withdrawal);
  const event = (events, name) => {
    const found = events.filter(item => item.name === name);
    assert.equal(found.length, 1);
    return found[0].args;
  };
  const deposited = event(evidence.deposit, "Deposit");
  assert.equal(deposited.amount, depositAmount);
  assert.equal(deposited.dust, 0n);
  assert.equal(event(evidence.deposit, "Transfer").value, depositAmount);
  assert.deepEqual(evidence.transfer.map(item => item.name), ["PrivateTransfer"]);
  const sent = event(evidence.transfer, "PrivateTransfer");
  assert.deepEqual(Object.keys(sent), ["from", "to", "auditorPCT", "auditorAddress"]);
  assert.equal(sent.from, signerA.address);
  assert.equal(sent.to, signerB.address);
  assert.equal(sent.auditorAddress, signerAudit.address);
  assert.equal(sent.auditorPCT.length, 7);
  assert.ok(!sent.auditorPCT.includes(transferAmount));
  const withdrawn = event(evidence.withdraw, "Withdraw");
  assert.equal(withdrawn.amount, withdrawAmount);
  assert.equal(withdrawn.auditorAddress, signerAudit.address);
  assert.equal(event(evidence.withdraw, "Transfer").value, withdrawAmount);

  function audit(step, encrypted) {
    const start = performance.now();
    const amount = decrypt(auditor, encrypted);
    rows.push({ step, ms: performance.now() - start, proofMs: null, gas: 0, tx: null });
    return amount;
  }
  const auditTransfer = audit("audit transfer", sent.auditorPCT);
  const auditWithdraw = audit("audit withdraw", withdrawn.auditorPCT);
  assert.equal(auditTransfer, transferAmount);
  assert.equal(auditWithdraw, withdrawAmount);
  assert.throws(() => decrypt(alice, sent.auditorPCT)); // Independent auditor key.
  const aBalance = (await balance(alice)).amount;
  const bBalance = (await balance(bob)).amount;
  assert.equal(aBalance, deposited.amount - auditTransfer);
  assert.equal(bBalance, auditTransfer - auditWithdraw);
  assert.equal(await token.balanceOf(converter.target), aBalance + bBalance);
  assert.equal(await token.balanceOf(signerA.address), 0n);
  assert.equal(await token.balanceOf(signerB.address), withdrawAmount);

  const result = {
    revision, chainId, node: process.version, cpu: os.cpus()[0].model, decimals: 6,
    elapsedMs: performance.now() - localStart, rows, evidence,
    amountsInBaseUnits: { auditTransfer, auditWithdraw, aBalance, bBalance, locked: aBalance + bBalance },
  };
  fs.writeFileSync(path.join(cache, "last-run.json"), JSON.stringify(result,
    (_, value) => typeof value === "bigint" ? value.toString() : value, 2) + "\n");
  console.table(rows.map(({ step, ms, proofMs, gas }) => ({
    step, seconds: (ms / 1000).toFixed(3), proofSeconds: proofMs === null ? "—" : (proofMs / 1000).toFixed(3), gas,
  })));
  console.log("PASS | denetçi: transfer 250, çekim 100 | gizli bakiye: A 750, B 150 | kilitli 900 | B açık 100");
};
