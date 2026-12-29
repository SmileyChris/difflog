---
icon: lucide/key-round
---

# Stronger Password Protection (Plan)

**Status: not started.** This changes how every synced profile is encrypted, so it needs its own release. Nothing here is in the code yet.

## What's wrong now

One password does two jobs: it logs in to sync, and it encrypts the data. Two things follow.

1. **The server could work out the password.** To log in, the browser sends `SHA-256(salt + password)`. The stored copy is protected by PBKDF2, but the value sent is not, and SHA-256 can be guessed billions of times a second. Anyone who controls the server, or can read its traffic, could guess a weak password from it and then decrypt the data. So "we store only encrypted data" is true, but "we could never read it" is not.
2. **The key derivation is dated.** The encryption key uses 100,000 rounds of PBKDF2-SHA-256. The [OWASP recommendation](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) is 600,000.

Until this is done, a long password is the protection. New passwords need at least 12 characters; older ones are unaffected.

## The change

```
master   = PBKDF2-SHA-256(password, salt, 600,000 rounds)     slow, once per unlock
auth key = HKDF(master, "difflog auth v3")                    sent to the server to log in
wrap key = HKDF(master, "difflog wrap v3")                    never leaves the device
data key = 32 random bytes                                    encrypts everything
```

- The server stores a hash of the auth key, and the data key encrypted with the wrap key. Neither helps to guess the password faster than 600,000 rounds a try, and the auth key reveals nothing about the wrap key.
- Changing the password only re-encrypts the data key. Today it re-encrypts and re-uploads every item.
- PBKDF2 stays because Web Crypto has it in browsers and in the CLI. Argon2 would be stronger against GPUs, but means shipping WebAssembly. The version number leaves room to switch.

## Moving existing profiles

Only the user's device has the password, so each profile has to move when someone next enters it.

1. Add `kdf_version` (default 2) and `wrapped_key` columns to `profiles`. Return the version from `GET /api/share/{id}`, which clients already read before logging in.
2. Release a CLI and web app that can **read** both versions and still write version 2.
3. Give people time to update their CLIs.
4. Release a web app that upgrades a profile after a successful sync. In one transaction it checks the old login, replaces every row with a version encrypted by the data key, and stores the new auth hash. This is the same shape as today's password change, including the `base` check that refuses it if another device synced in between.
5. Answer old clients that use an upgraded profile with "Update difflog to sync this profile", and don't count it as a failed password.

## Before starting

- **A way back.** An upgrade can't be undone without the password. Keep the old rows for a while, or export a backup file first?
- **Slow phones.** Measure 600,000 rounds on an old phone. It happens once per session.
- **Remembered passwords.** Storing the master key instead would hide the password itself, which people may have used elsewhere.
