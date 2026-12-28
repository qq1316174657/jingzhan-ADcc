'use strict';
// 已上架社区站型包清单（where 写死 listed）+ 下架 tombstone
const handlers = require('./_lib/handlers');
exports.main = async (event) => handlers.listStationPacks(event);
