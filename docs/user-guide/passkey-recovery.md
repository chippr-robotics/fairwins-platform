# Recovering access to a passkey account

Your FairWins passkey account is **self-custodial**: only your registered
controllers (passkeys and any linked wallet) can move funds or change who
controls the account. FairWins holds nothing and can neither move your funds
nor restore access — by design (spec 041, FR-006/FR-021).

## The three recovery paths (no FairWins involvement in any of them)

1. **Synced passkey** — if your platform syncs passkeys (iCloud Keychain,
   Google Password Manager), sign in on any device in that ecosystem:
   *Connect Wallet → Passkey*. The platform picker offers your synced
   credential and you land in the same account — same address, funds,
   membership, history.
2. **Second passkey** — if you added another passkey (a second device or a
   hardware security key) under *Account → Devices & controllers*, sign in
   with it the same way. You can then remove the lost device's passkey — the
   removal is enforced on-chain, so the lost credential can sign nothing.
3. **Linked wallet** — if you linked an external wallet as a controller,
   connect that wallet normally; it can operate the account and register a
   replacement passkey.

## If you had none of the above

A single device-bound passkey with no sync, no second passkey, and no linked
wallet is unrecoverable when the device is lost — the app warns about exactly
this at account creation, first funding, and membership purchase, and keeps
warning until a second controller exists.

## After recovering

- Remove the lost device's passkey (*Devices & controllers → Remove*).
- Add a fresh backup controller so you're never one device away from loss.
- **Your encryption key does not follow your passkey.** It is saved only in
  the browser or app where you first set it up. It opens your Bitcoin wallet,
  your encrypted backup and your private wager terms. Moving to a new device
  recovers your account and the funds in it, but not those three. A new device
  tells you this; it does not create a second key unless you say it is your
  first time. Write the key down before you need it (next section).
- A passkey you add from a device that holds the key can use the key in that
  same browser.

## Write down your encryption key

1. On the device that opens your Bitcoin wallet, go to *Recovery → Encryption
   key phrase → Show my phrase* and confirm with your passkey.
2. Write the 28 words on paper, in order. FairWins does not keep a copy and
   cannot show them to you on a device that does not hold the key.

To use them, sign in to the **same account** on the new device, go to
*Recovery → Encryption key phrase → Restore from a phrase*, type the words and
confirm with your passkey. Your Bitcoin wallet, backup and private terms open
there from then on.

- Anyone with the words can take your Bitcoin. FairWins never asks for them.
- They are not a wallet seed phrase. Other wallets cannot open them, and a word
  list from another wallet does not work here.
- They do not restore the account or a lost passkey. That is what a second
  passkey or a linked wallet is for.
- If the new device already uses a different encryption key, that key stays in
  use and the restored one is saved beside it. The app cannot switch between
  them yet, so keep the words and the device they came from.
- Some passkeys cannot hold an encryption key. The app says so.
