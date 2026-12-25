const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { WAD, notionalOf, feeOf, deployStack, accountFor, eventsOf } = require("./helpers");
const HARNESS = require("./fixtures/HashPerpHarness.json");

// spec 124: HashPerpAccount and HashPerpAccountFactory in front of the REAL HashPerp v0.4.0, built
// by its own toolchain. The harness only makes difficulty settable.
describe("HashPerpAccount on the real HashPerp (integration)", function () {
  const RATE = 50; // 0.5%
  const NOTICE = 5n;
  const EXECUTION_BOUNTY = 10n ** 12n;
  const READING_BOUNTY = 10n ** 10n;
  // hash_perp test/helpers.js BASE_PARAMS, with bounties.
  const PARAMS = {
    eraLength: 5_000_000n,
    unitHashrate: 10n ** 9n,
    noticeBlocks: NOTICE,
    readingBlocks: 1n,
    windowReadings: 1n,
    minReadings: 1n,
    fundingIntervalBlocks: 100n,
    initialMarginRatio: (WAD * 150n) / 100n,
    maintenanceMarginRatio: (WAD * 85n) / 100n,
    closeoutMarginRatio: WAD / 4n,
    liquidationPenaltyRatio: (WAD * 5n) / 100n,
    premiumScale: WAD / 10n,
    fundingK: WAD / 8n,
    fundingCap: WAD / 100n,
    minNotional: 10n ** 15n,
    maxOpenInterest: 10n ** 30n,
    executionBounty: EXECUTION_BOUNTY,
    readingBounty: READING_BOUNTY,
  };
  const REQUEST_PRICE = EXECUTION_BOUNTY + READING_BOUNTY * (NOTICE + 1n);
  const SIZE = 10n * WAD + 3n; // not a round notional

  async function fixture() {
    const [admin, alice, bob, treasury, keeper] = await ethers.getSigners();
    const perp = await new ethers.ContractFactory(HARNESS.abi, HARNESS.bytecode, admin).deploy(PARAMS);
    await perp.waitForDeployment();
    const stack = await deployStack({
      admin, treasury: treasury.address, perpAddress: await perp.getAddress(), bps: RATE,
    });
    return { admin, alice, bob, treasury, keeper, perp, ...stack };
  }

  async function terms(perp) {
    const index = await perp.getIndex();
    const notional = notionalOf(SIZE, index);
    const margin = notional * 2n;
    const fee = feeOf(SIZE, index, RATE);
    return { index, notional, margin, fee, value: fee + margin + REQUEST_PRICE };
  }

  /// Alice long through createAccountAndOpen, Bob short through his own account, both active.
  async function matchedFixture() {
    const ctx = await fixture();
    const { factory, perp, alice, bob, keeper } = ctx;
    const t = await terms(perp);
    await factory.connect(alice).createAccountAndOpen(true, SIZE, t.margin, RATE, t.fee, { value: t.value });
    const a = await ethers.getContractAt("HashPerpAccount", await factory.accountOf(alice.address));
    const b = await accountFor(factory, bob);
    await b.connect(bob).requestOpen(false, SIZE, t.margin, RATE, t.fee, { value: t.value });
    await mine(NOTICE);
    await perp.connect(keeper).poke(2);
    return { ...ctx, a, b, t };
  }

  const paidFor = (perp, receipt, account) =>
    eventsOf(perp, receipt, "Credited")
      .filter((e) => e.args.account === account.target)
      .reduce((sum, e) => sum + e.args.amount, 0n);

  it("creates and opens through the factory: the fee is exact and the ACCOUNT owns the position", async function () {
    const { factory, perp, alice, treasury } = await loadFixture(fixture);
    const t = await terms(perp);
    expect(t.fee).to.be.greaterThan(0n);
    expect(SIZE * t.index % WAD).to.not.equal(0n); // rounding is in play

    const tx = await factory.connect(alice).createAccountAndOpen(true, SIZE, t.margin, RATE, t.fee, { value: t.value });
    const receipt = await tx.wait();
    const account = await ethers.getContractAt("HashPerpAccount", await factory.accountOf(alice.address));

    await expect(tx).to.changeEtherBalances(
      [alice, treasury, perp, account, factory],
      [-t.value, t.fee, t.value - t.fee, 0n, 0n]
    );
    const [event] = eventsOf(account, receipt, "OpenRequested");
    expect([...event.args]).to.deep.equal([
      1n, true, SIZE, t.margin, t.notional, BigInt(RATE), t.fee, treasury.address,
    ]);
    const position = await perp.getPosition(1);
    expect(position.owner).to.equal(account.target);
    expect(position.active).to.equal(false);
    expect(position.size).to.equal(SIZE);
    expect(position.margin).to.equal(t.margin);

    // Nothing but margin and the request's price left the account's credit.
    const credited = paidFor(perp, receipt, account);
    const spent = t.margin + EXECUTION_BOUNTY + (await perp.readingPot());
    expect(await account.balance()).to.equal(credited - spent);
  });

  it("carries a position from request to wallet", async function () {
    const { perp, alice, keeper, a, b, bob, t } = await loadFixture(matchedFixture);
    expect((await perp.getPosition(1)).active).to.equal(true);
    expect((await perp.getPosition(2)).active).to.equal(true);
    expect((await perp.getPosition(2)).owner).to.equal(b.target);

    // Margin in, with fresh coin, then out into the balance.
    const more = t.margin / 4n;
    await a.connect(alice).addMargin(1, more, { value: more });
    expect((await perp.getPosition(1)).margin).to.equal(t.margin + more);
    let before = await a.balance();
    let receipt = await (await a.connect(alice).removeMargin(1, more)).wait();
    expect((await perp.getPosition(1)).margin).to.equal(t.margin);
    expect(await a.balance()).to.equal(before + paidFor(perp, receipt, a));
    expect(paidFor(perp, receipt, a)).to.be.at.least(more);

    // Difficulty falls 10%, the index rises, the long gains.
    await perp.setDifficulty(1_800_000_000_000_000n);
    await a.connect(alice).requestClose(1, { value: REQUEST_PRICE });
    expect((await perp.getPosition(1)).closeFromBlock).to.not.equal(0n);
    await mine(NOTICE);

    before = await a.balance();
    receipt = await (await perp.connect(keeper).poke(5)).wait(); // a third party executes it
    const [closed] = eventsOf(perp, receipt, "PositionClosed");
    expect(closed.args.owner).to.equal(a.target);
    expect(closed.args.paid).to.be.greaterThan(t.margin); // it closed at a profit
    expect(await a.balance()).to.equal(before + closed.args.paid);

    // Taking a reading during `withdraw` may add a bounty to what is left behind, never to the payout.
    const all = await a.balance();
    const tx = await a.connect(alice).withdraw(all);
    await expect(tx).to.changeEtherBalances([alice, a, perp], [all, 0n, -all]);
    await expect(tx).to.emit(a, "Withdrawn").withArgs(alice.address, all);
    expect(await a.balance()).to.equal(paidFor(perp, await tx.wait(), a));
    expect(await b.owner()).to.equal(bob.address);
  });

  it("credits the bounties an account's calls earn to that member", async function () {
    const { perp, alice, bob, a, b } = await loadFixture(matchedFixture);
    await b.connect(bob).requestClose(2, { value: REQUEST_PRICE });
    await mine(NOTICE);
    const before = await a.balance();
    const receipt = await (await a.connect(alice).poke(5)).wait();
    const [executed] = eventsOf(perp, receipt, "RequestExecuted");
    expect([...executed.args]).to.deep.equal([2n, true, a.target]);
    const [reading] = eventsOf(perp, receipt, "DifficultyRead");
    expect(reading.args.reader).to.equal(a.target);
    expect(reading.args.paid).to.equal(READING_BOUNTY);
    const earned = EXECUTION_BOUNTY + READING_BOUNTY;
    expect(await a.balance()).to.equal(before + earned);
    const wallet = await ethers.provider.getBalance(alice.address);
    const w = await (await a.connect(alice).withdraw(before + earned)).wait();
    expect(await ethers.provider.getBalance(alice.address)).to.equal(wallet + before + earned - w.fee);
  });

  it("leaves another member's account alone throughout", async function () {
    const { perp, alice, bob, keeper, a, b, t } = await loadFixture(matchedFixture);
    const bobBalance = await b.balance();
    const bobPosition = await perp.getPosition(2);
    const aAs = a.connect(alice);

    await expect(aAs.requestClose(2, { value: REQUEST_PRICE })).to.be.revertedWithCustomError(perp, "NotPositionOwner");
    await expect(aAs.removeMargin(2, 1)).to.be.revertedWithCustomError(perp, "NotPositionOwner");
    await expect(b.connect(alice).withdraw(1)).to.be.revertedWithCustomError(b, "NotOwner");

    await aAs.addMargin(1, 1000n, { value: 1000n });
    await aAs.requestClose(1, { value: REQUEST_PRICE });
    await mine(NOTICE);
    await perp.connect(keeper).poke(5);
    await aAs.withdraw(await a.balance());

    expect(await b.balance()).to.equal(bobBalance);
    expect([...(await perp.getPosition(2))]).to.deep.equal([...bobPosition].map((v, i) =>
      i === 3 ? 0n : v // `listIndex` moves when another position leaves the list
    ));
    // And Bob still leaves on his own terms, with nobody on the other side.
    await b.connect(bob).requestClose(2, { value: REQUEST_PRICE });
    await mine(NOTICE);
    await perp.connect(keeper).poke(5);
    expect(await b.balance()).to.be.at.least(bobBalance + (t.margin * 99n) / 100n);
  });

  it("closes and withdraws while the platform is paused", async function () {
    const { factory, admin, perp, alice, keeper, a, t } = await loadFixture(matchedFixture);
    await factory.connect(admin).pause();
    await expect(
      a.connect(alice).requestOpen(true, SIZE, t.margin, RATE, t.fee, { value: t.value })
    ).to.be.revertedWithCustomError(factory, "EnforcedPause");
    await a.connect(alice).requestClose(1, { value: REQUEST_PRICE });
    await mine(NOTICE);
    await perp.connect(keeper).poke(5);
    const all = await a.balance();
    await expect(a.connect(alice).withdraw(all)).to.changeEtherBalance(alice, all);
  });

  it("holds the member's maximum when difficulty moves the index after the quote", async function () {
    const { perp, alice, treasury, a, t } = await loadFixture(matchedFixture);
    // Spare coin on the market, enough to hide a larger fee.
    await a.connect(alice).deposit({ value: t.value });
    const quote = await terms(perp);
    await perp.setDifficulty(1_800_000_000_000_000n);
    const moved = await terms(perp);
    expect(moved.fee).to.be.greaterThan(quote.fee);
    const open = (maxFee) =>
      a.connect(alice).requestOpen(true, SIZE, quote.margin, RATE, maxFee, { value: quote.value });

    const before = await a.balance();
    await expect(open(quote.fee))
      .to.be.revertedWithCustomError(a, "FeeAboveMaximum")
      .withArgs(moved.fee, quote.fee);
    expect(await a.balance()).to.equal(before);
    await expect(open(moved.fee - 1n)).to.be.revertedWithCustomError(a, "FeeAboveMaximum");
    await expect(open(moved.fee)).to.changeEtherBalance(treasury, moved.fee);
  });

  it("bubbles the market's own refusals through createAccountAndOpen and charges nothing", async function () {
    const { factory, perp, alice, treasury } = await loadFixture(fixture);
    const t = await terms(perp);
    const tooThin = t.notional; // 100%, below the 150% initial margin
    const before = await ethers.provider.getBalance(treasury.address);
    await expect(
      factory.connect(alice).createAccountAndOpen(true, SIZE, tooThin, RATE, t.fee, { value: t.value })
    ).to.be.revertedWithCustomError(perp, "InsufficientMargin");
    expect(await ethers.provider.getBalance(treasury.address)).to.equal(before);
    expect(await factory.accountOf(alice.address)).to.equal(ethers.ZeroAddress);
  });
});
