'use strict';
// 公告列表（按站过滤 / since 增量 / 分页）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.listAnnouncements(event);
