# ADR-008：Android 原生宿主边界深化（NetSafetyKit + OffscreenWebExecutor）与退役死代码清理

- **状态**：已采纳（Wave 4 落地，延续 ADR-005）
- **决策**：新建 `NetSafetyKit.java` 收口全部 SSRF/DNS/VPN 校验并裁剪 `WorkspaceKit.java` 25 个退役死方法；新建 `OffscreenWebExecutor.java` 收口离屏 WebView 资源拦截、销毁与脚本常量，并清除 `MainActivity.java` 与 `BridgeRegistry.java` 中零调用的已退役沙箱 WebView 残余。
