/**
 * HashPerp (spec 124) — where the bare market lives on a chain, derived rather than typed.
 *
 * HashPerp v0.4.0 is deployed through Arachnid's deterministic deployment proxy and its constructor
 * reads nothing from msg.sender, so its address is CREATE2(factory, salt, keccak256(initCode)) and
 * nothing else. `deployments/hashperp-create2.json` records those inputs per chain; this module
 * turns them into an address and compares that with whatever a deployment record claims.
 *
 * Deliberately free of hardhat: it is required by the deploy script, by a Hardhat test, and by
 * `predict-hashperp.js`, and a prediction has to work with no network and no compile.
 */
const fs = require("fs");
const path = require("path");
const { getCreate2Address, getAddress, isHexString } = require("ethers");

const RECORD_PATH = path.join(__dirname, "..", "..", "..", "deployments", "hashperp-create2.json");

function loadCreate2Record(file = RECORD_PATH) {
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!record.factory || !isHexString(record.salt, 32) || typeof record.chains !== "object") {
    throw new Error(`${file}: expected { factory, salt (32 bytes), chains }`);
  }
  return record;
}

/**
 * The address CREATE2 gives HashPerp on `chainId`, or null when the record has no parameter set for
 * that chain. A chain with no entry has no predictable address: null is the answer, never a guess
 * borrowed from another chain (the parameter sets differ, so the addresses do).
 */
function predictHashPerpAddress(chainId, record = loadCreate2Record()) {
  const entry = record.chains[String(chainId)];
  if (!entry) return null;
  if (!isHexString(entry.initCodeHash, 32)) {
    throw new Error(`hashperp-create2.json: chain ${chainId} has no 32-byte initCodeHash`);
  }
  return getCreate2Address(record.factory, record.salt, entry.initCodeHash);
}

/**
 * Every disagreement between the record's stated addresses and what its own inputs derive.
 * Empty means the file is internally consistent.
 */
function checkCreate2Record(record = loadCreate2Record()) {
  const problems = [];
  for (const [chainId, entry] of Object.entries(record.chains)) {
    const derived = predictHashPerpAddress(chainId, record);
    if (!entry.address || getAddress(entry.address) !== derived) {
      problems.push(`chain ${chainId}: recorded ${entry.address}, CREATE2 gives ${derived}`);
    }
    if (entry.status === "deployed" && !entry.deployedAtBlock) {
      problems.push(`chain ${chainId}: status "deployed" with no deployedAtBlock`);
    }
    if (entry.status !== "deployed" && (entry.deployedAtBlock || entry.transactionHash)) {
      problems.push(`chain ${chainId}: status "${entry.status}" but carries a deployment block or transaction`);
    }
  }
  return problems;
}

module.exports = { RECORD_PATH, loadCreate2Record, predictHashPerpAddress, checkCreate2Record };
