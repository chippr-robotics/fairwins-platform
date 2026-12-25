/**
 * Targeted spec-124 deploy: the HashPerp trading-account factory (+ its immutable HashPerpAccount
 * clone template) on a network where the bare HashPerp market already exists. Touches no existing
 * contract and APPENDS to `deployments/<net>-chain<id>-v2.json`.
 *
 *   GAS_PRICE_WEI=100000000000 npx hardhat run scripts/deploy/deploy-hashperp-accounts.js --network mordor
 *   DRY_RUN=true npx hardhat run scripts/deploy/deploy-hashperp-accounts.js --network mordor   # plan, send nothing
 *
 * Then: npm run sync:frontend-contracts -- --network <name> --chainId <id>
 *
 * WHAT IT DOES NOT DEPLOY: HashPerp itself. The market is one immutable contract with no owner,
 * deployed from chippr-robotics/hash_perp through CREATE2, so its address on a chain is fixed by its
 * bytecode and its parameter set before anything is sent. `deployments/hashperp-create2.json`
 * records those inputs, and this script refuses to wrap an address they do not derive:
 *
 *   - recorded in this network's `contracts.hashPerp`  → it must equal the derived address;
 *   - not recorded, but there is code at the derived address → it is adopted and recorded
 *     (set HASHPERP_DEPLOY_BLOCK to the market's deployment block; event scans are bounded by it);
 *   - no code there → stop. The message names the address the market will have.
 *
 * So the day HashPerp is deployed on Ethereum Classic with the parameter set on record, this
 * script finds it without anybody typing an address. If the parameters change first, the derived
 * address changes with them and the record has to be re-derived — that is the point.
 *
 * Config / env:
 *   - HASHPERP_ADMIN=0x… | deployer | safe   DEFAULT_ADMIN_ROLE + UPGRADER_ROLE + GUARDIAN_ROLE on
 *                                           the factory. Default: the chain's admin Safe
 *                                           (deployments/admin-safe.json); `deployer` locally.
 *   - HASHPERP_ADDRESS=0x…                   local/hardhat only: a market deployed for a test.
 *                                           Refused on a public network, where the address is
 *                                           derived, never supplied.
 *   - HASHPERP_DEPLOY_BLOCK=<n>              the market's deployment block, when adopting it.
 *   - HASHPERP_SANCTIONS_GUARD=0x… | none    default: this network's recorded sanctionsGuard.
 *                                           `none` deploys with screening off; refused on a mainnet.
 *
 * ADMIN IS THE SAFE BY DEFAULT (issue #966) — same reasoning as deploy-funding-pool-factory.js.
 * The cost is the same too: registering the `hashperp.open` fee service needs DEFAULT_ADMIN_ROLE
 * on the FeeRouter. When this deployer does not hold it, the registration is PRINTED for the admin
 * to execute and the deploy still completes, because nothing a member does depends on it: an
 * unregistered service reads as a rate of zero, so positions open with no fee. (Contrast
 * deploy-bridge-liquidity.js, where an unregistered service reverts every member action and the
 * same situation is fatal.)
 *
 * THE FEE SHIPS AT ZERO. This script never calls setFeeBps. Before anyone does, read
 * `feeRouter.treasury()` on that chain: the fee is paid there in native coin.
 */
const hre = require("hardhat");
const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

const { SALT_PREFIXES } = require("./lib/constants");
const {
  generateSalt,
  deployDeterministic,
  ensureSingletonFactory,
  saveDeployment,
  getDeploymentFilename,
} = require("./lib/helpers");
const { deployProxy } = require("./lib/upgradeable");
const { ServiceKind } = require("./lib/feeServices");
const { predictHashPerpAddress } = require("./lib/hashPerp");

/** The spec-124 fee service: cap 250 bps, rate 0 at launch. Mirrored in ops/register-fee-service.js. */
const HASHPERP_FEE_SERVICE = { label: "hashperp.open", capBps: 250, kind: ServiceKind.ConfigOnly };

const MAINNETS = new Set([1, 10, 61, 137, 8453, 42161]);
const LOCAL_NETWORKS = new Set(["hardhat", "localhost"]);

/** A subset of HashPerp's views: enough to prove the address answers as the market does. */
const HASH_PERP_PROBE_ABI = [
  "function NOTICE_BLOCKS() view returns (uint256)",
  "function UNIT_HASHRATE() view returns (uint256)",
  "function REQUEST_PRICE() view returns (uint256)",
  "function getIndex() view returns (uint256)",
];

