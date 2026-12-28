package com.adcc.relaypreview;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;

/**
 * 留存问题修复轮 Java 切片的纯判定层（无 Android 依赖，可单测真跑）。
 * 口径来源：《镜站-登录签到深扫报告-修复核查》残余项。接线方负责
 * 持久化/网络/CookieManager，本类只做可证明的判定与 JSON 变换。
 */
final class ResidualFixLogic {
    private ResidualFixLogic() {}

    static final long NO_REFRESH_TTL_MS = 24L * 60L * 60L * 1000L;
    /** session 型 cookie 恢复的有界 Max-Age：快照 vault 本已持久保存该值，
     *  给 CM 有界持久期缓解杀进程即丢，又不像未知属性旧口径给满 30 天。 */
    static final long SESSION_RESTORE_MAX_AGE_SEC = 7L * 24L * 3600L;
    static final int MAX_CATCHUP_REFUNDS_PER_DAY = 6;

    /**
     * sub2NoRefresh 双写源合并：前台 JS 写站级 st，后台 Rust credPatch
     * 写 cred。旧下发只读 st，cred 里的 flag+时间戳永不回送 Rust，
     * 24h TTL 接线不通、每轮重试。合并规则：任一源 true 即 true，
     * 时间戳取 true 源中较新者（成对，避免 flag 与 At 错源拼接）；
     * legacy true 无时间戳保留 0，Rust 按已过期重试并回写新时间戳。
     * 返回 {flag?1:0, atMs}。
     */
    static long[] mergeNoRefresh(boolean credFlag, long credAt, boolean stFlag, long stAt) {
        // cred 负墓碑（flag=false+较新时间戳，Java 在 Rust 清除时盖）：
        // 后台刷新成功清 cred 后，st 旧标记不得再挡；反之 st 较新标记胜。
        if (!credFlag && credAt > 0L && credAt >= stAt) return new long[]{0L, 0L};
        if (!credFlag && !stFlag) return new long[]{0L, 0L};
        long at = 0L;
        if (credFlag) at = Math.max(at, credAt);
        if (stFlag) at = Math.max(at, stAt);
        return new long[]{1L, at};
    }

    /**
     * webNoRefresh 绑基址：404 标记只对当时探测的基址有效。boundOrigin
     * 为空 = legacy 未绑定（兼容生效，落盘时补盖戳）；非空则必须与当前
     * site/api 基址之一相同，换基址后旧标记不挡新基址整整一天。
     */
    static boolean webNoRefreshActive(boolean flag, long atMs, String boundOrigin,
                                      String siteOrigin, String apiOrigin, long nowMs) {
        if (!flag || atMs <= 0L) return false;
        if (nowMs - atMs >= NO_REFRESH_TTL_MS) return false;
        String bound = boundOrigin == null ? "" : boundOrigin.trim();
        if (bound.length() == 0) return true;
        return bound.equals(siteOrigin) || bound.equals(apiOrigin);
    }

    /** credPatch 写 webNoRefresh=true 时盖基址戳（Java 落盘层统一做，
     *  Rust/JS 写源不感知新字段）。 */
    static void stampWebNoRefreshOrigin(JSONObject patch, String origin) {
        if (patch == null || origin == null || origin.length() == 0) return;
        try {
            if (patch.optBoolean("webNoRefresh", false)) {
                patch.put("webNoRefreshOrigin", origin);
            }
        } catch (Exception ignored) {}
    }

    /**
     * Job 签到结果判定。0=终局标 done；1=安排重试；2=终局不标 done
     * （expired/skippedManual/reloginCk/pageModeTerminal：后台重试修不好，
     * 但用户前台处理后 catch-up 须能再跑）；3=noEligible 不标 done。
     * reloginCk 不再计入 manualCk，故不触发重试空转。
     */
    static int checkinOutcomeDecision(boolean threw, boolean noEligible,
                                      int manualCk, int pageModeTerminal,
                                      int retryableCk, int expiredTotal,
                                      int reloginCk, int skippedManual,
                                      int pageModePending, boolean metaEmpty) {
        if (noEligible && !threw) return 3;
        boolean retryable = threw || retryableCk > 0 || metaEmpty
                || manualCk > pageModeTerminal
                || pageModePending > pageModeTerminal;
        if (retryable) return 1;
        if (expiredTotal > 0 || skippedManual > 0 || reloginCk > 0
                || pageModePending > 0 || manualCk > 0) return 2;
        return 0;
    }

