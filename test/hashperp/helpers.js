const { ethers } = require("hardhat");
const { deployFeeRouter } = require("../helpers/proxy");

const WAD = 10n ** 18n;
const BPS = 10_000n;
const SERVICE = ethers.id("hashperp.open");
const Kind = { Unregistered: 0, Wrapped: 1, ConfigOnly: 2 };

const notionalOf = (size, index) => (size * index + WAD - 1n) / WAD;
const feeOf = (size, index, bps) => (notionalOf(size, index) * BigInt(bps)) / BPS;

async function deploy(name, ...args) {
  const contract = await ethers.deployContract(name, args);
  await contract.waitForDeployment();
  return contract;
}

/// HashPerpAccountFactory behind an ERC1967 UUPS proxy. `initArgs` is
/// [admin, template, feeRouter, sanctionsGuard].
async function deployAccountFactory(initArgs) {
  const impl = await deploy("HashPerpAccountFactory");
  const data = impl.interface.encodeFunctionData("initialize", initArgs);
  const proxy = await deploy("ERC1967Proxy", await impl.getAddress(), data);
  return ethers.getContractAt("HashPerpAccountFactory", await proxy.getAddress());
}

/// The real FeeRouter, guard and factory in front of the market at `perpAddress`.
async function deployStack({ admin, treasury, perpAddress, bps = 0 }) {
  const feeRouter = await deployFeeRouter([admin.address, treasury]);
  await feeRouter.connect(admin).registerService(SERVICE, 250, Kind.ConfigOnly);
  if (bps) await feeRouter.connect(admin).setFeeBps(SERVICE, bps);
  const guard = await deploy("SanctionsGuard", admin.address, ethers.ZeroAddress);
  const template = await deploy("HashPerpAccount", perpAddress);
  const factory = await deployAccountFactory([
    admin.address,
    await template.getAddress(),
    await feeRouter.getAddress(),
    await guard.getAddress(),
  ]);
  return { feeRouter, guard, template, factory };
}

async function accountFor(factory, member) {
  await (await factory.connect(member).createAccount()).wait();
  return ethers.getContractAt("HashPerpAccount", await factory.accountOf(member.address));
}

function eventsOf(contract, receipt, name) {
  return receipt.logs
    .filter((l) => l.address === contract.target)
    .map((l) => contract.interface.parseLog(l))
    .filter((l) => l && l.name === name);
}

module.exports = {
  WAD, BPS, SERVICE, Kind, notionalOf, feeOf, deploy, deployAccountFactory, deployStack, accountFor, eventsOf,
};
