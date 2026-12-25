const { expect } = require('chai');
const { ethers, upgrades } = require('hardhat');
const { deploy, deployStack, accountFor } = require('../hashperp/helpers');

// HashPerpAccountFactory is a UUPS proxy at a stable address. An in-place upgrade keeps the account
// registry and the wiring, and cannot touch an account that already exists.

describe('HashPerpAccountFactory (UUPS upgrade)', function () {
  let admin, member, other, treasury, stack, perp, proxy;

  beforeEach(async function () {
    [admin, member, other, treasury] = await ethers.getSigners();
    perp = await deploy('MockHashPerp', 10n ** 15n, 0n);
    stack = await deployStack({ admin, treasury: treasury.address, perpAddress: perp.target });
    const Factory = await ethers.getContractFactory('HashPerpAccountFactory');
    proxy = await upgrades.deployProxy(
      Factory,
      [admin.address, stack.template.target, stack.feeRouter.target, stack.guard.target],
      { kind: 'uups' }
    );
    await proxy.waitForDeployment();
  });

  it('upgrades in place, preserving accounts, wiring, pause and roles', async function () {
    const account = await accountFor(proxy, member);
    await account.connect(member).deposit({ value: 100n });
    const code = await ethers.provider.getCode(account.target);
    await proxy.pause();
    const proxyAddr = await proxy.getAddress();

    const V2 = await ethers.getContractFactory('HashPerpAccountFactoryV2Mock');
    const upgraded = await upgrades.upgradeProxy(proxyAddr, V2, { unsafeAllow: ['missing-initializer'] });

    expect(await upgraded.getAddress()).to.equal(proxyAddr);
    expect(await upgraded.version()).to.equal(2n);
    expect(await upgraded.accountOf(member.address)).to.equal(account.target);
    expect(await upgraded.ownerOfAccount(account.target)).to.equal(member.address);
    expect(await upgraded.accountTemplate()).to.equal(stack.template.target);
    expect(await upgraded.hashPerp()).to.equal(perp.target);
    expect(await upgraded.feeRouter()).to.equal(stack.feeRouter.target);
    expect(await upgraded.sanctionsGuard()).to.equal(stack.guard.target);
    expect(await upgraded.paused()).to.equal(true);
    expect(await upgraded.hasRole(await upgraded.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(true);

    // The account is untouched and still pays only its member.
    expect(await ethers.provider.getCode(account.target)).to.equal(code);
    await expect(account.connect(member).withdraw(100n)).to.changeEtherBalance(member, 100n);
    await accountFor(upgraded, other);
  });

  it('rejects an upgrade from a non-admin', async function () {
    const V2 = await ethers.getContractFactory('HashPerpAccountFactoryV2Mock', other);
    await expect(
      upgrades.upgradeProxy(await proxy.getAddress(), V2, { unsafeAllow: ['missing-initializer'] })
    )
      .to.be.revertedWithCustomError(proxy, 'AccessControlUnauthorizedAccount')
      .withArgs(other.address, await proxy.UPGRADER_ROLE());
  });
});