    /**
     * P1-6：probe 证据判定。via=bearer/cookie（probe 内 hitDataOk 才置）、
     * refreshed.access_token、或数据端点 2xx hit 任一成立才算 verified，
     * Java 据此上提顶层 verified，JS 早期 sessionOk 判定才吃得到
     * probe bearer 后补。只有 bearer 字符串/hasCookie 不算（口径不放宽）。
     */
    static boolean probeVerified(JSONObject probe) {
        if (probe == null) return false;
        String via = probe.optString("via", "");
        if ("bearer".equals(via) || "cookie".equals(via)) return true;
        JSONObject rb = probe.optJSONObject("refreshed");
        if (rb != null && rb.optString("access_token", "").length() >= 10) return true;
        JSONArray hits = probe.optJSONArray("hits");
        if (hits != null) {
            for (int i = 0; i < hits.length(); i++) {
                JSONObject h = hits.optJSONObject(i);
                if (h == null) continue;
                String p = h.optString("path", "");
                int st = h.optInt("status", 0);
                if (p.length() == 0 || "/api/status".equals(p)) continue;
                if (st >= 200 && st < 300 && h.optString("body", "").length() > 0) return true;
            }
        }
        return false;
    }

    /**
     * P1-10：过期 cookie 从快照槽与属性表一并删除（旧口径只跳过发送，
     * 过期项永久残留、属性未知时还会被反复发送）。返回删除数。
     */
    static int pruneExpiredCookies(JSONObject obj, JSONObject attrs, long nowMs) {
        if (obj == null || attrs == null) return 0;
        List<String> dead = new ArrayList<String>();
        Iterator<String> it = obj.keys();
        while (it.hasNext()) {
            String k = it.next();
            JSONObject at = attrs.optJSONObject(k);
            if (at == null) continue;
            long expAt = at.optLong("expiresAt", 0L);
            if (expAt > 0L && expAt <= nowMs) dead.add(k);
        }
        for (String k : dead) {
            obj.remove(k);
            attrs.remove(k);
        }
        return dead.size();
    }

    /**
     * P1-10：未知命名 session cookie 识别放宽。先排除 WAF/统计/偏好/
     * 孤立 CSRF，再按名称分段与 JWT 值形状正向识别（sso/ticket/
     * credential/identity/oidc/grant 等旧表漏认命名）。
     */
    static boolean isSessionCookieName(String rawName, String value) {
        if (rawName == null || value == null) return false;
        String k = rawName.trim().toLowerCase(Locale.US);
        String v = value.trim();
        if (k.length() == 0 || v.length() < 4
                || "deleted".equalsIgnoreCase(v) || "null".equalsIgnoreCase(v)) return false;
        if (k.equals("cf_clearance") || k.startsWith("__cf") || k.startsWith("_cf")
                || k.startsWith("_ga") || k.startsWith("_gid") || k.startsWith("_gat")
                || k.startsWith("_fb") || k.startsWith("hm_") || k.startsWith("utm_")
                || k.startsWith("__jz_") || k.startsWith("ajs_")
                || k.startsWith("_clck") || k.startsWith("_clsk")
                || k.equals("theme") || k.equals("lang") || k.equals("locale")
                || k.equals("language") || k.equals("i18n") || k.equals("timezone")
                || k.equals("tz") || k.equals("sidebar") || k.equals("consent")
                || k.equals("cookieconsent") || k.contains("csrf")
                || k.contains("xsrf") || k.contains("authenticity")) {
            return false;
        }
        if (isJwtShaped(v)) return true;
        if (k.equals("session") || k.equals("sess") || k.equals("sid")
                || k.equals("connect.sid") || k.equals("jsessionid")
                || k.equals("phpsessid") || k.equals("laravel_session")
                || k.equals("user_session") || k.equals("dotcom_user")
                || k.equals("_t") || k.equals("cf_authorization")
                || k.equals("token") || k.equals("access_token")
                || k.equals("refresh_token") || k.equals("auth_token")
                || k.equals("jwt") || k.startsWith("sb-")
                || k.startsWith("__session") || k.startsWith("next-auth")
                || k.startsWith("__secure-") || k.startsWith("__host-")) {
            return true;
        }
        String[] segs = k.split("[^a-z0-9]+");
        for (String s : segs) {
            if (s.equals("session") || s.equals("sess") || s.equals("sid")
                    || s.equals("auth") || s.equals("token") || s.equals("jwt")
                    || s.equals("login") || s.equals("remember") || s.equals("passport")
                    || s.equals("oauth") || s.equals("sso") || s.equals("oidc")
                    || s.equals("ticket") || s.equals("credential")
                    || s.equals("credentials") || s.equals("identity")
                    || s.equals("bearer") || s.equals("refresh") || s.equals("grant")) {
                return true;
            }
        }
        return k.contains("session") || k.contains("sess") || k.endsWith("_auth")
                || k.startsWith("auth_") || k.endsWith("_token")
                || k.contains("jwt") || k.contains("login")
                || k.contains("remember") || k.contains("passport")
                || k.contains("oauth");
    }

    private static boolean isJwtShaped(String v) {
        if (v == null || v.length() < 20 || !v.startsWith("eyJ")) return false;
        String[] parts = v.split("\\.");
        if (parts.length != 3) return false;
        for (String p : parts) {
            if (p.length() < 8) return false;
            for (int i = 0; i < p.length(); i++) {
                char c = p.charAt(i);
                boolean okc = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                        || (c >= '0' && c <= '9') || c == '-' || c == '_';
                if (!okc) return false;
            }
        }
        return true;
    }

