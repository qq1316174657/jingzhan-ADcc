'use strict';
// 审核队列（管理员令牌；Muse/人工 通过/拒绝/转人工/下架，留痕）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.reviewQueue(event);
