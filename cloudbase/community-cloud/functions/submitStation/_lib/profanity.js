'use strict';
/* Profanity screen for share submissions (station name / activity title,
* description, remark). User rule: swearing and its homophone memes
* (谐音梗: homophone chars, pinyin, split chars, symbol-separated
* variants) all count as banned words and the submission is refused.
*
* MAINTAINING THE LIST: add words to PROFANITY_WORDS (canonical form).
* Homophone-char variants are folded by HOMOPHONE_MAP before matching,
* separators are stripped, repeats collapsed, leet/fullwidth folded, so
* "傻*逼" / "傻 逼" / "煞笔" / "沙比" / "shabi" / "草泥马" all hit.
* The app ships the same list+logic in web 19-community.js — keep in sync.
* Deliberately NOT single ambiguous chars （草/逼/贱 alone, 麻痹 medical,
* 牛逼 praise) to avoid killing legitimate station names. */
const PROFANITY_WORDS = [
// 傻逼系
'傻逼', '傻屄', '傻比', '煞笔', '沙比', '傻叉', '傻缺', '傻吊', '傻帽',
'shabi', 'sabi', 'sb', 'sbb', '2b', 'phuck', 'sha bi', '脑残', '智障', '弱智', '白痴', '蠢货', '蠢猪', '笨猪',
'猪头', '猪脑子', '废物点心', '没脑子', '二百五', '二逼', '2逼',
// 妈系
'操你妈', '草泥马', '艹你妈', '干你妈', '日你妈', '去你妈', '滚你妈',
'你妈逼', '你妈的', '尼玛', '泥马', '妈逼', '妈比', '麻痹的', '他妈的',
'他娘的', '娘的', '奶奶的', 'cnm', 'cnmb', 'nmsl', 'nmb', 'mlgb', 'tmd',
'tamade', 'caonima', 'nimabi', 'wocao', '卧槽', '我操', '我艹', '我草',
'操蛋', '操你', '干你', '日你', '艹你', '肏你', '特么', '特麽', '他么',
  '去你大爷', '你大爷的', '扑街', '仆街', '冚家铲', '丢你老母', '靠北',
// 人身辱骂
'狗东西', '狗杂种', '狗日的', '狗娘养', '杂种', '畜生', '禽兽', '王八蛋',
'混蛋', '浑蛋', '人渣', '败类', '贱人', '贱货', '贱逼', '婊子', '骚货',
'荡妇', '绿茶婊', '臭婊', '卖逼', '鸡巴', '鸡儿', '屁眼', '装逼犯',
'死全家', '全家死', '断子绝孙', '去死吧', '滚蛋', '滚开点', '垃圾人',
'下贱', '不要脸的', '没教养', '野种', '私生子骂', '龟儿子', '龟孙子',
'鳖孙', '瘪三', '流氓头', '痞子骂',
'妈卖批', 'mmp', '草拟吗', '操尼玛', '日了狗', '傻b', '煞b', '沙b', '女表子',
'qnmd', 'wcnm', 'mdzz', 'gannima', 'nima', 'caonima',  // 英文
'fuck', 'fucking', 'fuckyou', 'fuckoff', 'shit', 'bullshit', 'bitch', 'asshole', 'bastard', 'dickhead',
'motherfucker', 'sonofabitch', 'pussy', 'whore', 'slut',
];
/* 谐音字折叠：变体字 -> 本字。只折叠在骂人组合里出现的字，
折叠后与词表本字比对（如 沙比->傻逼、草泥马->操你妈、煞笔->傻逼）。 */
const HOMOPHONE_MAP = {
'沙': '傻', '煞': '傻', '屄': '逼', '笔': '逼', '艹': '操', '肏': '操',
'草': '操', '槽': '操', '泥': '你', '尼': '你', '马': '妈', '玛': '妈',
'干': '干', '曰': '日', '贱': '贱', '剑': '贱', '表': '婊', '鸡': '鸡',
'巴': '巴', '叭': '巴', '叉': '叉', '缺': '缺', '吊': '吊', '屌': '吊',
'蛋': '蛋', '旦': '蛋', '滚': '滚', '棍': '滚', '死': '死', '屎': '死',
'拟': '你', '比': '比', '必': '逼', '币': '逼', '壁': '逼',
};
/* Traditional -> simplified for the characters that appear in the word
* list / common swearing, so 幹你媽 / 他媽的 / 賤人 / 雞巴 hit the same
* canonical words. Not a general converter — only screen-relevant chars. */
const TRAD_MAP = {
'媽':'妈','幹':'干','賤':'贱','雞':'鸡','滾':'滚','廢':'废','腦':'脑','殘':'残',
'騷':'骚','蕩':'荡','綠':'绿','龜':'龟','孫':'孙','絕':'绝','斷':'断','雜':'杂',
'種':'种','獸':'兽','敗':'败','類':'类','裝':'装','瑪':'玛','麼':'么','這':'这',
'個':'个','們':'们','兒':'儿','頭':'头','豬':'猪','點':'点','沒':'没','兩':'两',
'臟':'脏','屍':'尸','殺':'杀','噁':'恶','爛':'烂','貨':'货','婊':'婊','屌':'吊',
'撲':'扑','冚':'冚','丟':'丢','靠':'靠','雜':'杂','養':'养','渾':'浑','綠':'绿',
'賣':'卖','裝':'装','全':'全','傢':'家','裡':'里','開':'开','點':'点','教':'教',
'養':'养','龜':'龟','孫':'孙','鱉':'鳖','癟':'瘪','氓':'氓','痞':'痞',
};
function normalizeProfanityText(text) {
let s = String(text || '');
// NFKC folds fullwidth / compatibility forms; NFKD + strip combining
// marks folds pinyin tone marks (shǎbī -> shabi) and accented latin.
try { s = s.normalize('NFKC'); } catch (e) { /* older runtime */ }
try {
s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
} catch (e) { /* older runtime */ }
// Zero-width / BOM / soft hyphen / word joiner / variation selectors:
// 傻\u200b逼 and s\u200bb must not slip between the characters.
s = s.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad\ufe00-\ufe0f]/g, '');
s = s.toLowerCase();
// Traditional -> simplified (screen-relevant chars only)
s = s.split('').map((c) => TRAD_MAP[c] || c).join('');
// leet folds (sh4bi / fvck style); v->u only matters inside latin runs
s = s.replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
.replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
.replace(/@/g, 'a').replace(/\$/g, 's').replace(/v/g, 'u'); // fvck
// Strip everything that is not a letter/number: spaces, symbols,
// punctuation AND emoji (傻😀逼 / 傻🔥逼 / s😀b all collapse together).
s = s.replace(/[^\p{L}\p{N}]+/gu, '');
// Collapse long repeats only (傻傻傻逼 -> 傻傻逼 still contains 傻逼);
// collapsing every repeat turned 妈妈 into 妈 and invited false hits.
s = s.replace(/(.)\1{2,}/g, '$1$1');
return s;
}
function foldHomophones(s) {
return s.split('').map((c) => HOMOPHONE_MAP[c] || c).join('');
}
const NORMALIZED_WORDS = PROFANITY_WORDS.map((w) => normalizeProfanityText(w));
const FOLDED_WORDS = PROFANITY_WORDS.map((w) => foldHomophones(normalizeProfanityText(w)));
const isLatinWord = (w) => /^[a-z0-9]+$/.test(w);
/* Latin/pinyin words match whole latin runs (plus common suffixes), not
* substrings: "shabby" / "shiitake" / "scunthorpe"-style innocent words
* must pass, while "sb", "s b", "shabi活动", "fuckyou" still hit. CJK
* words keep substring matching (no word boundaries in Chinese). */
function latinHit(norm, word) {
const runs = norm.match(/[a-z0-9]+/g) || [];
for (const run of runs) {
if (run === word) return true;
if (run === word + 's' || run === word + 'es' || run === word + 'ing' ||
run === word + 'er' || run === word + 'ed') return true;
}
return false;
}
/* Returns the matched canonical word or '' when clean. */
function findProfanity(text) {
const norm = normalizeProfanityText(text);
if (!norm) return '';
const folded = foldHomophones(norm);
for (let i = 0; i < PROFANITY_WORDS.length; i++) {
const w = NORMALIZED_WORDS[i];
const fw = FOLDED_WORDS[i];
if (!w) continue;
if (isLatinWord(w)) {
if (latinHit(norm, w) || latinHit(folded, fw)) return PROFANITY_WORDS[i];
} else if (norm.includes(w) || (fw && folded.includes(fw))) {
return PROFANITY_WORDS[i];
}
}
return '';
}
function hasProfanity() {
return !!findProfanity(Array.prototype.slice.call(arguments).join(' '));
}
module.exports = { PROFANITY_WORDS, HOMOPHONE_MAP, TRAD_MAP, normalizeProfanityText, findProfanity, hasProfanity };
