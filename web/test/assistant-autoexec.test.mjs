// 助手自动执行修复专项：控屏分级免确认 / Root Shell 口径 / 不可信分级 /
// 保存不降级 / 批量删撤回 / batch 截断回告 / 全站门控 / 死开关下线
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };

const body = src('web/src/body.html');
const m09 = src('web/src/modules/09-native-ops-backup.js');
const m19 = src('web/src/modules/19-community.js');
const kit = src('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const main = src('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const reg = src('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java');
const handlers = src('cloudbase/community-cloud/lib/handlers.js');
// 重型助手工作台及控屏模块已按方案 B 彻底退役（保留社区置顶与关键信息回归测试）
ok(!body.includes('id="chatView"') && body.includes('id="gatewayView"') && body.includes('id="gwQuickChatOverlay"'),
  'PlanB: heavy chatView retired and replaced by first-class #gatewayView + lightweight quick-chat');
ok(!kit.includes('phoneAction(') && !kit.includes('PHONE_TASK_POOL') && !main.includes('phoneSetPaused') && !reg.includes('MainActivity.phoneSetPaused'),
  'PlanB: Root phone control engine & bridge retired');
ok(m09.includes('syncNativeShellPolicy(false'), 'PlanB: backup reset enforces shell policy off');

// 公告置顶(App 端;云端行为真跑见 cloudbase ann-pin.test.js)
ok(m19.includes('📌 置顶'), '置顶标记展示');
ok(m19.includes('pinnedAt') && m19.includes('a.pinned === true'), '置顶排序+旧云无字段兼容');
ok(handlers.includes("action === 'ann_pin'") && handlers.includes("action === 'ann_unpin'"), '云端 ann_pin/ann_unpin 入口');
ok(handlers.includes('pinned: a.pinned === true'), '云端旧数据默认不置顶');

// 公告详情关键信息一键复制（URL/QQ群号/邀请码识别+长按正文）
{
  const ks = m19.indexOf('/* ANN_KEYINFO_START */');
  const ke = m19.indexOf('/* ANN_KEYINFO_END */');
  ok(ks >= 0 && ke > ks, '复制 关键信息识别块存在');
  const sb2 = { console };
  vm.createContext(sb2);
  try { vm.runInContext(ks >= 0 ? m19.slice(ks, ke) : '', sb2); } catch (e) { ok(false, '关键信息块可执行: ' + e.message); }
  const gh = 'https://github.com/example/aicode?tab=readme-ov-file&x=1#install';
  const sample = 'AiCode 介绍：源码在 ' + gh + '，欢迎 star。QQ群号：123456789，邀请码：AICODE-2026_X。再次贴 ' + gh + '。普通数字 20261224 不是群号。';
  const infos = typeof sb2.communityAnnKeyInfos === 'function' ? sb2.communityAnnKeyInfos(sample) : [];
  const byLabel = {};
  infos.forEach(i => { (byLabel[i.label] = byLabel[i.label] || []).push(i.value); });
  ok((byLabel['GitHub 地址'] || []).length === 1 && byLabel['GitHub 地址'][0] === gh,
    '复制 GitHub 地址逐字完整且去重: ' + JSON.stringify(infos));
  ok((byLabel['QQ群号'] || [])[0] === '123456789', '复制 QQ群号识别');
  ok((byLabel['邀请码'] || [])[0] === 'AICODE-2026_X', '复制 邀请码识别逐字');
  ok(!infos.some(i => i.value === '20261224'), '复制 普通数字不误报群号');
  const bare = typeof sb2.communityAnnKeyInfos === 'function'
    ? sb2.communityAnnKeyInfos('仓库 github.com/example/aicode，QQ群 987654321') : [];
  ok(bare.some(i => i.label === 'GitHub 地址' && i.value === 'github.com/example/aicode'),
    '复制 无协议 GitHub 地址识别: ' + JSON.stringify(bare));
  ok(bare.some(i => i.label === 'QQ群号' && i.value === '987654321'), '复制 QQ群 空格写法识别');
  const punct = typeof sb2.communityAnnKeyInfos === 'function'
    ? sb2.communityAnnKeyInfos('链接（https://example.com/reg?aff=AbC123&from=ann）。') : [];
  ok(punct.some(i => i.value === 'https://example.com/reg?aff=AbC123&from=ann'),
    '复制 URL 去中文标点且参数逐字保留: ' + JSON.stringify(punct));
}
ok(m19.includes('communityAnnKeyInfos(') && m19.includes('pushKeyInfos'),
  '复制 详情字段渲染关键信息复制按钮');
ok(m19.includes('communityAnnBodyPressStart') && m19.includes('长按正文复制全文'),
  '复制 长按正文复制+提示');
ok(/function communityCopyText[\s\S]{0,200}copyTextUnified/.test(m19),
  '复制 走 copyTextUnified 统一链');

// ===== 终审修复（P1/P0/P2）=====
{
  // 一键复制 P2: 裸 GitHub 查询串 / URL 紧贴中文 / 12 截断 / 敏感参数文案
  {
    const ks2 = m19.indexOf('/* ANN_KEYINFO_START */'), ke2 = m19.indexOf('/* ANN_KEYINFO_END */');
    const sb3 = { console }; vm.createContext(sb3);
    vm.runInContext(m19.slice(ks2, ke2), sb3);
    const bareQ = sb3.communityAnnKeyInfos('仓库 github.com/example/aicode?tab=readme&x=1#install，快去看');
    ok(bareQ.some(i => i.value === 'github.com/example/aicode?tab=readme&x=1#install'),
      '终审 裸 GitHub 保留查询串: ' + JSON.stringify(bareQ));
    const cnSuffix = sb3.communityAnnKeyInfos('链接 https://example.com/reg?aff=AbC123这是邀请链接请点击');
    ok(cnSuffix.some(i => i.value === 'https://example.com/reg?aff=AbC123'),
      '终审 URL 紧贴中文不吞后缀: ' + JSON.stringify(cnSuffix));
    const many = Array.from({ length: 13 }, (_, i) => 'https://example.com/p' + i).join(' ');
    ok(typeof sb3.communityAnnKeyInfosMeta === 'function', '终审 关键信息 meta 函数');
    if (typeof sb3.communityAnnKeyInfosMeta === 'function') {
      const meta = sb3.communityAnnKeyInfosMeta(many);
      ok(meta.items.length === 12 && meta.total === 13 && meta.truncated === true,
        '终审 12 截断 meta 明示总数');
    }
    ok(m19.includes('仅显示前 12'), '终审 12 截断提示文案');
    ok(m19.includes('链接参数') && m19.includes('逐字'), '终审 URL 敏感参数边界文案');
  }
}

console.log(`assistant-autoexec: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
