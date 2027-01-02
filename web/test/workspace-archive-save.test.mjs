// Plan B: 重型助手工作区归档已随 10-chat..14-chat 彻底退役，本测试校验模块已移除且 01 桥回执机制完整
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
let pass = 0, fail = 0;
function ok(c, name) { if (c) pass++; else { fail++; console.error('FAIL:', name); } }

const m01 = fs.readFileSync(path.join(ROOT, 'web/src/modules/01-core-bridge-state.js'), 'utf8');
ok(!fs.existsSync(path.join(ROOT, 'web/src/modules/10-chat-core-sandbox.js')), 'PlanB: 10-chat-core-sandbox retired');
ok(fs.existsSync(path.join(ROOT, 'web/src/modules/10-shared-core-tools.js')), 'PlanB: 10-shared-core-tools present');
ok(m01.includes('function bridgeCallReceipt(') && m01.includes('function parseBridgeReceipt('), '01 bridge receipt helpers intact');

console.log(`workspace-archive-save ${pass}/${pass + fail}`);
if (fail > 0) process.exit(1);
