'use strict';
// 注册计数：点击打开邀请链接注册时 +1（同设备同目标只计一次防刷）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.registerClick(event);
