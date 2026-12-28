'use strict';
// Phishing / scam / ad keyword screen for station name + URL + homepage text.
// Two tiers: BLOCK = hard reject (credential harvesting, impersonation of the
// app itself, obvious scam), FLAG = goes to human review with the hit noted.
// Keep this list boring and specific; broad words ("free", "免费") are normal
// for public-welfare relay stations and must NOT be blocked.
const BLOCK = [
  '输入你的api key', '输入你的密钥领取', '粘贴密钥', 'paste your api key',
  'enter your api key to claim', '验证钱包', '助记词', '私钥导入',
  'seed phrase', 'private key import', 'connect wallet to claim',
  '镜站官方客服', '镜站官方充值', 'jingzhan official support',
  '博彩', '赌场', 'casino bonus', '色情', '裸聊',
  '刷单返利', '兼职刷单', 'usdt翻倍', '稳赚不赔',
];
const FLAG = [
  '充值返', '充多少送多少', '限时秒杀', '加微信', '加qq群', 'telegram群',
  '代理招募', '分销', '返佣', '永久免费不限量', '无限额度', '破解版',
  '共享账号', '出售账号', '低价出售key', '卖key',
];
const { normalizeProfanityText } = require('./profanity');
function normalizeKeywordText(text) {
  // Deformation-proof: NFKC/NFKD, zero-width, leet, separators/emoji
  // stripped (via profanity normalizer), so 刷 单 返 利 / 刷*单*返*利 hit.
  return normalizeProfanityText(String(text || ''));
}
function scan(text) {
  const hay = normalizeKeywordText(text);
  const blockHits = BLOCK.filter((k) => hay.includes(normalizeKeywordText(k)));
  const flagHits = FLAG.filter((k) => hay.includes(normalizeKeywordText(k)));
  return { blockHits, flagHits };
}
module.exports = { scan, BLOCK, FLAG, normalizeKeywordText };
