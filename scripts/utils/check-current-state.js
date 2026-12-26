const { ethers } = require('hardhat');
const { num, isFrameTx, rawReceipt, describeStatus, describeFrames, scanRecentBlocks } = require('./raw-chain-reads');

async function main() {
  const USDC = '0xDE093684c796204224BC081f937aa059D903c52a';
  const TESTER1 = '0xB8594B2d60261C89E49B9D64C7165B2f33fFB90E';
  const FRIEND_FACTORY = '0x8cFE477e267bB36925047df8A6E30348f82b0085';

  const usc = new ethers.Contract(USDC, [
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
  ], ethers.provider);

  console.log('=== Current State Check ===');
  console.log('Block:', await ethers.provider.getBlockNumber());
  
  const balance = await usc.balanceOf(TESTER1);
  console.log('\nTester1 USDC balance:', balance.toString(), '(', ethers.formatUnits(balance, 6), 'USDC)');
  
  const allowance = await usc.allowance(TESTER1, FRIEND_FACTORY);
  console.log('Tester1 allowance to factory:', allowance.toString(), '(', ethers.formatUnits(allowance, 6), 'USDC)');

  // Check Tester1 transaction history for recent acceptMarket calls
  console.log('\n=== Checking Recent Transactions from Tester1 ===');
  const block = await ethers.provider.getBlockNumber();
  
  // Look at last few blocks for transactions from Tester1 to the factory
  const unreadReceipts = [];
  const { unread } = await scanRecentBlocks(ethers.provider, {
    head: block,
    count: 20,
    visit: async (tx, i) => {
      if (tx.from?.toLowerCase() !== TESTER1.toLowerCase()) return;
      // A frame transaction has no `to`: whether it called the factory is in its frames.
      const targets = isFrameTx(tx) ? (tx.frames ?? []).map((f) => f.target) : [tx.to];
      if (!targets.some((to) => to?.toLowerCase() === FRIEND_FACTORY.toLowerCase())) return;
      console.log('\nBlock', i, '- TX:', tx.hash);
      let receipt = null;
      try {
        receipt = await rawReceipt(ethers.provider, tx.hash);
      } catch {
        receipt = null;
      }
      if (!receipt) {
        unreadReceipts.push(tx.hash);
        console.log('  Receipt could not be read');
        return;
      }
      console.log('  Status:', describeStatus(receipt));
      if (isFrameTx(receipt)) {
        for (const line of describeFrames(receipt, tx)) console.log('  ' + line);
      }
      console.log('  Gas used:', String(num(receipt.gasUsed) ?? 'unknown'));
    },
  });
  if (unread.length > 0 || unreadReceipts.length > 0) {
    console.log('\nINCOMPLETE: this list may be missing transactions.');
    if (unread.length > 0) console.log('  Blocks that could not be read:', unread.join(', '));
    if (unreadReceipts.length > 0) console.log('  Receipts that could not be read:', unreadReceipts.join(', '));
  }

  // Check market acceptance status
  const friendFactory = await ethers.getContractAt('FriendGroupMarketFactory', FRIEND_FACTORY);
  const acceptance = await friendFactory.marketAcceptances(0, TESTER1);
  console.log('\n=== Market 0 Acceptance Status ===');
  console.log('Tester1 hasAccepted:', acceptance.hasAccepted);
  console.log('Tester1 stakedAmount:', acceptance.stakedAmount.toString());

  // Run simulation at current block
  console.log('\n=== Current Block Simulation ===');
  try {
    const calldata = friendFactory.interface.encodeFunctionData('acceptMarket', [0]);
    const result = await ethers.provider.call({
      to: FRIEND_FACTORY,
      from: TESTER1,
      data: calldata
    });
    console.log('Simulation succeeds!');
  } catch (e) {
    console.log('Simulation fails:', e.message.slice(0, 200));
  }
}

main().catch(console.error);