async function resolveAdmin({ chainId, deployer, isLocal }) {
  const spec = process.env.HASHPERP_ADMIN || (isLocal ? "deployer" : "safe");
  if (spec === "deployer") return { admin: deployer.address, adminIsDeployer: true };
  if (ethers.isAddress(spec)) {
    const admin = ethers.getAddress(spec);
    return { admin, adminIsDeployer: admin.toLowerCase() === deployer.address.toLowerCase() };
  }
  const safeFile = path.join(process.cwd(), "deployments", "admin-safe.json");
  if (!fs.existsSync(safeFile)) {
    throw new Error("no deployments/admin-safe.json; pass HASHPERP_ADMIN=0x… or =deployer");
  }
  const entry = JSON.parse(fs.readFileSync(safeFile, "utf8")).chains?.[String(chainId)];
  if (!entry?.address) {
    throw new Error(`admin-safe.json has no Safe for chain ${chainId}; pass HASHPERP_ADMIN=0x…`);
  }
  return { admin: ethers.getAddress(entry.address), adminIsDeployer: false };
}

/** Where the market is on this chain, and how we know. Throws when it is nowhere. */
async function resolveMarket({ chainId, isLocal, contracts }) {
  const predicted = predictHashPerpAddress(chainId);
  const recorded = contracts.hashPerp && ethers.isAddress(contracts.hashPerp) ? ethers.getAddress(contracts.hashPerp) : null;

  if (process.env.HASHPERP_ADDRESS) {
    if (!isLocal) {
      throw new Error(
        "HASHPERP_ADDRESS is for a local chain only. On a public network the market's address is derived " +
          "from deployments/hashperp-create2.json, never supplied.",
      );
    }
    if (!ethers.isAddress(process.env.HASHPERP_ADDRESS)) throw new Error("HASHPERP_ADDRESS is not an address");
    return { address: ethers.getAddress(process.env.HASHPERP_ADDRESS), how: "HASHPERP_ADDRESS (local)", adopt: !recorded };
  }

  if (!predicted) {
    throw new Error(
      `deployments/hashperp-create2.json has no parameter set for chain ${chainId}, so HashPerp has no ` +
        `derivable address here. Add the chain's CREATE2 inputs (from chippr-robotics/hash_perp) first.`,
    );
  }
  if (recorded && recorded !== predicted) {
    throw new Error(
      `contracts.hashPerp (${recorded}) is not the address CREATE2 derives for chain ${chainId} (${predicted}). ` +
        `One of the two records is wrong. Refusing to put member accounts in front of an address nobody can derive.`,
    );
  }
  const code = await ethers.provider.getCode(predicted);
  if (code === "0x") {
    throw new Error(
      `HashPerp is not deployed on chain ${chainId}. Its address here is fixed by its parameter set: ${predicted}. ` +
        `Deploy it from chippr-robotics/hash_perp (npm run deploy:<network>), then run this script again.`,
    );
  }
  return { address: predicted, how: recorded ? "recorded, and equal to the CREATE2 address" : "found at the CREATE2 address", adopt: !recorded };
}

