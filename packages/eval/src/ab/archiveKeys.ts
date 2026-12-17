import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Trust is configured by the operator, never by a capture. Verification
// must not silently provision a new identity on a different machine.
function localKey(create: boolean) {
  const dir = join(homedir(), ".gladlog", "keys");
  const path = join(dir, "decision-v2.pem");
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (!create) throw Error("Missing decision archive verification key. 请配置可信公钥。");
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = mkdtempSync(join(dir, ".decision-"));
  try {
    const file = join(tmp, "key");
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    // Concurrent first captures use the same winner; never replace a key.
    try {
      linkSync(file, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return readFileSync(path);
}

function checked(key: KeyObject) {
  if (key.asymmetricKeyType !== "ed25519") throw Error("Expected Ed25519 decision archive key");
  return key;
}

let testKey: KeyObject | undefined;
function privateKey(create: boolean) {
  const path = process.env.GLADLOG_ARCHIVE_SIGNING_KEY;
  if (path) return checked(createPrivateKey(readFileSync(path)));
  if (process.env.GLADLOG_ARCHIVE_VERIFY_KEY) throw Error("Verify-only decision archive configuration");
  if (process.env.VITEST) return testKey ??= generateKeyPairSync("ed25519").privateKey;
  return checked(createPrivateKey(localKey(create)));
}

function derivePublicKey(key: KeyObject) {
  return createPublicKey(key.export({ type: "pkcs8", format: "pem" }));
}

function configuredPublicKey() {
  const path = process.env.GLADLOG_ARCHIVE_VERIFY_KEY;
  return path ? checked(createPublicKey(readFileSync(path))) : undefined;
}

export function signingKey() {
  const key = privateKey(true);
  const expected = configuredPublicKey();
  if (expected && !expected.equals(derivePublicKey(key))) throw Error("Conflicting decision archive keys");
  return key;
}

export function verificationKey() {
  return configuredPublicKey() ?? derivePublicKey(privateKey(false));
}
