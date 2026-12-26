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
*Recovery → Encryption key phrase → Restore from a phrase*, and type
the words. Before saving anything, FairWins compares the key with the one
registered for your account and with your current backup, and tells you what
matched, what did not, and what it could not check. You then decide, and
confirm with your passkey. It cannot check your Bitcoin wallet, so compare its
addresses with ones you know.

If something did not match, your account has also used another encryption key.
The one you typed can still open an older Bitcoin wallet, but not what the other
key locked.

- Anyone with the words can take your Bitcoin. FairWins never asks for them.
- They are not a wallet seed phrase. Other wallets cannot open them, and a word
  list from another wallet does not work here.
- They do not restore the account or a lost passkey. That is what a second
  passkey or a linked wallet is for.
- If the new device already uses a different encryption key, that key stays in
  use and the restored one is saved beside it. You can switch between them (next
  section).
- Before you remove a passkey, read the warning. Two passkeys in one browser can
  hold different encryption keys, and removing one can lose the only copy. The
  warning can also appear for a key saved by an older version of FairWins, until
  its passkey has opened it here once.
- Some passkeys cannot hold an encryption key. The app says so.

## Switch between saved encryption keys

If one passkey has more than one encryption key in this browser, *Recovery →
Encryption key phrase* lists them under **Keys saved in this browser**. Each has
a short name, such as *Key 3f2a 91bc*.

1. Write down the key in use first (*Show my phrase*).
2. Choose **Switch** beside the other key and confirm with your passkey.
   FairWins compares both keys with your registered key and your backup, and
   shows the results side by side. Nothing has changed yet.
3. Choose **Switch to this key**, or cancel.

After a switch:

- **Bitcoin:** your wallet closes. Unlock it again to open the other key's wallet.
  Until then your portfolio says that Bitcoin is not shown. Bitcoin in the first
  wallet stays there. Switch back to use it.
- **Private terms and saved codes:** new ones you lock use the key now in use.
  Older ones still open while both keys are saved in this browser.
- **Backup:** new backups use the key now in use. It cannot replace a backup it
  does not open. If you restore a backup locked with the other key, FairWins
  tells you first and asks whether to go on.
- **A switch does not change your registered key**, and it sends nothing to a
  network. Other members keep locking terms with the registered key. If another
  network has no key for you yet, FairWins asks before it registers a different one.
- **Other open FairWins tabs** in this browser close their Bitcoin wallet and ask
  for your passkey again.

If a Bitcoin send from this browser has not confirmed, or FairWins cannot check
it, FairWins warns you first. The send can still go through. You will not see it
while the other key is in use, so do not send it again. You can wait, or choose
**Switch anyway**. FairWins only knows about sends made in this browser.

A switch affects only this browser and the passkey you are signed in with. If
your passkey can no longer open a saved key, FairWins keeps it but cannot switch
to it. Restore that key from its phrase instead.
