'use strict';
// 我的投稿状态回查（deviceId 证明归属，只回自己的投稿）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.submissionStatus(event);
