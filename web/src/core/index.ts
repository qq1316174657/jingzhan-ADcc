/**
 * core/*.ts 是影子实现：只作 CI typecheck / build:core 门禁，编译产物不进 APK，
 * 运行时以 web/src/modules/00-rust-core-runtime.js 为准。改运行时行为改 modules，
 * 不要只改这里；此处与运行时已漂移（缺 hydrate/purge 生命周期），勿当运行时维护。
 * 去留待用户拍板（删则失去 TS 类型覆盖）。
 */
export * from './bridge';
export * from './engine';
export * from './protocol';
export * from './state';
export * from './checkin';
export * from './connectivity';
export * from './db';
export * from './runtime';
