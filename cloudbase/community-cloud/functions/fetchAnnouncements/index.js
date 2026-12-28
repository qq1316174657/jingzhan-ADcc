'use strict';
// 定时抓取各已上架站公告，去重入库（timer 触发，也可手动调用）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.fetchAnnouncements(event);