async function main() {
  const network = await ethers.provider.getNetwork();
  const networkName = hre.network.name;
  const chainId = Number(network.chainId);
  const isLocal = LOCAL_NETWORKS.has(networkName);
  const dryRun = process.env.DRY_RUN === "true";
  const [deployer] = await ethers.getSigners();

  console.log("=".repeat(60));
  console.log("HashPerp trading accounts (spec 124) — targeted append-only deploy");
  console.log("=".repeat(60));
  console.log(`Network:  ${networkName} (chainId ${chainId})${dryRun ? "   [DRY_RUN: nothing will be sent]" : ""}`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance:  ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))}`);

  const filename = getDeploymentFilename(network, "v2");
  const filepath = path.join(process.cwd(), "deployments", filename);
  if (!fs.existsSync(filepath)) {
    throw new Error(`No existing deployment record at deployments/${filename}. Run the core deploy first.`);
  }
  const record = JSON.parse(fs.readFileSync(filepath, "utf8"));
  const contracts = record.contracts || (record.contracts = {});

  if (contracts.hashPerpAccountFactory) {
    console.log(`\n⚠️  hashPerpAccountFactory already recorded (${contracts.hashPerpAccountFactory}). To change logic, run an`);
    console.log("   in-place upgrade (lib/upgradeable.js upgradeProxy), not this script. Aborting.");
    return;
  }

  // ---- the market ---------------------------------------------------------------------------
  const market = await resolveMarket({ chainId, isLocal, contracts });
  const probe = new ethers.Contract(market.address, HASH_PERP_PROBE_ABI, ethers.provider);
  const [noticeBlocks, unitHashrate, requestPrice, index] = await Promise.all([
    probe.NOTICE_BLOCKS(),
    probe.UNIT_HASHRATE(),
    probe.REQUEST_PRICE(),
    probe.getIndex(),
  ]);
  console.log(`HashPerp: ${market.address}  (${market.how})`);
  console.log(`          notice ${noticeBlocks} blocks, unit ${unitHashrate} H/s, a request costs at most ${ethers.formatEther(requestPrice)}`);
  console.log(`          index now ${ethers.formatEther(index)} per unit per day`);

  // ---- prerequisites: FeeRouter (required), SanctionsGuard (required on a mainnet) ----------------
  const feeRouter = contracts.feeRouter;
  if (!feeRouter || !ethers.isAddress(feeRouter)) {
    throw new Error(
      `No feeRouter in deployments/${filename}. The FeeRouter is the single source of the platform fee ` +
        `(spec 060) and the factory will not initialise without one. Deploy it here first ` +
        `(scripts/deploy/deploy-fee-router.js).`,
    );
  }
  console.log(`FeeRouter: ${feeRouter}`);

  let sanctionsGuard;
  const guardSpec = process.env.HASHPERP_SANCTIONS_GUARD;
  // The zero address IS "no screening" to the factory, so it is the same request as `none` and
  // gets the same answer. Checked before the address branch, which it would otherwise pass.
  const guardOff = guardSpec === "none" || (guardSpec && ethers.isAddress(guardSpec) && ethers.getAddress(guardSpec) === ethers.ZeroAddress);
  if (guardOff) {
    if (MAINNETS.has(chainId)) throw new Error("Deploying with sanctions screening off (HASHPERP_SANCTIONS_GUARD=none or the zero address) is refused on a mainnet.");
    sanctionsGuard = ethers.ZeroAddress;
  } else if (guardSpec) {
    if (!ethers.isAddress(guardSpec)) throw new Error("HASHPERP_SANCTIONS_GUARD is not an address");
    sanctionsGuard = ethers.getAddress(guardSpec);
  } else if (
    contracts.sanctionsGuard &&
    ethers.isAddress(contracts.sanctionsGuard) &&
    // A recorded zero address is no guard: it must not pass as one on a mainnet.
    ethers.getAddress(contracts.sanctionsGuard) !== ethers.ZeroAddress
  ) {
    sanctionsGuard = contracts.sanctionsGuard;
  } else if (MAINNETS.has(chainId)) {
    throw new Error(`No sanctionsGuard in deployments/${filename}; a mainnet factory requires sanctions screening.`);
  } else {
    sanctionsGuard = ethers.ZeroAddress;
  }
  // A guard with no code answers every `checkBlocked` by reverting, which reads as "everyone is
  // blocked" on the first open rather than as a mistyped address at deploy time.
  if (sanctionsGuard !== ethers.ZeroAddress && (await ethers.provider.getCode(sanctionsGuard)) === "0x") {
    throw new Error(`No contract at the sanctions guard ${sanctionsGuard} on ${hre.network.name}.`);
  }
  console.log(`SanctionsGuard: ${sanctionsGuard === ethers.ZeroAddress ? "OFF (no screening on new positions)" : sanctionsGuard}`);

  // ---- who will hold the factory's roles ------------------------------------------------------
  const { admin, adminIsDeployer } = await resolveAdmin({ chainId, deployer, isLocal });
  if (!adminIsDeployer) {
    // A Safe with no bytecode HERE can never act, and a UUPS factory whose only admin cannot act
    // is permanently unadministrable. Same guard as deploy-funding-pool-factory.js.
    const code = await ethers.provider.getCode(admin);
    if (code === "0x") {
      throw new Error(
        `admin ${admin} has NO BYTECODE on chain ${chainId}. Initialising the factory with it would leave ` +
          `it permanently unadministrable. Deploy the Safe here first, or pass HASHPERP_ADMIN=deployer.`,
      );
    }
    console.log(`Admin:    ${admin} (Safe, ${(code.length - 2) / 2} bytes ✓)`);
  } else {
    console.log(`Admin:    ${admin} (DEPLOYER — this factory will need a later handoff, see #966)`);
  }

  // ---- the fee service: report now, so a dry run says what the admin will be asked to do ------------
  const router = await ethers.getContractAt("FeeRouter", feeRouter);
  const serviceId = ethers.keccak256(ethers.toUtf8Bytes(HASHPERP_FEE_SERVICE.label));
  const existing = await router.getService(serviceId);
  const registered = Number(existing.kind) !== 0;
  const canRegister = await router.hasRole(await router.DEFAULT_ADMIN_ROLE(), deployer.address);
  const treasury = await router.treasury();
  console.log(
    `Fee service "${HASHPERP_FEE_SERVICE.label}": ` +
      (registered ? `registered (cap ${existing.capBps} bps, rate ${existing.feeBps} bps)` : "NOT registered — reads as a rate of 0"),
  );
  console.log(`Treasury (FeeRouter.treasury()): ${treasury === ethers.ZeroAddress ? "UNSET — no fee would be taken" : treasury}`);

  if (dryRun) {
    console.log("\nDRY_RUN set: nothing was sent.");
    return;
  }

  await ensureSingletonFactory();

  // 1) Immutable clone template (deterministic). The market is an immutable in its code, so its
  //    address is a function of the market's — which is itself a function of the parameter set.
  console.log("\nDeploying HashPerpAccount template...");
  const accountImpl = await deployDeterministic(
    "HashPerpAccount",
    [market.address],
    generateSalt(SALT_PREFIXES.V2 + "HashPerpAccount"),
    deployer
  );

  // 2) HashPerpAccountFactory behind a UUPS proxy.
  console.log("\nDeploying HashPerpAccountFactory behind a UUPS proxy...");
  const proxy = await deployProxy({
    name: "HashPerpAccountFactory",
    initArgs: [admin, accountImpl.address, feeRouter, sanctionsGuard],
  });
  const deployTx = proxy.contract.deploymentTransaction?.();
  const deployReceipt = deployTx ? await deployTx.wait() : null;
  const deployBlock = deployReceipt?.blockNumber ?? (await ethers.provider.getBlockNumber());

  // The factory reads the market from the template. If it reports anything else, stop before the
  // address is recorded and synced into an app that would send members' coin through it.
  const wired = ethers.getAddress(await proxy.contract.hashPerp());
  if (wired !== market.address) {
    throw new Error(`factory.hashPerp() is ${wired}, expected ${market.address}. Not recording this deployment.`);
  }

  if (typeof deployer.reset === "function") deployer.reset();

  // 3) APPEND to the record (preserve everything already there).
  if (market.adopt) {
    contracts.hashPerp = market.address;
    const adoptBlock = Number(process.env.HASHPERP_DEPLOY_BLOCK || 0);
    if (adoptBlock > 0) {
      record.deployBlocks = record.deployBlocks || {};
      record.deployBlocks.hashPerp = adoptBlock;
    } else {
      console.warn(
        "\n⚠ contracts.hashPerp was adopted with no deployment block (HASHPERP_DEPLOY_BLOCK unset). " +
          "Add deployBlocks.hashPerp before syncing: event scans are bounded by it and refuse to start from 0.",
      );
    }
  }
  contracts.hashPerpAccountFactory = proxy.proxy;
  contracts.hashPerpAccountFactoryImpl = proxy.implementation;
  contracts.hashPerpAccountImpl = accountImpl.address;
  record.constructorArgs = record.constructorArgs || {};
  Object.assign(record.constructorArgs, {
    hashPerpAccountFactoryImpl: [],
    hashPerpAccountImpl: [market.address],
  });
  record.deployBlocks = record.deployBlocks || {};
  record.deployBlocks.hashPerpAccountFactory = deployBlock;
  record.hashPerpAccountsDeployedAt = new Date().toISOString();
  saveDeployment(filename, record);

  // 4) The fee service (idempotent, rate 0). Never fatal — see the header.
  if (registered) {
    console.log(`\nFee service "${HASHPERP_FEE_SERVICE.label}" already registered — skipping.`);
  } else if (canRegister) {
    await (await router.registerService(serviceId, HASHPERP_FEE_SERVICE.capBps, HASHPERP_FEE_SERVICE.kind)).wait();
    console.log(`\n✓ registered ${HASHPERP_FEE_SERVICE.label} (cap ${HASHPERP_FEE_SERVICE.capBps} bps, ConfigOnly, rate 0)`);
  } else {
    const data = router.interface.encodeFunctionData("registerService", [
      serviceId,
      HASHPERP_FEE_SERVICE.capBps,
      HASHPERP_FEE_SERVICE.kind,
    ]);
    console.log(`\n⚠ FEE SERVICE NOT REGISTERED — this deployer does not hold DEFAULT_ADMIN_ROLE on the FeeRouter.`);
    console.log("  Positions open with NO fee until it is. Execute from the FeeRouter's admin:");
    console.log(`    to:   ${feeRouter}`);
    console.log(`    data: ${data}`);
    console.log(`  or:   SERVICE=${HASHPERP_FEE_SERVICE.label} DRY_RUN=true npx hardhat run scripts/ops/register-fee-service.js --network ${networkName}`);
  }

  console.log("\n" + "=".repeat(60));
  console.log("Appended to deployments/" + filename);
  console.log("=".repeat(60));
  console.log(`  hashPerp                    ${contracts.hashPerp}`);
  console.log(`  hashPerpAccountFactory      ${contracts.hashPerpAccountFactory}   (block ${deployBlock})`);
  console.log(`  hashPerpAccountFactoryImpl  ${contracts.hashPerpAccountFactoryImpl}`);
  console.log(`  hashPerpAccountImpl         ${contracts.hashPerpAccountImpl}`);
  console.log(`\nNext: npm run sync:frontend-contracts -- --network ${networkName} --chainId ${chainId}`);
  console.log("Then: npm run check:storage-layout, and commit .openzeppelin/ with the record.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
