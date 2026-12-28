'use strict';
// 社区站型包投稿（永不自动通过，未审不可见）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.submitStationPack(event);
