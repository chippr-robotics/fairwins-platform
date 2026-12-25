const { expect } = require("chai");
const { ethers, artifacts } = require("hardhat");
const path = require("path");
const { pathToFileURL } = require("url");

// The frontend's HashPerpAccount / HashPerpAccountFactory ABIs are written by hand. A fragment that
// does not match the compiled contract fails at the member's first call, so it fails here instead.
describe("HashPerp frontend ABI parity", function () {
  const load = (file) =>
    import(pathToFileURL(path.join(__dirname, "../../frontend/src/abis", file)).href);
  // Types, `indexed`, mutability and returns; not parameter names.
  const shapes = (abi) => new Set(new ethers.Interface(abi).fragments.map((f) => f.format("minimal")));

  for (const [contract, file, constant, elsewhere] of [
    ["HashPerpAccount", "HashPerpAccount.js", "HASH_PERP_ACCOUNT_ABI", {}],
    [
      "HashPerpAccountFactory",
      "HashPerpAccountFactory.js",
      "HASH_PERP_ACCOUNT_FACTORY_ABI",
      { SanctionedAddress: "ISanctionsGuard" }, // raised by the guard the factory calls
    ],
  ]) {
    it(`${file} matches the compiled ${contract}`, async function () {
      const abi = (await load(file))[constant];
      expect(abi, constant).to.be.an("array").that.is.not.empty;
      const compiled = shapes((await artifacts.readArtifact(contract)).abi);
      for (const fragment of new ethers.Interface(abi).fragments) {
        const source = elsewhere[fragment.name];
        const known = source ? shapes((await artifacts.readArtifact(source)).abi) : compiled;
        expect(known.has(fragment.format("minimal")), `${file}: ${fragment.format("full")}`).to.equal(true);
      }
    });
  }
});
