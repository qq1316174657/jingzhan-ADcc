'use strict';
// 删除自己的投稿（已上架同步下架）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.deleteSubmission(event);
