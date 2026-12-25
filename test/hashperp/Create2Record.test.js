const { expect } = require("chai");
const fs = require("fs");
const path = require("path");
const { keccak256, toUtf8Bytes, getCreate2Address, getAddress } = require("ethers");

const {
  loadCreate2Record,
  predictHashPerpAddress,
  checkCreate2Record,
} = require("../../scripts/deploy/lib/hashPerp");

/**
 * HashPerp's address is a function of its CREATE2 inputs (spec 124). Four places state it or
 * its inputs, and nothing but this test ties them together:
 *
 *   deployments/hashperp-create2.json      the inputs, per network
 *   deployments/<network>-chain<id>-v2.json what is actually DEPLOYED
 *   frontend/src/config/hashPerp.js        the inputs again, for the app's own derivation
 *   frontend/src/config/contracts.js       the address the app reads and writes
 *
 * A typed address that disagrees with its inputs is the failure this exists for: the ETC entry is
 * a prediction, and a prediction somebody "corrected" by hand would point members' coin at an
 * address nothing will ever be deployed to.
 */
describe("HashPerp CREATE2 record (spec 124)", function () {
  const ROOT = path.join(__dirname, "..", "..");
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
  const record = loadCreate2Record();

  it("derives every recorded address from the recorded inputs", function () {
    expect(checkCreate2Record(record)).to.deep.equal([]);
    expect(Object.keys(record.chains).sort()).to.deep.equal(["61", "63"]);
    for (const [chainId, entry] of Object.entries(record.chains)) {
      const derived = getCreate2Address(record.factory, record.salt, entry.initCodeHash);
      expect(predictHashPerpAddress(Number(chainId), record)).to.equal(derived);
      expect(getAddress(entry.address)).to.equal(derived);
    }
  });

  it("the salt is the hash of its label", function () {
    expect(record.salt).to.equal(keccak256(toUtf8Bytes(record.saltLabel)));
  });

  it("has no answer for a network with no recorded inputs", function () {
    expect(predictHashPerpAddress(137, record)).to.equal(null);
  });

  it("MUST FAIL: an address edited by hand is caught", function () {
    const edited = JSON.parse(JSON.stringify(record));
    edited.chains["61"].address = "0x000000000000000000000000000000000000dEaD";
    expect(checkCreate2Record(edited)).to.have.length.greaterThan(0);
  });

  it("MUST FAIL: a changed parameter set without a re-derived address is caught", function () {
    const edited = JSON.parse(JSON.stringify(record));
    edited.chains["61"].initCodeHash = keccak256(toUtf8Bytes("another parameter set"));
    expect(checkCreate2Record(edited)).to.have.length.greaterThan(0);
  });

  it("MUST FAIL: a prediction marked as deployed with no block is caught", function () {
    const edited = JSON.parse(JSON.stringify(record));
    edited.chains["61"].status = "deployed";
    expect(checkCreate2Record(edited)).to.have.length.greaterThan(0);
  });

  it("a deployment record names the market only where the inputs say it is deployed", function () {
    const files = { 63: "deployments/mordor-chain63-v2.json", 61: "deployments/etc-chain61-v2.json" };
    for (const [chainId, file] of Object.entries(files)) {
      const deployment = JSON.parse(read(file));
      const recorded = deployment.contracts?.hashPerp;
      const entry = record.chains[chainId];
      if (entry.status === "deployed") {
        expect(getAddress(recorded), file).to.equal(getAddress(entry.address));
        expect(deployment.deployBlocks?.hashPerp, file).to.equal(entry.deployedAtBlock);
      } else {
        // A predicted address is not a deployment and must not be recorded as one.
        expect(recorded, `${file} records a market the CREATE2 record calls '${entry.status}'`).to.equal(undefined);
      }
    }
  });

  it("the frontend carries the same inputs", function () {
    const source = read("frontend/src/config/hashPerp.js");
    const literal = (re, what) => {
      const m = re.exec(source);
      expect(m, `${what} not found in frontend/src/config/hashPerp.js`).to.not.equal(null);
      return m[1];
    };
    expect(getAddress(literal(/factory:\s*'(0x[0-9a-fA-F]{40})'/, "factory"))).to.equal(getAddress(record.factory));
    expect(literal(/salt:\s*'(0x[0-9a-f]{64})'/, "salt")).to.equal(record.salt);
    for (const [chainId, entry] of Object.entries(record.chains)) {
      const hash = literal(new RegExp(`\\b${chainId}:\\s*'(0x[0-9a-f]{64})'`), `initCodeHash[${chainId}]`);
      expect(hash, `initCodeHash for chain ${chainId}`).to.equal(entry.initCodeHash);
    }
  });

  it("the frontend reads the market only where it is deployed", function () {
    const source = read("frontend/src/config/contracts.js");
    const block = (name) => {
      const start = source.indexOf(`const ${name} = {`);
      expect(start, name).to.be.greaterThan(-1);
      return source.slice(start, source.indexOf("\n}\n", start));
    };
    const marketIn = (name) => /\bhashPerp:\s*'([^']*)'/.exec(block(name))?.[1];
    expect(getAddress(marketIn("MORDOR_CONTRACTS"))).to.equal(getAddress(record.chains["63"].address));
    expect(marketIn("ETC_CONTRACTS"), "ETC must stay empty until HashPerp is deployed there").to.equal("");
  });
});
