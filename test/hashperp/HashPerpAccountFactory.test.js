const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { SERVICE, feeOf, deploy, deployAccountFactory, deployStack, accountFor } = require("./helpers");

// spec 124: HashPerpAccountFactory, the terms of a NEW position and nothing more.
describe("HashPerpAccountFactory", function () {
  const ETH = ethers.parseEther;
  const INDEX = 2n * 10n ** 15n;
  const PRICE = ETH("0.01");
  const SIZE = ETH("100");
  const MARGIN = ETH("0.3");
  const RATE = 100;
  const FEE = feeOf(SIZE, INDEX, RATE);
  const MAX = ethers.MaxUint256;
  const VALUE = FEE + MARGIN + PRICE;

  async function fixture() {
    const [admin, member, treasury, stranger, guardian] = await ethers.getSigners();
    const perp = await deploy("MockHashPerp", INDEX, PRICE);
    const stack = await deployStack({
      admin, treasury: treasury.address, perpAddress: perp.target, bps: RATE,
    });
    await stack.factory.connect(admin).grantRole(await stack.factory.GUARDIAN_ROLE(), guardian.address);
    return { admin, member, treasury, stranger, guardian, perp, ...stack };
  }

  const createAndOpen = (factory, member, value = VALUE, maxFeeBps = RATE, maxFee = FEE) =>
    factory.connect(member).createAccountAndOpen(true, SIZE, MARGIN, maxFeeBps, maxFee, { value });

  describe("initialize", function () {
    it("stores the wiring, reads the market from the template and grants the admin its roles", async function () {
      const { factory, admin, template, feeRouter, guard, perp } = await loadFixture(fixture);
      expect(await factory.accountTemplate()).to.equal(template.target);
      expect(await factory.hashPerp()).to.equal(perp.target);
      expect(await factory.feeRouter()).to.equal(feeRouter.target);
      expect(await factory.sanctionsGuard()).to.equal(guard.target);
      expect(await factory.hashPerpOpenServiceId()).to.equal(ethers.id("hashperp.open"));
      for (const role of ["DEFAULT_ADMIN_ROLE", "UPGRADER_ROLE", "GUARDIAN_ROLE"]) {
        expect(await factory.hasRole(await factory[role](), admin.address), role).to.equal(true);
      }
    });

    it("refuses a zero admin, template or fee router, and accepts no guard", async function () {
      const { factory, admin, template, feeRouter } = await loadFixture(fixture);
      const good = [admin.address, template.target, feeRouter.target, ethers.ZeroAddress];
      for (const i of [0, 1, 2]) {
        const bad = good.with(i, ethers.ZeroAddress);
        await expect(deployAccountFactory(bad)).to.be.revertedWithCustomError(factory, "ZeroAddress");
      }
      expect(await (await deployAccountFactory(good)).sanctionsGuard()).to.equal(ethers.ZeroAddress);
    });

    it("runs once, and never on the implementation", async function () {
      const { factory, admin, template, feeRouter } = await loadFixture(fixture);
      const args = [admin.address, template.target, feeRouter.target, ethers.ZeroAddress];
      await expect(factory.initialize(...args)).to.be.revertedWithCustomError(factory, "InvalidInitialization");
      const impl = await deploy("HashPerpAccountFactory");
      await expect(impl.initialize(...args)).to.be.revertedWithCustomError(impl, "InvalidInitialization");
    });
  });

  describe("createAccount", function () {
    it("creates one account per member and records it both ways", async function () {
      const { factory, member, stranger } = await loadFixture(fixture);
      expect(await factory.accountOf(member.address)).to.equal(ethers.ZeroAddress);
      const predicted = await factory.connect(member).createAccount.staticCall();
      await expect(factory.connect(member).createAccount())
        .to.emit(factory, "AccountCreated")
        .withArgs(member.address, predicted);
      expect(await factory.accountOf(member.address)).to.equal(predicted);
      expect(await factory.ownerOfAccount(predicted)).to.equal(member.address);
      const account = await ethers.getContractAt("HashPerpAccount", predicted);
      expect(await account.owner()).to.equal(member.address);
      expect(await account.factory()).to.equal(factory.target);

      await expect(factory.connect(member).createAccount())
        .to.be.revertedWithCustomError(factory, "AccountExists")
        .withArgs(predicted);
      await expect(createAndOpen(factory, member))
        .to.be.revertedWithCustomError(factory, "AccountExists")
        .withArgs(predicted);
      expect((await accountFor(factory, stranger)).target).to.not.equal(predicted);
      expect(await factory.ownerOfAccount(stranger.address)).to.equal(ethers.ZeroAddress);
    });

    it("works while paused and for a listed member: an empty account can do nothing", async function () {
      const { factory, guard, admin, member } = await loadFixture(fixture);
      await factory.connect(admin).pause();
      await guard.connect(admin).setDenied(member.address, true, "test");
      const account = await accountFor(factory, member);
      await expect(
        account.connect(member).requestOpen(true, SIZE, MARGIN, RATE, MAX, { value: VALUE })
      ).to.be.revertedWithCustomError(factory, "EnforcedPause");
    });
  });

  describe("createAccountAndOpen", function () {
    it("creates, charges and opens in one transaction, and keeps nothing", async function () {
      const { factory, perp, member, treasury } = await loadFixture(fixture);
      const [predicted, id] = await factory
        .connect(member)
        .createAccountAndOpen.staticCall(true, SIZE, MARGIN, RATE, MAX, { value: VALUE });
      expect(id).to.equal(1n);
      const tx = createAndOpen(factory, member);
      await expect(tx).to.emit(factory, "AccountCreated").withArgs(member.address, predicted);
      await expect(tx).to.changeEtherBalances([member, treasury, perp, factory], [-VALUE, FEE, VALUE - FEE, 0n]);
      expect((await perp.positions(1)).owner).to.equal(predicted);
      const account = await ethers.getContractAt("HashPerpAccount", predicted);
      expect(await account.owner()).to.equal(member.address);
      // The member carries on through the account itself.
      await account.connect(member).requestClose(1, { value: PRICE });
    });

    it("creates nothing when the position is refused", async function () {
      const { factory, guard, admin, member, template } = await loadFixture(fixture);
      await expect(createAndOpen(factory, member, VALUE, RATE - 1)).to.be.revertedWithCustomError(template, "FeeAboveQuoted");
      await expect(createAndOpen(factory, member, VALUE, RATE, FEE - 1n))
        .to.be.revertedWithCustomError(template, "FeeAboveMaximum")
        .withArgs(FEE, FEE - 1n);
      await factory.connect(admin).pause();
      await expect(createAndOpen(factory, member)).to.be.revertedWithCustomError(factory, "EnforcedPause");
      await factory.connect(admin).unpause();
      await guard.connect(admin).setDenied(member.address, true, "test");
      await expect(createAndOpen(factory, member))
        .to.be.revertedWithCustomError(guard, "SanctionedAddress")
        .withArgs(member.address);
      expect(await factory.accountOf(member.address)).to.equal(ethers.ZeroAddress);
    });

    it("cannot be re-entered by the treasury", async function () {
      const { factory, feeRouter, admin, member } = await loadFixture(fixture);
      const actor = await deploy("MockHashPerpActor");
      await feeRouter.connect(admin).setTreasury(actor.target);
      const guardError = factory.interface.getError("ReentrancyGuardReentrantCall").selector;
      const calls = [["createAccount", []], ["createAccountAndOpen", [true, SIZE, MARGIN, RATE, MAX]]];
      const signers = [member, (await ethers.getSigners())[6]];
      for (const [i, [name, args]] of calls.entries()) {
        await actor.setReenter(factory.target, factory.interface.encodeFunctionData(name, args));
        await createAndOpen(factory, signers[i]);
        expect(await actor.reentries()).to.equal(BigInt(i + 1));
        expect(await actor.reenterOk()).to.equal(false);
        expect(await actor.reenterResult()).to.equal(guardError);
      }
      expect(await factory.accountOf(actor.target)).to.equal(ethers.ZeroAddress);
    });
  });

  describe("openTerms", function () {
    it("reads the live rate and treasury", async function () {
      const { factory, feeRouter, admin, member, treasury, stranger } = await loadFixture(fixture);
      expect([...(await factory.openTerms(member.address))]).to.deep.equal([BigInt(RATE), treasury.address]);
      await feeRouter.connect(admin).setFeeBps(SERVICE, 7);
      await feeRouter.connect(admin).setTreasury(stranger.address);
      expect([...(await factory.openTerms(member.address))]).to.deep.equal([7n, stranger.address]);
    });

    it("answers zero when the service is not registered, and the member opens free of charge", async function () {
      const { factory, admin, member, treasury } = await loadFixture(fixture);
      const { deployFeeRouter } = require("../helpers/proxy");
      const bare = await deployFeeRouter([admin.address, treasury.address]);
      await factory.connect(admin).setFeeRouter(bare.target);
      expect((await factory.openTerms(member.address)).feeBps).to.equal(0n);
      await expect(createAndOpen(factory, member, MARGIN + PRICE, 0)).to.changeEtherBalance(treasury, 0n);
    });

    it("refuses while paused and refuses a listed owner; no guard means no screening", async function () {
      const { factory, guard, admin, member } = await loadFixture(fixture);
      await guard.connect(admin).setDenied(member.address, true, "test");
      await expect(factory.openTerms(member.address))
        .to.be.revertedWithCustomError(guard, "SanctionedAddress")
        .withArgs(member.address);
      await factory.connect(admin).setSanctionsGuard(ethers.ZeroAddress);
      expect((await factory.openTerms(member.address)).feeBps).to.equal(BigInt(RATE));
      await factory.connect(admin).pause();
      await expect(factory.openTerms(member.address)).to.be.revertedWithCustomError(factory, "EnforcedPause");
    });
  });

  describe("administration", function () {
    it("gates every setter on DEFAULT_ADMIN_ROLE, a guardian included", async function () {
      const { factory, stranger, guardian, template, feeRouter, guard } = await loadFixture(fixture);
      const role = await factory.DEFAULT_ADMIN_ROLE();
      for (const who of [stranger, guardian]) {
        const f = factory.connect(who);
        for (const call of [
          () => f.setAccountTemplate(template.target),
          () => f.setFeeRouter(feeRouter.target),
          () => f.setSanctionsGuard(guard.target),
        ]) {
          await expect(call())
            .to.be.revertedWithCustomError(factory, "AccessControlUnauthorizedAccount")
            .withArgs(who.address, role);
        }
      }
    });

    it("gates the pause on GUARDIAN_ROLE", async function () {
      const { factory, stranger, guardian } = await loadFixture(fixture);
      const role = await factory.GUARDIAN_ROLE();
      await expect(factory.connect(stranger).pause())
        .to.be.revertedWithCustomError(factory, "AccessControlUnauthorizedAccount")
        .withArgs(stranger.address, role);
      await factory.connect(guardian).pause();
      expect(await factory.paused()).to.equal(true);
      await expect(factory.connect(stranger).unpause())
        .to.be.revertedWithCustomError(factory, "AccessControlUnauthorizedAccount")
        .withArgs(stranger.address, role);
      await factory.connect(guardian).unpause();
      expect(await factory.paused()).to.equal(false);
    });

    it("records what each setter changed", async function () {
      const { factory, admin, stranger, feeRouter, guard } = await loadFixture(fixture);
      const f = factory.connect(admin);
      await expect(f.setFeeRouter(stranger.address))
        .to.emit(factory, "FeeRouterUpdated")
        .withArgs(feeRouter.target, stranger.address, admin.address);
      expect(await factory.feeRouter()).to.equal(stranger.address);
      await expect(f.setSanctionsGuard(ethers.ZeroAddress))
        .to.emit(factory, "SanctionsGuardUpdated")
        .withArgs(guard.target, ethers.ZeroAddress, admin.address);
      expect(await factory.sanctionsGuard()).to.equal(ethers.ZeroAddress);
      await expect(f.setFeeRouter(ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "ZeroAddress");
      await expect(f.setAccountTemplate(ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "ZeroAddress");
    });

    it("swaps the template for future accounts only, and never the market", async function () {
      const { factory, admin, member, stranger, perp, template } = await loadFixture(fixture);
      const older = await accountFor(factory, member);
      const olderCode = await ethers.provider.getCode(older.target);

      const otherMarket = await deploy("MockHashPerp", INDEX, PRICE);
      const wrong = await deploy("HashPerpAccount", otherMarket.target);
      await expect(
        factory.connect(admin).setAccountTemplate(wrong.target)
      ).to.be.revertedWithCustomError(factory, "TemplateMarketMismatch");

      const next = await deploy("HashPerpAccount", perp.target);
      await expect(factory.connect(admin).setAccountTemplate(next.target))
        .to.emit(factory, "TemplateUpdated")
        .withArgs(template.target, next.target, admin.address);
      const newer = await accountFor(factory, stranger);
      const embeds = (code, address) => code.includes(address.slice(2).toLowerCase());
      expect(await ethers.provider.getCode(older.target)).to.equal(olderCode);
      expect(embeds(olderCode, template.target)).to.equal(true);
      expect(embeds(await ethers.provider.getCode(newer.target), next.target)).to.equal(true);
      await older.connect(member).requestOpen(true, SIZE, MARGIN, RATE, MAX, { value: VALUE });
    });
  });
});
