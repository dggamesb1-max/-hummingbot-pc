"use strict";

const crypto = require("crypto");

/**
 * Python-cryptography compatible Fernet (url-safe base64 key).
 * Used so bak enrich can decrypt CEX keys the same way as SaaS.
 */

function parseKey(keyB64) {
  const key = Buffer.from(String(keyB64 || "").trim(), "base64");
  if (key.length !== 32) {
    throw new Error("CUSTODY_FERNET_KEY 无效");
  }
  return {
    signingKey: key.subarray(0, 16),
    encryptionKey: key.subarray(16, 32),
  };
}

function encryptText(keyB64, plain) {
  const { signingKey, encryptionKey } = parseKey(keyB64);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-128-cbc", encryptionKey, iv);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(String(plain), "utf8")),
    cipher.final(),
  ]);
  const version = Buffer.from([0x80]);
  const ts = Buffer.alloc(8);
  ts.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 0);
  const body = Buffer.concat([version, ts, iv, ciphertext]);
  const hmac = crypto.createHmac("sha256", signingKey).update(body).digest();
  return Buffer.concat([body, hmac]).toString("base64url");
}

function decryptText(keyB64, token) {
  const { signingKey, encryptionKey } = parseKey(keyB64);
  const raw = Buffer.from(String(token), "base64url");
  if (raw.length < 1 + 8 + 16 + 16 + 32) {
    throw new Error("Fernet token too short");
  }
  const body = raw.subarray(0, raw.length - 32);
  const mac = raw.subarray(raw.length - 32);
  const expect = crypto.createHmac("sha256", signingKey).update(body).digest();
  if (!crypto.timingSafeEqual(mac, expect)) {
    throw new Error("Fernet HMAC mismatch");
  }
  if (body[0] !== 0x80) throw new Error("Fernet version mismatch");
  const iv = body.subarray(9, 25);
  const ciphertext = body.subarray(25);
  const decipher = crypto.createDecipheriv("aes-128-cbc", encryptionKey, iv);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

module.exports = { encryptText, decryptText };
