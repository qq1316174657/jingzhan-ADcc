#!/usr/bin/env node
/* 镜站站型包签包工具（Phase2 官方验签）。
 *
 * 私钥仓外：本工具绝不把私钥写进工程包/仓库。生成与签名都要求显式
 * 仓外路径；默认拒绝把私钥写到当前工作目录内。
 *
 * 用法：
 *   node scripts/sign-stationpack.mjs --genkey /安全/仓外/sp-official-1.pem
 *   node scripts/sign-stationpack.mjs --key /仓外/sp-official-1.pem \
 *        --pack pack.json --key-id official-1 --out envelope.json
 *   node scripts/sign-stationpack.mjs --key /仓外/sp-official-1.pem --pubkey
 *   node scripts/sign-stationpack.mjs --key /仓外/key.pem --index index.json \
 *        --key-id official-1 --out index-envelope.json
 *   node scripts/sign-stationpack.mjs --verify envelope.json --pubkey-hex <64hex>
 *
 * 信封 {pack, sig, keyId}；签名内容 = "jingzhan-stationpack-v1\n" +
 * 规范化 JSON（键排序递归），与 Rust stationpack.rs / JS spCanonicalJson
 * 同口径。索引信封 {index:{seq,packs}, sig, keyId}，域
 * "jingzhan-stationpack-index-v1\n"，seq 必须递增（防回滚在验签侧）。
 * 公钥 hex 填入 rust-core/src/stationpack.rs SP_OFFICIAL_KEYS 双槽。
 */
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';

export const SP_DOMAIN = 'jingzhan-stationpack-v1\n';
export const SP_INDEX_DOMAIN = 'jingzhan-stationpack-index-v1\n';

export function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function signPack(pack, privateKeyPem, keyId) {
  const key = createPrivateKey(privateKeyPem);
  const msg = Buffer.from(SP_DOMAIN + canonicalJson(pack), 'utf8');
  const sig = sign(null, msg, key);
  return { pack, sig: sig.toString('base64'), keyId };
}

export function signIndex(index, privateKeyPem, keyId) {
  if (!index || !Number.isInteger(index.seq) || index.seq < 1 || !Array.isArray(index.packs)) {
    throw new Error('索引须 {seq: 正整数, packs: []}');
  }
  const key = createPrivateKey(privateKeyPem);
  const msg = Buffer.from(SP_INDEX_DOMAIN + canonicalJson(index), 'utf8');
  const sig = sign(null, msg, key);
  return { index, sig: sig.toString('base64'), keyId };
}

export function publicKeyHex(privateKeyPem) {
  const pub = createPublicKey(createPrivateKey(privateKeyPem));
  const der = pub.export({ type: 'spki', format: 'der' });
  // Ed25519 SPKI DER 末 32 字节为公钥
  return der.subarray(der.length - 32).toString('hex');
}

export function verifyEnvelope(envelope, pubkeyHex) {
  if (!envelope || typeof envelope !== 'object' || !envelope.pack || !envelope.sig) return false;
  const der = Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'),
    Buffer.from(pubkeyHex, 'hex'),
  ]);
  const pub = createPublicKey({ key: der, format: 'der', type: 'spki' });
  const msg = Buffer.from(SP_DOMAIN + canonicalJson(envelope.pack), 'utf8');
  return verify(null, msg, pub, Buffer.from(envelope.sig, 'base64'));
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

function assertOutsideRepo(path) {
  const abs = resolve(path);
  const rel = relative(process.cwd(), abs);
  if (rel && !rel.startsWith('..')) {
    throw new Error('私钥路径在当前工作目录内，拒绝：请放到仓外安全位置（如加密盘/密码管理器导出目录）');
  }
  return abs;
}

function main() {
  const genkey = arg('--genkey');
  if (genkey) {
    const out = assertOutsideRepo(genkey);
    if (existsSync(out)) throw new Error('私钥文件已存在，拒绝覆盖：' + out);
    const { privateKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(out, pem, { mode: 0o600 });
    console.log('私钥已写仓外：' + out + '（务必离线备份，丢了只能换槽）');
    console.log('公钥 hex（填 SP_OFFICIAL_KEYS）：' + publicKeyHex(pem));
    return;
  }
  const keyPath = process.env.SP_SIGN_KEY_FILE || arg('--key');
  const verifyPath = arg('--verify');
  if (verifyPath) {
    const env = JSON.parse(readFileSync(verifyPath, 'utf8'));
    const hex = arg('--pubkey-hex');
    if (!hex) throw new Error('--verify 须带 --pubkey-hex');
    console.log(verifyEnvelope(env, hex) ? '验签通过' : '验签失败');
    process.exit(verifyEnvelope(env, hex) ? 0 : 1);
  }
  if (!keyPath) throw new Error('须 --key <仓外私钥> 或环境变量 SP_SIGN_KEY_FILE');
  const pem = readFileSync(assertOutsideRepo(keyPath), 'utf8');
  if (process.argv.includes('--pubkey')) {
    console.log(publicKeyHex(pem));
    return;
  }
  const keyId = arg('--key-id') || 'official-1';
  const outPath = arg('--out');
  let envelope;
  if (arg('--pack')) {
    envelope = signPack(JSON.parse(readFileSync(arg('--pack'), 'utf8')), pem, keyId);
  } else if (arg('--index')) {
    envelope = signIndex(JSON.parse(readFileSync(arg('--index'), 'utf8')), pem, keyId);
  } else {
    throw new Error('须 --pack <pack.json> 或 --index <index.json>');
  }
  const text = JSON.stringify(envelope, null, 2);
  if (outPath) {
    writeFileSync(outPath, text);
    console.log('信封已写：' + outPath);
  } else {
    console.log(text);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { main(); } catch (e) { console.error(String(e && e.message || e)); process.exit(1); }
}
