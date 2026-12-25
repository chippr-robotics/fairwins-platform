const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, setBalance } = require("@nomicfoundation/hardhat-network-helpers");
const { SERVICE, notionalOf, feeOf, deploy, deployStack, accountFor } = require("./helpers");

// spec 124: HashPerpAccount against MockHashPerp. The integration suite beside this file runs the
// real market.
describe("HashPerpAccount", function () {
  const ETH = ethers.parseEther;
  const INDEX = 2_000_000_000_000_007n; // odd, so notionals need rounding
  const PRICE = ETH("0.01"); // what a request costs
  const SIZE = ETH("100") + 1n;
  const MARGIN = ETH("0.3");
  const RATE = 100; // 1%
  const NOTIONAL = notionalOf(SIZE, INDEX);
  const FEE = feeOf(SIZE, INDEX, RATE);
  const MAX = ethers.MaxUint256; // for tests that are not about the amount ceiling
  const VALUE = FEE + MARGIN + PRICE;
  const OnReceive = { Accept: 0, Reject: 1, Reenter: 2, ForceBack: 3 };

  async function fixture() {
    const [admin, member, treasury, stranger] = await ethers.getSigners();
    const perp = await deploy("MockHashPerp", INDEX, PRICE);
    const stack = await deployStack({
      admin, treasury: treasury.address, perpAddress: await perp.getAddress(), bps: RATE,
    });
    const account = await accountFor(stack.factory, member);
    return { admin, member, treasury, stranger, perp, account, ...stack };
  }

  /// An account whose factory is the mock, so a test can report any terms.
  async function hostileFixture() {
    const base = await fixture();
    const mockFactory = await deploy("MockHashPerpAccountFactory");
    await mockFactory.create(base.template.target, base.member.address);
    const account = await ethers.getContractAt("HashPerpAccount", await mockFactory.lastAccount());
    return { ...base, mockFactory, account };
  }

  /// An account owned by a contract wallet that is also the fee's payee.
  async function actorFixture() {
    const base = await fixture();
    const actor = await deploy("MockHashPerpActor");
    const mockFactory = await deploy("MockHashPerpAccountFactory");
    await mockFactory.setTerms(RATE, actor.target);
    await mockFactory.create(base.template.target, actor.target);
    const account = await ethers.getContractAt("HashPerpAccount", await mockFactory.lastAccount());
    const call = (name, args, value = 0n) =>
      actor.exec(account.target, account.interface.encodeFunctionData(name, args), { value });
    return { ...base, actor, mockFactory, account, call };
  }

  const open = (account, member, { size = SIZE, margin = MARGIN, maxFeeBps = RATE, maxFee = MAX, value = VALUE } = {}) =>
    account.connect(member).requestOpen(true, size, margin, maxFeeBps, maxFee, { value });

  const guardSelector = async () =>
    (await ethers.getContractFactory("HashPerpAccount")).interface.getError("ReentrancyGuardReentrantCall").selector;

  describe("template and initialisation", function () {
    it("refuses a template with no market", async function () {
      const Template = await ethers.getContractFactory("HashPerpAccount");
      await expect(Template.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(Template, "ZeroAddress");
    });

    it("locks the template itself", async function () {
      const { template, member } = await loadFixture(fixture);
      await expect(template.initialize(member.address)).to.be.revertedWithCustomError(template, "InvalidInitialization");
      await expect(
        template.initializeAndOpen(member.address, true, SIZE, MARGIN, RATE, MAX)
      ).to.be.revertedWithCustomError(template, "InvalidInitialization");
      expect(await template.owner()).to.equal(ethers.ZeroAddress);
    });

    it("records owner, factory and market", async function () {
      const { account, factory, perp, member } = await loadFixture(fixture);
      expect(await account.owner()).to.equal(member.address);
      expect(await account.factory()).to.equal(factory.target);
      expect(await account.hashPerp()).to.equal(perp.target);
      expect(await account.MAX_FEE_BPS()).to.equal(250n);
      expect(await account.balance()).to.equal(0n);
    });

    it("refuses a zero owner on both paths", async function () {
      const { template, mockFactory } = await loadFixture(hostileFixture);
      await expect(
        mockFactory.create(template.target, ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(template, "ZeroAddress");
      await expect(
        mockFactory.createAndOpen(template.target, ethers.ZeroAddress, true, SIZE, MARGIN, RATE, MAX, { value: VALUE })
      ).to.be.revertedWithCustomError(template, "ZeroAddress");
    });

    it("cannot be initialised twice, by the factory or anyone", async function () {
      const { account, mockFactory, stranger, member } = await loadFixture(hostileFixture);
      await expect(
        mockFactory.reinitialize(account.target, stranger.address)
      ).to.be.revertedWithCustomError(account, "InvalidInitialization");
      for (const who of [stranger, member]) {
        await expect(
          account.connect(who).initialize(who.address)
        ).to.be.revertedWithCustomError(account, "InvalidInitialization");
        await expect(
          account.connect(who).initializeAndOpen(who.address, true, SIZE, MARGIN, RATE, MAX, { value: VALUE })
        ).to.be.revertedWithCustomError(account, "InvalidInitialization");
      }
      expect(await account.owner()).to.equal(member.address);
    });
  });

  describe("only the owner", function () {
    it("refuses a stranger, the admin and the factory's treasury on every function", async function () {
      const { account, stranger, admin, treasury } = await loadFixture(fixture);
      const calls = [
        (a) => a.requestOpen(true, SIZE, MARGIN, RATE, MAX, { value: VALUE }),
        (a) => a.requestClose(1, { value: PRICE }),
        (a) => a.addMargin(1, 1, { value: 1 }),
        (a) => a.removeMargin(1, 1),
        (a) => a.deposit({ value: 1 }),
        (a) => a.withdraw(1),
        (a) => a.poke(1),
        (a) => a.sweep(),
      ];
      for (const who of [stranger, admin, treasury]) {
        for (const call of calls) {
          await expect(call(account.connect(who))).to.be.revertedWithCustomError(account, "NotOwner");
        }
      }
    });

    it("has no other state-changing function", async function () {
      const { account } = await loadFixture(fixture);
      const writes = account.interface.fragments
        .filter((f) => f.type === "function" && !["view", "pure"].includes(f.stateMutability))
        .map((f) => f.name)
        .sort();
      expect(writes).to.deep.equal([
        "addMargin", "deposit", "initialize", "initializeAndOpen", "poke", "removeMargin", "requestClose",
        "requestOpen", "sweep", "withdraw",
      ]);
    });
  });

  describe("requestOpen: the fee", function () {
    it("takes the rate on the notional HashPerp uses, and forwards the rest", async function () {
      const { account, perp, member, treasury } = await loadFixture(fixture);
      expect(NOTIONAL).to.equal(await perp.notionalOf(SIZE));
      expect(NOTIONAL * 10n ** 18n).to.not.equal(SIZE * INDEX); // the case does need rounding
      const extra = ETH("0.05");
      const tx = open(account, member, { value: VALUE + extra });
      await expect(tx)
        .to.emit(account, "OpenRequested")
        .withArgs(1n, true, SIZE, MARGIN, NOTIONAL, RATE, FEE, treasury.address);
      await expect(tx).to.changeEtherBalances(
        [member, treasury, perp, account],
        [-(VALUE + extra), FEE, VALUE + extra - FEE, 0n]
      );
      expect(await account.balance()).to.equal(extra);
      expect((await perp.positions(1)).owner).to.equal(account.target);
    });

    it("rounds the fee down and the notional up", async function () {
      const { account, perp, member, treasury } = await loadFixture(fixture);
      await perp.setIndex(199n);
      // notional = ceil(1.99) = 2 wei for a size of 0.01; 1% of that rounds to nothing.
      await expect(open(account, member, { size: ETH("0.01") }))
        .to.emit(account, "OpenRequested")
        .withArgs(1n, true, ETH("0.01"), MARGIN, 2n, RATE, 0n, treasury.address);
      // notional 199 → 1.99 → 1 wei.
      await expect(open(account, member, { size: ETH("1") })).to.changeEtherBalance(treasury, 1n);
    });

    it("takes nothing at a zero rate, and reports the notional", async function () {
      const { account, member, treasury, admin, feeRouter } = await loadFixture(fixture);
      await feeRouter.connect(admin).setFeeBps(SERVICE, 0);
      const tx = open(account, member, { maxFeeBps: 0, value: MARGIN + PRICE });
      await expect(tx)
        .to.emit(account, "OpenRequested")
        .withArgs(1n, true, SIZE, MARGIN, NOTIONAL, 0, 0n, ethers.ZeroAddress);
      await expect(tx).to.changeEtherBalance(treasury, 0n);
      expect(await account.balance()).to.equal(0n);
    });

    it("does not call the treasury at a zero rate", async function () {
      const { account, member, mockFactory } = await loadFixture(hostileFixture);
      const rejecting = await deploy("MockHashPerpActor");
      await rejecting.setMode(OnReceive.Reject);
      await mockFactory.setTerms(0, rejecting.target);
      await expect(open(account, member, { value: MARGIN + PRICE })).to.emit(account, "OpenRequested");
    });

    it("takes nothing with no treasury, whatever the rate and the consent", async function () {
      const { account, member, mockFactory } = await loadFixture(hostileFixture);
      await mockFactory.setTerms(RATE, ethers.ZeroAddress);
      await expect(open(account, member, { maxFeeBps: 0, value: MARGIN + PRICE }))
        .to.emit(account, "OpenRequested")
        .withArgs(1n, true, SIZE, MARGIN, NOTIONAL, 0, 0n, ethers.ZeroAddress);
    });

    it("refuses a rate above the one the member was shown", async function () {
      const { account, member } = await loadFixture(fixture);
      await expect(open(account, member, { maxFeeBps: RATE - 1 })).to.be.revertedWithCustomError(account, "FeeAboveQuoted");
      await expect(open(account, member, { maxFeeBps: RATE })).to.emit(account, "OpenRequested");
    });

    it("refuses a fee above the member's maximum by one wei, and accepts exactly the maximum", async function () {
      const { account, member, treasury } = await loadFixture(fixture);
      await expect(open(account, member, { maxFee: FEE - 1n }))
        .to.be.revertedWithCustomError(account, "FeeAboveMaximum")
        .withArgs(FEE, FEE - 1n);
      await expect(open(account, member, { maxFee: FEE })).to.changeEtherBalance(treasury, FEE);
    });

    it("does not make up a fee that grew with the index from the balance on HashPerp", async function () {
      const { account, perp, member, treasury } = await loadFixture(fixture);
      const saved = ETH("5");
      await account.connect(member).deposit({ value: saved });
      await perp.setIndex(INDEX * 2n); // between the quote and the block that includes it
      const grown = feeOf(SIZE, INDEX * 2n, RATE);
      expect(grown).to.be.greaterThan(FEE);
      // The rate is the one quoted and the value and balance cover everything: only `maxFee` holds.
      const before = await ethers.provider.getBalance(treasury.address);
      await expect(open(account, member, { maxFee: FEE }))
        .to.be.revertedWithCustomError(account, "FeeAboveMaximum")
        .withArgs(grown, FEE);
      expect(await account.balance()).to.equal(saved);
      expect(await ethers.provider.getBalance(treasury.address)).to.equal(before);
    });

    it("ignores the maximum when no fee applies", async function () {
      const { account, member, treasury, mockFactory } = await loadFixture(hostileFixture);
      for (const [rate, payee] of [[0, treasury.address], [RATE, ethers.ZeroAddress]]) {
        await mockFactory.setTerms(rate, payee);
        await expect(open(account, member, { maxFee: 0n, value: MARGIN + PRICE })).to.emit(account, "OpenRequested");
      }
    });

    it("refuses a rate above the cap even with the member's consent, and accepts the cap", async function () {
      const { account, member, treasury, mockFactory } = await loadFixture(hostileFixture);
      for (const treasuryAddress of [treasury.address, ethers.ZeroAddress]) {
        await mockFactory.setTerms(251, treasuryAddress);
        await expect(
          open(account, member, { maxFeeBps: 65535, value: ETH("5") })
        ).to.be.revertedWithCustomError(account, "FeeAboveCap");
      }
      await mockFactory.setTerms(250, treasury.address);
      await expect(open(account, member, { maxFeeBps: 250, value: ETH("5") }))
        .to.changeEtherBalance(treasury, feeOf(SIZE, INDEX, 250));
    });

    it("refuses a rate above the cap from a FeeRouter that misreports itself", async function () {
      const { account, member, admin, factory, treasury } = await loadFixture(fixture);
      const lying = await deploy("MockLyingFeeRouter", treasury.address, 10_000, 10_000);
      await factory.connect(admin).setFeeRouter(lying.target);
      await expect(
        open(account, member, { maxFeeBps: 65535, value: ETH("5") })
      ).to.be.revertedWithCustomError(account, "FeeAboveCap");
    });

    it("needs the fee in msg.value, even when the balance could cover it", async function () {
      const { account, member } = await loadFixture(fixture);
      await account.connect(member).deposit({ value: ETH("5") });
      await expect(open(account, member, { value: FEE - 1n }))
        .to.be.revertedWithCustomError(account, "InsufficientValue")
        .withArgs(FEE - 1n, FEE);
      // Exactly the fee is enough: margin and request price come from the balance.
      await open(account, member, { value: FEE });
      expect(await account.balance()).to.equal(ETH("5") - MARGIN - PRICE);
    });

    it("bubbles HashPerp's refusal and charges nothing", async function () {
      const { account, perp, member, treasury } = await loadFixture(fixture);
      const before = await ethers.provider.getBalance(treasury.address);
      await expect(open(account, member, { value: VALUE - 1n }))
        .to.be.revertedWithCustomError(perp, "InsufficientBalance")
        .withArgs(MARGIN + PRICE - 1n, MARGIN + PRICE);
      expect(await ethers.provider.getBalance(treasury.address)).to.equal(before);
    });

    it("reverts whole when the treasury refuses coin, and works again once it is replaced", async function () {
      const { account, perp, member, admin, feeRouter, treasury } = await loadFixture(fixture);
      const rejecting = await deploy("MockHashPerpActor");
      await rejecting.setMode(OnReceive.Reject);
      await feeRouter.connect(admin).setTreasury(rejecting.target);
      await expect(open(account, member)).to.be.revertedWithCustomError(account, "TreasuryTransferFailed");
      expect(await perp.nextPositionId()).to.equal(1n);
      await feeRouter.connect(admin).setTreasury(treasury.address);
      await expect(open(account, member)).to.emit(account, "OpenRequested");
    });

    it("refuses to keep coin a treasury forces back", async function () {
      const { account, member, admin, feeRouter } = await loadFixture(fixture);
      const boomerang = await deploy("MockHashPerpActor");
      await boomerang.setMode(OnReceive.ForceBack);
      await feeRouter.connect(admin).setTreasury(boomerang.target);
      await expect(open(account, member)).to.be.revertedWithCustomError(account, "ResidualFunds");
    });
  });

  describe("initializeAndOpen", function () {
    it("follows the same fee rules", async function () {
      const { template, mockFactory, member, treasury, perp } = await loadFixture(hostileFixture);
      const create = (maxFeeBps, value, maxFee = FEE) =>
        mockFactory.createAndOpen(template.target, member.address, false, SIZE, MARGIN, maxFeeBps, maxFee, { value });
      await mockFactory.setTerms(RATE, treasury.address);
      await expect(create(RATE - 1, VALUE)).to.be.revertedWithCustomError(template, "FeeAboveQuoted");
      await expect(create(RATE, VALUE, FEE - 1n))
        .to.be.revertedWithCustomError(template, "FeeAboveMaximum")
        .withArgs(FEE, FEE - 1n);
      await expect(create(RATE, FEE - 1n)).to.be.revertedWithCustomError(template, "InsufficientValue");
      await expect(create(RATE, VALUE)).to.changeEtherBalances([treasury, perp], [FEE, VALUE - FEE]);
      const account = await ethers.getContractAt("HashPerpAccount", await mockFactory.lastAccount());
      expect(await account.owner()).to.equal(member.address);
      expect(await account.factory()).to.equal(mockFactory.target);
      const position = await perp.positions(1);
      expect(position.owner).to.equal(account.target);
      expect(position.isLong).to.equal(false);
    });

    it("cannot be re-initialised or re-entered by a treasury that is also the owner", async function () {
      const { template, mockFactory, actor, account: older } = await loadFixture(actorFixture);
      const create = () =>
        mockFactory.createAndOpen(template.target, actor.target, true, SIZE, MARGIN, RATE, MAX, { value: VALUE });

      // Target zero: the actor calls back whoever paid it, which is the account being created.
      await actor.setReenter(ethers.ZeroAddress, older.interface.encodeFunctionData("initialize", [actor.target]));
      await create();
      expect(await actor.reentries()).to.equal(1n);
      expect(await actor.reenterOk()).to.equal(false);
      expect(await actor.reenterResult()).to.equal(older.interface.getError("InvalidInitialization").selector);

      // The guard must hold during initialisation too.
      await actor.setReenter(ethers.ZeroAddress, older.interface.encodeFunctionData("sweep"));
      await create();
      expect(await actor.reentries()).to.equal(2n);
      expect(await actor.reenterOk()).to.equal(false);
      expect(await actor.reenterResult()).to.equal(await guardSelector());
    });
  });

  describe("positions and balance", function () {
    async function openFixture() {
      const base = await fixture();
      await open(base.account, base.member);
      return base;
    }

    it("closes, and the proceeds are the member's to withdraw", async function () {
      const { account, perp, member, stranger } = await loadFixture(openFixture);
      await expect(account.connect(member).requestClose(1, { value: PRICE })).to.changeEtherBalance(perp, PRICE);
      expect((await perp.positions(1)).closing).to.equal(true);
      const profit = ETH("0.2");
      await perp.connect(stranger).settleClose(1, { value: profit });
      expect(await account.balance()).to.equal(MARGIN + profit);
      const tx = account.connect(member).withdraw(MARGIN + profit);
      await expect(tx).to.changeEtherBalances([member, account, perp], [MARGIN + profit, 0n, -(MARGIN + profit)]);
      await expect(tx).to.emit(account, "Withdrawn").withArgs(member.address, MARGIN + profit);
    });

    it("adds and removes margin", async function () {
      const { account, perp, member } = await loadFixture(openFixture);
      await account.connect(member).addMargin(1, 70n, { value: 100n });
      expect((await perp.positions(1)).margin).to.equal(MARGIN + 70n);
      expect(await account.balance()).to.equal(30n);
      await account.connect(member).addMargin(1, 30n); // from the balance, no value
      expect(await account.balance()).to.equal(0n);
      await account.connect(member).removeMargin(1, 50n);
      expect((await perp.positions(1)).margin).to.equal(MARGIN + 50n);
      expect(await account.balance()).to.equal(50n);
    });

    it("deposits, and names a deposit of nothing", async function () {
      const { account, member } = await loadFixture(fixture);
      await account.connect(member).deposit({ value: 5n });
      expect(await account.balance()).to.equal(5n);
      await expect(account.connect(member).deposit()).to.be.revertedWithCustomError(account, "ZeroAmount");
    });

    it("returns what poke returned, and keeps the bounty in the member's balance", async function () {
      const { account, perp, member, stranger } = await loadFixture(fixture);
      await perp.connect(stranger).fundBounty({ value: 9n });
      expect([...(await account.connect(member).poke.staticCall(3))]).to.deep.equal([INDEX, 3n]);
      await account.connect(member).poke(3);
      expect(await account.balance()).to.equal(9n);
    });

    it("bubbles HashPerp's own errors", async function () {
      const { account, perp, member, stranger, factory } = await loadFixture(openFixture);
      const mine = account.connect(member);
      await expect(mine.requestClose(7)).to.be.revertedWithCustomError(perp, "UnknownPosition").withArgs(7n);
      await expect(mine.requestClose(1)).to.be.revertedWithCustomError(perp, "InsufficientBalance").withArgs(0n, PRICE);
      await expect(mine.withdraw(1)).to.be.revertedWithCustomError(perp, "InsufficientBalance").withArgs(0n, 1n);
      await expect(mine.withdraw(0)).to.be.revertedWithCustomError(perp, "ZeroAmount");
      // Another member's account cannot touch position 1.
      const theirs = (await accountFor(factory, stranger)).connect(stranger);
      await expect(theirs.requestClose(1, { value: PRICE })).to.be.revertedWithCustomError(perp, "NotPositionOwner");
      await expect(theirs.addMargin(1, 1, { value: 1 })).to.be.revertedWithCustomError(perp, "NotPositionOwner");
      await expect(theirs.removeMargin(1, 1)).to.be.revertedWithCustomError(perp, "NotPositionOwner");
    });
  });

  describe("coin in and out", function () {
    it("refuses coin from anyone but HashPerp", async function () {
      const { account, member, stranger } = await loadFixture(fixture);
      for (const who of [member, stranger]) {
        await expect(
          who.sendTransaction({ to: account.target, value: 1n })
        ).to.be.revertedWithCustomError(account, "UnexpectedNativeValue");
      }
    });

    it("is not blocked by forced coin, and sweeps it to the owner", async function () {
      const { account, perp, member } = await loadFixture(fixture);
      const Force = await ethers.getContractFactory("MockForceSend");
      await Force.deploy(account.target, { value: 77n });
      expect(await ethers.provider.getBalance(account.target)).to.equal(77n);

      await open(account, member);
      await account.connect(member).deposit({ value: 10n });
      await expect(account.connect(member).withdraw(10n)).to.changeEtherBalances([member, account], [10n, 0n]);
      expect(await ethers.provider.getBalance(account.target)).to.equal(77n);

      const tx = account.connect(member).sweep();
      await expect(tx).to.changeEtherBalances([member, account, perp], [77n, -77n, 0n]);
      await expect(tx).to.emit(account, "Swept").withArgs(member.address, 77n);
      await expect(account.connect(member).sweep()).to.be.revertedWithCustomError(account, "ZeroAmount");
    });

    it("does not pay an underpaid withdrawal out of forced coin", async function () {
      const { account, perp, member } = await loadFixture(fixture);
      await account.connect(member).deposit({ value: 10n });
      await setBalance(account.target, 100n);
      await perp.setUnderpayBy(1n);
      await expect(account.connect(member).withdraw(10n)).to.be.revertedWithCustomError(account, "ResidualFunds");
      expect(await account.balance()).to.equal(10n);
    });

    it("fails whole when the owner refuses coin, and pays once it accepts", async function () {
      const { account, actor, call } = await loadFixture(actorFixture);
      await call("deposit", [], 10n);
      await setBalance(account.target, 3n);
      await actor.setMode(OnReceive.Reject);
      await expect(call("withdraw", [10n])).to.be.revertedWithCustomError(account, "OwnerTransferFailed");
      await expect(call("sweep", [])).to.be.revertedWithCustomError(account, "OwnerTransferFailed");
      expect(await account.balance()).to.equal(10n);
      await actor.setMode(OnReceive.Accept);
      await expect(call("withdraw", [10n])).to.changeEtherBalance(actor, 10n);
    });

    it("refuses to keep coin an owner forces back", async function () {
      const { account, actor, call } = await loadFixture(actorFixture);
      await call("deposit", [], 10n);
      await actor.setMode(OnReceive.ForceBack);
      await expect(call("withdraw", [10n])).to.be.revertedWithCustomError(account, "ResidualFunds");
    });
  });

  describe("re-entry by an owner that is also the treasury", function () {
    it("is stopped on every function while a withdrawal is paying out", async function () {
      const { account, actor, call } = await loadFixture(actorFixture);
      await call("deposit", [], 1000n);
      const attempts = [
        ["withdraw", [10n]], ["sweep", []], ["poke", [1n]], ["requestClose", [1n]], ["addMargin", [1n, 1n]],
        ["removeMargin", [1n, 1n]], ["deposit", []], ["requestOpen", [true, SIZE, MARGIN, RATE, MAX]],
      ];
      for (const [i, [name, args]] of attempts.entries()) {
        await actor.setReenter(account.target, account.interface.encodeFunctionData(name, args));
        await call("withdraw", [10n]);
        expect(await actor.reentries(), name).to.equal(BigInt(i + 1));
        expect(await actor.reenterOk(), name).to.equal(false);
        expect(await actor.reenterResult(), name).to.equal(await guardSelector());
      }
      expect(await account.balance()).to.equal(1000n - 10n * BigInt(attempts.length));
    });

    it("is stopped while the fee is being paid", async function () {
      const { account, actor, call } = await loadFixture(actorFixture);
      await call("deposit", [], 1000n);
      await actor.setReenter(account.target, account.interface.encodeFunctionData("withdraw", [1000n]));
      await call("requestOpen", [true, SIZE, MARGIN, RATE, MAX], VALUE);
      expect(await actor.reentries()).to.equal(1n);
      expect(await actor.reenterOk()).to.equal(false);
      expect(await actor.reenterResult()).to.equal(await guardSelector());
      expect(await account.balance()).to.equal(1000n);
    });
  });

  describe("what the factory can stop", function () {
    /// Everything except opening, start to finish.
    async function exitsWork({ account, perp, member }) {
      const mine = account.connect(member);
      await mine.deposit({ value: ETH("1") });
      await mine.addMargin(1, 100n);
      await mine.removeMargin(1, 50n);
      await mine.poke(1);
      await mine.requestClose(1);
      await perp.settleClose(1);
      const all = await account.balance();
      expect(all).to.equal(ETH("1") - PRICE + MARGIN);
      await expect(mine.withdraw(all)).to.changeEtherBalance(member, all);
      await setBalance(account.target, 1n);
      await expect(mine.sweep()).to.changeEtherBalance(member, 1n);
    }

    it("a pause stops opening and ONLY opening", async function () {
      const ctx = await loadFixture(fixture);
      await open(ctx.account, ctx.member);
      await ctx.factory.connect(ctx.admin).pause();
      await expect(open(ctx.account, ctx.member)).to.be.revertedWithCustomError(ctx.factory, "EnforcedPause");
      await exitsWork(ctx);
      await ctx.factory.connect(ctx.admin).unpause();
      await expect(open(ctx.account, ctx.member)).to.emit(ctx.account, "OpenRequested");
    });

    it("a listed member cannot open and can still leave", async function () {
      const ctx = await loadFixture(fixture);
      await open(ctx.account, ctx.member);
      await ctx.guard.connect(ctx.admin).setDenied(ctx.member.address, true, "test");
      await expect(open(ctx.account, ctx.member))
        .to.be.revertedWithCustomError(ctx.guard, "SanctionedAddress")
        .withArgs(ctx.member.address);
      await exitsWork(ctx);
    });

    it("a broken FeeRouter stops opening and only opening", async function () {
      const ctx = await loadFixture(fixture);
      await open(ctx.account, ctx.member);
      const broken = await deploy("MockBrokenFeeRouter");
      await ctx.factory.connect(ctx.admin).setFeeRouter(broken.target);
      await expect(open(ctx.account, ctx.member)).to.be.revertedWithCustomError(broken, "RouterBroken");
      await exitsWork(ctx);
    });

    it("a factory that always reverts stops opening and only opening", async function () {
      const ctx = await loadFixture(hostileFixture);
      await open(ctx.account, ctx.member, { value: MARGIN + PRICE });
      await ctx.mockFactory.setBroken(true);
      await expect(open(ctx.account, ctx.member)).to.be.revertedWithCustomError(ctx.mockFactory, "FactoryBroken");
      await exitsWork(ctx);
    });
  });
});