    /** 同账号补齐时不填回的 refresh 型 cookie 名（live 缺失=服务端已
     *  轮换/清除，填回旧 refresh 会重放作废令牌）。 */
    static boolean isRefreshCookieName(String rawName) {
        if (rawName == null) return false;
        String k = rawName.trim().toLowerCase(Locale.US);
        return k.contains("refresh");
    }

    /**
     * P1-11：清授权时 legacy 全局槽是否可删。绑本账号删；绑他账号不删；
     * 未绑定时身份与已清身份相同、或无身份且无 peer 在用则删（不再只靠
     * 墓碑兜底留槽）；multi_user 且身份不明时保守不删。
     */
    static boolean shouldRemoveLegacyGlobal(String boundAcct, String acctKey,
                                            String identity, String clearedIdentity,
                                            boolean multiUser, boolean usedByOther) {
        String bound = boundAcct == null ? "" : boundAcct.trim();
        if (bound.length() > 0) return bound.equals(acctKey);
        String id = identity == null ? "" : identity.trim();
        String cleared = clearedIdentity == null ? "" : clearedIdentity.trim();
        if (id.length() > 0 && id.equals(cleared)) return !usedByOther;
        if (id.length() == 0 && cleared.length() == 0) return !multiUser && !usedByOther;
        if (id.length() == 0) return !multiUser && !usedByOther;
        return false;
    }

    /** clear 父域：host 的父域列表（到注册域为止，不含 TLD/IP）。 */
    static List<String> parentDomains(String host) {
        List<String> out = new ArrayList<String>();
        if (host == null) return out;
        String h = host.trim().toLowerCase(Locale.US);
        if (h.length() == 0 || h.matches("^[0-9.]+$") || h.contains(":")) return out;
        String[] segs = h.split("\\.");
        if (segs.length < 3) return out;
        for (int i = 1; i <= segs.length - 2; i++) {
            StringBuilder sb = new StringBuilder();
            for (int j = i; j < segs.length; j++) {
                if (sb.length() > 0) sb.append('.');
                sb.append(segs[j]);
            }
            if (sb.length() >= 4) out.add(sb.toString());
        }
        return out;
    }

    /** P2 状态口径：聚合 github 已保活只认 full（live 或 saved），
     *  partial（双 core 只剩一个）不算，防显示偏乐观。 */
    static boolean oauthGithubAggregate(boolean liveFull, boolean livePartial,
                                        boolean savedFull, boolean savedPartial) {
        return liveFull || savedFull;
    }

    /** 全局槽是否计入本账号 OAuth 状态：绑他账号不计；legacy
     *  multi_user 不计；未绑 legacy 兼容计入。 */
    static boolean oauthSlotCountsForAcct(String boundAcct, String acctKey,
                                          boolean multiUser, boolean isLegacyGlobal) {
        String bound = boundAcct == null ? "" : boundAcct.trim();
        if (bound.length() > 0) return bound.equals(acctKey);
        return !(isLegacyGlobal && multiUser);
    }

    /**
     * P2 导入 cookie session 型：导入快照缺属性表的 cookie 标
     * session+attrsKnown（旧口径未知属性恢复给 30 天，session 型被
     * 拉长成持久型且口径不明）。已有属性不覆盖。
     */
    static void fillImportCookieAttrs(JSONObject cookies, JSONObject attrs) {
        if (cookies == null || attrs == null) return;
        try {
            Iterator<String> it = cookies.keys();
            while (it.hasNext()) {
                String k = it.next();
                if (k == null || k.length() == 0 || attrs.optJSONObject(k) != null) continue;
                JSONObject at = new JSONObject();
                at.put("path", "/");
                at.put("domain", "");
                at.put("samesite", "");
                at.put("httponly", false);
                at.put("secure", false);
                at.put("expiresAt", 0L);
                at.put("session", true);
                at.put("attrsKnown", true);
                attrs.put(k, at);
            }
        } catch (Exception ignored) {}
    }

    /**
     * 恢复 Max-Age 秒数：-1=过期拒绝；0=不写 Max-Age（未知属性旧兼容
     * 由调用方处理）；session 型给有界 7 天（杀进程缓解）；持久型按
     * 剩余寿命。
     */
    static long sessionRestoreMaxAgeSec(JSONObject attr, long nowMs) {
        if (attr == null || !attr.optBoolean("attrsKnown", false)) return 0L;
        long expAt = attr.optLong("expiresAt", 0L);
        if (expAt > 0L && expAt <= nowMs) return -1L;
        if (attr.optBoolean("session", true)) return SESSION_RESTORE_MAX_AGE_SEC;
        if (expAt > nowMs) return Math.max(1L, (expAt - nowMs) / 1000L);
        return SESSION_RESTORE_MAX_AGE_SEC;
    }

    /** expired 终局退还 catch-up 次数的每日上限（防退还变空转）。 */
    static boolean catchupRefundAllowed(int refundsToday) {
        return refundsToday < MAX_CATCHUP_REFUNDS_PER_DAY;
    }
}
