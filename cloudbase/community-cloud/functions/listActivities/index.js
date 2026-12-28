'use strict';
// 已上架活动分享清单（过期自动下架：expiresAt 过滤）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.listActivities(event);
