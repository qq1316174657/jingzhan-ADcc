'use strict';
// 用户投稿站点（不收密钥，限频+防刷+自动验站）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.submitStation(event);
