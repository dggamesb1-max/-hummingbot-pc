"use strict";

const crypto = require("crypto");
const { Wallet } = require("ethers");

/**
 * Generate local custody wallets (P1: EVM full; Solana ed25519 stub address).
 */
function generateEvmWallet() {
  const w = Wallet.createRandom();
  return {
    address: w.address,
    privateKey: w.privateKey,
    walletKind: "evm",
  };
}

/**
 * Minimal Solana keypair (ed25519) without heavy deps:
 * address is base58 of public key — uses a tiny base58 encoder.
 */
function generateSolWallet() {
  // Use tweetnacl-compatible raw: Node crypto Ed25519
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pub = publicKey.export({ type: "spki", format: "der" });
  // SPKI ed25519 pubkey raw is last 32 bytes
  const pubRaw = pub.subarray(pub.length - 32);
  const priv = privateKey.export({ type: "pkcs8", format: "der" });
  const privRaw = priv.subarray(priv.length - 32);
  const secretKey = Buffer.concat([privRaw, pubRaw]); // 64-byte secret like solana
  return {
    address: base58Encode(pubRaw),
    privateKey: base58Encode(secretKey),
    walletKind: "solana",
  };
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(buffer) {
  const bytes = Buffer.from(buffer);
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < zeros; i++) out += "1";
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out;
}

module.exports = { generateEvmWallet, generateSolWallet };
