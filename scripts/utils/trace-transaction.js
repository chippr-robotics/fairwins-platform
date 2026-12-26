const { ethers } = require('hardhat');
const { num, isFrameTx, rawReceipt, rawTransaction, describeStatus, describeFrames } = require('./raw-chain-reads');

async function main() {
  // Latest failed transaction
  const txHash = '0x56a341c01db2f886035fbd1b78921518598df14ab35b8da3c4f492cdba331a4d';
  
  console.log('Analyzing transaction:', txHash);
  
  // Get transaction receipt (raw: ethers cannot format every transaction type)
  const receipt = await rawReceipt(ethers.provider, txHash);
  if (!receipt) throw new Error('No receipt for this transaction: it is not mined, or the node does not know it.');
  console.log('\n--- Receipt ---');
  console.log('Status:', describeStatus(receipt));
  console.log('Gas used:', String(num(receipt.gasUsed) ?? 'unknown'));
  console.log('Block:', String(num(receipt.blockNumber) ?? 'unknown'));
  console.log('Logs:', receipt.logs?.length ?? 'unknown');

  // Get transaction details
  const tx = await rawTransaction(ethers.provider, txHash);
  if (!tx) throw new Error('The node returned a receipt but not the transaction.');
  console.log('\n--- Transaction ---');
  console.log('From:', tx.from);
  if (isFrameTx(receipt) || isFrameTx(tx)) {
    // A frame transaction has no to, data, value or gas limit of its own, so there is nothing to replay.
    console.log('Type: 6 (frame transaction)');
    console.log('Payer:', receipt.payer ?? 'unknown');
    for (const line of describeFrames(receipt, tx)) console.log(line);
    return;
  }
  console.log('To:', tx.to);
  console.log('Data:', tx.input);
  console.log('Data length:', tx.input?.length || 0);
  console.log('Value:', String(num(tx.value) ?? 'unknown'));
  console.log('Gas limit:', String(num(tx.gas) ?? 'unknown'));

  // Decode the function call
  if (tx.input && tx.input.length > 10) {
    const selector = tx.input.slice(0, 10);
    console.log('\nFunction selector:', selector);
    
    // acceptMarket(uint256) selector should be keccak256("acceptMarket(uint256)").slice(0,10)
    const expectedSelector = ethers.id("acceptMarket(uint256)").slice(0, 10);
    console.log('Expected acceptMarket selector:', expectedSelector);
    console.log('Match:', selector === expectedSelector);
  }

  // Try to simulate at that block
  console.log('\n--- Replay at block ---');
  try {
    const result = await ethers.provider.call(
      {
        to: tx.to,
        from: tx.from,
        data: tx.input,
        value: num(tx.value),
        gasLimit: num(tx.gas)
      },
      Number(receipt.blockNumber) - 1
    );
    console.log('Simulation at block-1 result:', result);
  } catch (e) {
    console.log('Simulation failed:', e.message.slice(0, 200));
    if (e.data) {
      console.log('Error data:', e.data);
    }
  }
}

main().catch(console.error);
