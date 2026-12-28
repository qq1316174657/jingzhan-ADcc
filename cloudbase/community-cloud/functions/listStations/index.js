'use strict';
// 已上架站点清单（分页 / since 增量）
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.listStations(event);
