const { expect } = require("chai");
const { ethers } = require("hardhat");

// Drives the Medusa harness (contracts/test/HashPerpAccountFuzzTest.sol) with a seeded random
// sequence, so a broken harness or a property that no longer holds is caught before the scheduled
// Medusa run. It is a smoke test and not a substitute for Medusa: no coverage guidance, one sender.
describe("HashPerpAccountFuzzTest harness", function () {
  it("holds every property over a seeded sequence that reaches every branch it reports on", async function () {
    this.timeout(300_000);
    const h = await ethers.deployContract("HashPerpAccountFuzzTest", [], { value: ethers.parseEther("5000") });
    const properties = h.interface.fragments.filter((f) => f.type === "function" && f.name.startsWith("property_"));
    expect(properties.length).to.equal(6);

    let state = 0x9e3779b9;
    const rand = () => {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      return state >>> 0;
    };
    // Up to 10 coin: the harness here is funded by the constructor, not by a cheatcode.
    const coin = () => (BigInt(rand()) * 10n ** 19n) >> 32n;
    const steps = [
      () => h.setFeeBps(rand() % 501),
      () => h.useLyingFeeRouter(rand() % 600),
      () => h.useHonestFeeRouter(),
      () => h.togglePause(rand() % 4 === 0),
      () => h.setMarket(BigInt(rand()) * 10n ** 6n, BigInt(rand())),
      () => h.open(rand() % 2 === 0, coin() * 100n, coin() / 10n, coin(), rand() % 400, coin() / 100n),
      () => h.open(rand() % 2 === 0, coin() * 100n, coin() / 10n, coin(), 250, 10n ** 27n),
      () => h.deposit(coin()),
      () => h.requestClose(rand() % 12, coin() / 100n),
      () => h.settle(rand() % 12),
      () => h.addMargin(rand() % 12, coin() / 100n),
      () => h.removeMargin(rand() % 12, coin() / 100n),
      () => h.withdraw(coin()),
      () => h.strangerCalls(rand() % 9, rand() % 12, coin() / 100n, rand() % 400),
    ];
    for (let i = 0; i < 600; i++) {
      await steps[rand() % steps.length]();
      if (i % 20 === 0 || i === 599) {
        for (const p of properties) expect(await h[p.name](), `${p.name} after step ${i}`).to.equal(true);
      }
    }
    // A sequence in which nothing succeeded would prove nothing.
    expect(await h.opensSucceeded()).to.be.greaterThan(10n);
    expect(await h.feesCharged()).to.be.greaterThan(5n);
    expect(await h.maximumRefusals()).to.be.greaterThan(0n);
    expect(await h.withdrawalsSucceeded()).to.be.greaterThan(10n);
  });
});
