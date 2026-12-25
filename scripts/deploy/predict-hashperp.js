/**
 * Where HashPerp (spec 124) lives on each chain it has a parameter set for — derived from
 * deployments/hashperp-create2.json, with no network and no compile.
 *
 *   node scripts/deploy/predict-hashperp.js            # every chain on record
 *   node scripts/deploy/predict-hashperp.js --check    # exit 1 if the record disagrees with itself
 *
 * "Deployed" here is what the record SAID when it was written. Whether there is code at an address
 * is a question for the chain: deploy-hashperp-accounts.js asks it before wrapping anything.
 */
const { loadCreate2Record, predictHashPerpAddress, checkCreate2Record } = require("./lib/hashPerp");

const record = loadCreate2Record();
const problems = checkCreate2Record(record);

console.log(`HashPerp ${record.source.version} — CREATE2 through ${record.factory}`);
console.log(`salt ${record.salt}  ("${record.saltLabel}")\n`);
for (const [chainId, entry] of Object.entries(record.chains)) {
  console.log(`chain ${chainId} (${entry.network})`);
  console.log(`  init code hash ${entry.initCodeHash}`);
  console.log(`  address        ${predictHashPerpAddress(chainId, record)}   [${entry.status}]`);
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  process.exit(1);
}
if (process.argv.includes("--check")) console.log("\n✓ every recorded address is the one its inputs derive");
