import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";

export const workerPath = "/api/worker/market";
export const keyIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const fingerprint = (key) =>
  sha256(key.export({ type: "spki", format: "der" }));
const message = (id, method, path, timestamp, nonce, body) =>
  Buffer.from(
    [
      "ALCHEMY-WORKER-V1",
      id,
      method,
      path,
      timestamp,
      nonce,
      sha256(body),
    ].join("\n"),
    "utf8",
  );

export function signer(id, pem, path = workerPath) {
  const key = createPrivateKey(pem);
  if (!keyIdPattern.test(id ?? "") || key.asymmetricKeyType !== "ed25519")
    throw Error("Invalid worker signing configuration");
  return (body, now = Date.now()) => {
    const timestamp = String(Math.floor(now / 1000));
    const nonce = randomBytes(16).toString("hex");
    return {
      "x-worker-key-id": id,
      "x-worker-timestamp": timestamp,
      "x-worker-nonce": nonce,
      "x-worker-signature": sign(
        null,
        message(id, "POST", path, timestamp, nonce, body),
        key,
      ).toString("base64url"),
    };
  };
}

export function verifyWorker(
  headers,
  method,
  path,
  body,
  registry,
  now = Date.now(),
) {
  const id = headers.get("x-worker-key-id") ?? "";
  const timestamp = headers.get("x-worker-timestamp") ?? "";
  const nonce = headers.get("x-worker-nonce") ?? "";
  const signature = headers.get("x-worker-signature") ?? "";
  if (
    !keyIdPattern.test(id) ||
    !/^\d{10}$/.test(timestamp) ||
    !/^[a-f0-9]{32}$/.test(nonce) ||
    !/^[A-Za-z0-9_-]{86}$/.test(signature)
  )
    return { error: "UNAUTHORIZED" };
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300)
    return { error: "SIGNATURE_EXPIRED" };
  try {
    const keys = JSON.parse(registry ?? "{}");
    if (!Object.hasOwn(keys, id) || typeof keys[id] !== "string")
      return { error: "UNAUTHORIZED" };
    const key = createPublicKey({
      key: Buffer.from(keys[id], "base64"),
      type: "spki",
      format: "der",
    });
    const bytes = Buffer.from(signature, "base64url");
    if (
      key.asymmetricKeyType !== "ed25519" ||
      bytes.toString("base64url") !== signature ||
      !verify(
        null,
        message(id, method, path, timestamp, nonce, body),
        key,
        bytes,
      )
    )
      return { error: "INVALID_SIGNATURE" };
    return { id, timestamp: Number(timestamp), nonce };
  } catch {
    return { error: "INVALID_SIGNATURE" };
  }
}
