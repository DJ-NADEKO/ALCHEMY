import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fingerprint, keyIdPattern } from "../lib/worker-signature.mjs";

try {
  const [operation, id, path] = process.argv.slice(2);
  if (
    !["generate", "public"].includes(operation) ||
    !keyIdPattern.test(id ?? "") ||
    !path
  )
    throw Error("Invalid arguments");
  if (operation === "generate") {
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), {
      flag: "wx",
      mode: 0o600,
    });
  }
  const privateKey = createPrivateKey(readFileSync(path));
  if (privateKey.asymmetricKeyType !== "ed25519")
    throw Error("Invalid key type");
  const key = createPublicKey(privateKey);
  console.log(
    JSON.stringify({
      id,
      publicKey: key.export({ type: "spki", format: "der" }).toString("base64"),
      fingerprint: fingerprint(key),
    }),
  );
} catch {
  console.error(
    "Usage: node scripts/worker-key.mjs generate|public KEY_ID PRIVATE_KEY_PATH. Check arguments, permissions and file existence.",
  );
  process.exitCode = 1;
}
