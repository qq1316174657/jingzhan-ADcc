package com.adcc.relaypreview;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.util.Locale;

/**
 * R52/J-37 后台页面模式签到真执行的纯判定层（无 Android 依赖，可单测真跑）。
 * 口径与前台 ckPageAct（04-checkin-engine.js）一致：
 *  - 页面弱文案/alreadyHint 不单独落戳；strongAlready（精确今日已签
 *    文案且无可点签到钮，官网/App 手动签后）同步已签；
 *  - clicked 须 netOk/successHint + 金额回执，或余额 delta 核验（调用方做）；
 *  - clicked+netAlready+已领文案才算 already；
 *  - 人机/登录失效/页面不符回落前台处理，绝不假标已签；
 *  - 超时/加载错误结果未知 = ambiguous，保留防重守卫不重提。
 */
final class BgPageExecLogic {
    private BgPageExecLogic() {}

    static final int MAX_ATTEMPTS_PER_DAY = 3;

    static boolean attemptAllowed(int attemptsToday) {
        return attemptsToday < MAX_ATTEMPTS_PER_DAY;
    }

    /** 余额进账核验（前台 verifyBalanceCredited 同口径）。 */
    static boolean deltaCredited(Double before, Double after, Double expectedAmt) {
        if (before == null || after == null) return false;
        double delta = after.doubleValue() - before.doubleValue();
        if (!(delta > 0.0001)) return false;
        if (expectedAmt == null || !(expectedAmt.doubleValue() > 0)) return true;
        double exp = expectedAmt.doubleValue();
        return delta >= exp * 0.5 - 0.0001 && delta <= exp * 2 + 0.01;
    }

    private static String originOf(String url) {
        if (url == null) return "";
        try {
            URI u = new URI(url.trim());
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
            if (!"http".equals(scheme) && !"https".equals(scheme)) return "";
            String host = u.getHost();
            if (host == null || host.length() == 0) return "";
            int port = u.getPort();
            boolean defPort = port < 0 || ("https".equals(scheme) && port == 443)
                    || ("http".equals(scheme) && port == 80);
            return scheme + "://" + host.toLowerCase(Locale.US) + (defPort ? "" : ":" + port);
        } catch (Exception e) {
            return "";
        }
    }

    /** 同源解析：候选必须与 siteUrl 同源才可带账号会话打开（前台 sameOriginUrlResolve 口径）。 */
    private static String sameOriginResolve(String siteOrigin, String cand) {
        if (siteOrigin == null || siteOrigin.length() == 0 || cand == null) return null;
        String c = cand.trim();
        if (c.length() == 0) return null;
        if (c.startsWith("//") || c.startsWith("/\\")) return null;
        String low = c.toLowerCase(Locale.US);
        if (low.startsWith("javascript:") || low.startsWith("data:") || low.startsWith("file:")
                || low.startsWith("about:") || low.startsWith("blob:")) return null;
        if (low.startsWith("http://") || low.startsWith("https://")) {
            return siteOrigin.equals(originOf(c)) ? c : null;
        }
        if (c.startsWith("/")) return siteOrigin + c;
        return siteOrigin + "/" + c;
    }

    /**
     * 签到页地址（前台 ckPageUrlResolved/sub2CkPageUrl 的后台等价，无发现链网络探测）：
     * ckPage 第一，webUrl 深链（无 ckPage 且 checkinPath 缺省），ckFound 发现页，checkinPath，根路径。
     */
    static String resolvePageUrl(JSONObject st) {
        if (st == null) return null;
        String siteOrigin = originOf(st.optString("siteUrl", st.optString("url", "")));
        if (siteOrigin.length() == 0) return null;
        String ckPage = st.optString("ckPage", "").trim();
        if (ckPage.length() > 0) {
            String r = sameOriginResolve(siteOrigin, ckPage);
            if (r != null) return r;
        }
        // Phase2 TierA：站型包 goto pagePath（用户 ckPage 优先，上面已处理）
        JSONObject pluginForUrl = st.optJSONObject("plugin");
        if (pluginForUrl != null && pluginForUrl.optBoolean("bgAllowed", false)) {
            String pagePath = pluginForUrl.optString("pagePath", "").trim();
            if (pagePath.length() > 0) {
                String r = sameOriginResolve(siteOrigin, pagePath);
                if (r != null) return r;
            }
        }
        String checkinPath = st.optString("checkinPath", "").trim();
        String webUrl = st.optString("webUrl", "").trim();
        if (webUrl.length() > 0 && ckPage.length() == 0
                && (checkinPath.length() == 0 || "/".equals(checkinPath))) {
            String r = sameOriginResolve(siteOrigin, webUrl);
            if (r != null) return r;
        }
        JSONObject found = st.optJSONObject("ckFound");
        if (found != null && "page".equals(found.optString("kind", ""))) {
            String r = sameOriginResolve(siteOrigin, found.optString("url", ""));
            if (r != null) return r;
        }
        if ("chatgpt2api".equals(st.optString("genStyle", "")) && ckPage.length() == 0) {
            return siteOrigin + "/checkin";
        }
        String r = sameOriginResolve(siteOrigin, checkinPath.length() > 0 ? checkinPath : "/");
        return r != null ? r : siteOrigin + "/";
    }

    private static String cleanWs(String s, int max) {
        if (s == null) return "";
        String t = s.replaceAll("\\s+", " ").trim();
        return t.length() > max ? t.substring(0, max) : t;
    }

    private static JSONObject cleanPos(JSONObject raw) {
        if (raw == null) return null;
        try {
            double rx = raw.optDouble("rx", Double.NaN);
            double ry = raw.optDouble("ry", Double.NaN);
            if (Double.isNaN(rx) || Double.isNaN(ry)) return null;
            JSONObject out = new JSONObject();
            out.put("rx", Math.round(Math.max(0, Math.min(1, rx)) * 1000) / 1000.0);
            out.put("ry", Math.round(Math.max(0, Math.min(1, ry)) * 1000) / 1000.0);
            double rw = raw.optDouble("rw", Double.NaN);
            double rh = raw.optDouble("rh", Double.NaN);
            if (!Double.isNaN(rw) && rw > 0 && rw <= 1.2) out.put("rw", Math.round(rw * 1000) / 1000.0);
            if (!Double.isNaN(rh) && rh > 0 && rh <= 1.2) out.put("rh", Math.round(rh * 1000) / 1000.0);
            double py = raw.optDouble("py", Double.NaN);
            if (!Double.isNaN(py) && py >= 0 && py <= 1.01) out.put("py", Math.round(Math.max(0.0, Math.min(1.0, py)) * 1000) / 1000.0);
            else if (!Double.isNaN(py) && py > 1.01 && py <= 50000) out.put("py", Math.round(py));
            if (raw.optBoolean("fix", false) || raw.optInt("fix", 0) != 0) out.put("fix", 1);
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    private static JSONObject cleanAnchor(JSONObject raw) {
        if (raw == null) return null;
        try {
            String kw = cleanWs(raw.optString("kw", ""), 48);
            String ctx = cleanWs(raw.optString("ctx", ""), 80);
            JSONObject pos = cleanPos(raw.optJSONObject("pos"));
            if (kw.length() == 0 && ctx.length() == 0 && pos == null) return null;
            JSONObject out = new JSONObject();
            if (kw.length() > 0) out.put("kw", kw);
            if (ctx.length() > 0) out.put("ctx", ctx);
            if (pos != null) out.put("pos", pos);
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    /** Single Java source of truth for ckBtnRegion schema validation (shared by LoginActivity & BgPageExecLogic, ADR-007). */
    public static JSONObject cleanRegion(JSONObject raw) {
        if (raw == null) return null;
        try {
            double x = raw.optDouble("x", Double.NaN);
            double y = raw.optDouble("y", Double.NaN);
            double w = raw.optDouble("w", Double.NaN);
            double h = raw.optDouble("h", Double.NaN);
            if (Double.isNaN(x) || Double.isNaN(y) || Double.isNaN(w) || Double.isNaN(h)) return null;
            if (w < 0.02 || h < 0.015 || x < -0.01 || y < -0.01 || x > 1 || y > 1 || x + w > 1.01 || y + h > 1.01) return null;
            JSONObject out = new JSONObject();
            out.put("x", Math.round(Math.max(0.0, Math.min(1.0, x)) * 1000) / 1000.0);
            out.put("y", Math.round(Math.max(0.0, Math.min(1.0, y)) * 1000) / 1000.0);
            out.put("w", Math.round(Math.max(0.0, Math.min(1.0, w)) * 1000) / 1000.0);
            out.put("h", Math.round(Math.max(0.0, Math.min(1.0, h)) * 1000) / 1000.0);
            double sy = raw.optDouble("sy", Double.NaN);
            if (!Double.isNaN(sy) && sy >= 0.0 && sy < 100000.0) out.put("sy", Math.round(sy));
            double fsy = raw.optDouble("fsy", Double.NaN);
            if (!Double.isNaN(fsy) && fsy >= 0.0 && fsy < 100000.0) out.put("fsy", Math.round(fsy));
            double csy = raw.optDouble("csy", Double.NaN);
            if (!Double.isNaN(csy) && csy >= 0.0 && csy < 100000.0) out.put("csy", Math.round(csy));
            String csel = raw.optString("csel", "").trim();
            if (csel.length() > 0 && csel.length() <= 180) out.put("csel", csel);
            double fx = raw.optDouble("fx", Double.NaN);
            double fy = raw.optDouble("fy", Double.NaN);
            double fw = raw.optDouble("fw", Double.NaN);
            double fh = raw.optDouble("fh", Double.NaN);
            if (!Double.isNaN(fx) && !Double.isNaN(fy) && !Double.isNaN(fw) && !Double.isNaN(fh)
                    && fw >= 0.02 && fh >= 0.015 && fx >= -0.05 && fy >= -0.05 && fx <= 1.05 && fy <= 1.05) {
                out.put("fx", Math.round(Math.max(0.0, Math.min(1.0, fx)) * 1000) / 1000.0);
                out.put("fy", Math.round(Math.max(0.0, Math.min(1.0, fy)) * 1000) / 1000.0);
                out.put("fw", Math.round(Math.max(0.0, Math.min(1.0, fw)) * 1000) / 1000.0);
                out.put("fh", Math.round(Math.max(0.0, Math.min(1.0, fh)) * 1000) / 1000.0);
            }
            String bsel = raw.optString("bsel", "").trim();
            if (bsel.length() > 0 && bsel.length() <= 200) out.put("bsel", bsel);
            String bkw = raw.optString("bkw", "").trim();
            if (bkw.length() > 0 && bkw.length() <= 40) out.put("bkw", bkw);
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    private static JSONArray cleanFramePath(JSONArray raw) {
        if (raw == null) return null;
        JSONArray out = new JSONArray();
        for (int i = 0; i < raw.length() && out.length() < 4; i++) {
            JSONObject it = raw.optJSONObject(i);
            if (it == null) continue;
            String sel = it.optString("sel", "").trim();
            String src = it.optString("src", "").trim();
            if (sel.length() > 200) continue;
            String low = src.toLowerCase(Locale.US);
            if (low.startsWith("javascript:") || low.startsWith("data:")
                    || low.startsWith("blob:") || low.startsWith("file:")) continue;
            if (src.length() > 320) src = src.substring(0, 320);
            if (sel.length() == 0 && src.length() == 0) continue;
            JSONObject clean = new JSONObject();
            try {
                if (sel.length() > 0) clean.put("sel", sel);
                if (src.length() > 0) clean.put("src", src);
            } catch (Exception ignored) {}
            out.put(clean);
        }
        return out.length() > 0 ? out : null;
    }

    /** hint 组装（前台 buildCkHint + normalizeCkSteps/Anchor + resolveCkDelayMs 同口径清洗）。 */
    static JSONObject buildHint(JSONObject st) {
        if (st == null) return null;
        try {
            String sel = st.optString("ckBtnSelector", "").trim();
            if (sel.length() > 200) sel = sel.substring(0, 200);
            String text = st.optString("ckBtnText", "").trim();
            if (text.length() > 40) text = text.substring(0, 40);
            JSONArray steps = new JSONArray();
            JSONArray rawSteps = st.optJSONArray("ckSteps");
            if (rawSteps != null) {
                for (int i = 0; i < rawSteps.length() && steps.length() < 4; i++) {
                    JSONObject it = rawSteps.optJSONObject(i);
                    if (it == null) continue;
                    String s = it.optString("sel", "").trim();
                    if (s.length() > 200) s = s.substring(0, 200);
                    String t = it.optString("text", "").trim();
                    if (t.length() > 40) t = t.substring(0, 40);
                    String kw = cleanWs(it.optString("kw", ""), 48);
                    String ctx = cleanWs(it.optString("ctx", ""), 80);
                    JSONObject pos = cleanPos(it.optJSONObject("pos"));
                    if (s.length() == 0 && t.length() == 0 && kw.length() == 0
                            && ctx.length() == 0 && pos == null) continue;
                    JSONObject step = new JSONObject();
                    step.put("sel", s);
                    step.put("text", t);
                    if (kw.length() > 0) step.put("kw", kw);
                    if (ctx.length() > 0) step.put("ctx", ctx);
                    if (pos != null) step.put("pos", pos);
                    steps.put(step);
                }
            }
            JSONObject anchor = cleanAnchor(st.optJSONObject("ckBtnAnchor"));
            JSONObject region = cleanRegion(st.optJSONObject("ckBtnRegion"));
            long delayMs = 0;
            double sec = st.optDouble("ckDelaySec", 0);
            if (!Double.isNaN(sec) && !Double.isInfinite(sec) && sec > 0) {
                delayMs = Math.min(30000L, Math.round(sec * 1000));
            }
            // 通用自适应：安全验证等待靠 ACT_JS 信号轮询，不逐站硬编码秒数。
            boolean needVisible = st.optBoolean("ckNeedVisible", false)
                    || st.optInt("ckNeedVisible", 0) != 0;
            JSONObject hint = new JSONObject();
            // 后台单站预算 60s（前台 webAct 38s）：离屏无窗口 attach，
            // Turnstile token 信号可能比前台慢，人机等待放宽到 25s，
            // 仍给点击+回执核验留足余量；前台 hint 不带此字段、默认 14s 不变。
            hint.put("chWaitSec", 25);
            if (sel.length() > 0) {
                hint.put("sel", sel); hint.put("selSrc", "ckBtnSelector");
                String selFrom = st.optString("ckBtnTextSrc", "").trim();
                if (selFrom.length() > 0) hint.put("selFrom", selFrom);
            }
            if (text.length() > 0) {
                hint.put("text", text); hint.put("textSrc", "ckBtnText");
                String textFrom = st.optString("ckBtnTextSrc", "").trim();
                if (textFrom.length() > 0) hint.put("textFrom", textFrom);
            }
            if (steps.length() > 0) hint.put("steps", steps);
            if (region != null) hint.put("region", region);
            if (anchor != null) {
                hint.put("anchor", anchor);
                if (anchor.optString("kw", "").length() > 0) {
                    hint.put("kwSrc", "ckBtnAnchor.kw");
                    String kwFrom = st.optString("ckAnchorKwSrc", "").trim();
                    if (kwFrom.length() > 0) hint.put("kwFrom", kwFrom);
                }
            }
            // ckDelaySec 由 Rust 单一 owner 真等（签到判定前已睡满），
            // 后台 hint 不再带 delayMs，防页面执行再等一遍双倍等待。
            if (needVisible) hint.put("needVisible", 1);
            JSONArray framePath = cleanFramePath(st.optJSONArray("ckFramePath"));
            if (framePath != null) hint.put("framePath", framePath);
            mergePluginHint(st, hint);
            return hint;
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Phase2 TierA：bgMeta plugin.hint 合并进后台 hint。用户字段优先
     * （hint 已有不覆盖），waitChallenge 钳 5-25s，readDomBalance 透传，
     * 未支持原语显式带 spUnsupported（调用方见之不执行页面点击）。
     * 降级/未开后台的包 hint 不进后台执行。
     */
    static void mergePluginHint(JSONObject st, JSONObject hint) {
        try {
            JSONObject plugin = st == null ? null : st.optJSONObject("plugin");
            if (plugin == null || hint == null) return;
            hint.put("spPackId", plugin.optString("id", ""));
            JSONArray unsupported = plugin.optJSONArray("unsupported");
            if (unsupported != null && unsupported.length() > 0) {
                hint.put("spUnsupported", unsupported);
            }
            if (!plugin.optBoolean("bgAllowed", false)) return;
            JSONObject ph = plugin.optJSONObject("hint");
            if (ph == null) return;
            String[] fillKeys = {"sel", "text", "steps", "anchor", "framePath",
                    "readBalance", "domBalanceSelector", "domBalanceScale",
                    "domBalanceCurrency", "waitChallengeMs"};
            for (String k : fillKeys) {
                if (!hint.has(k) && ph.has(k)) hint.put(k, ph.opt(k));
            }
            if (ph.optBoolean("needVisible", false)
                    || ph.optInt("needVisible", 0) != 0) {
                hint.put("needVisible", 1);
            }
            int chWait = ph.optInt("chWaitSec", 0);
            if (chWait > 0) {
                hint.put("chWaitSec", Math.max(5, Math.min(25, chWait)));
            }
        } catch (Exception ignored) {}
    }

    /** 后台有未支持原语时不得执行页面点击（显式 manual，未提交）。 */
    static boolean pluginUnsupportedBlocks(JSONObject st) {
        JSONObject plugin = st == null ? null : st.optJSONObject("plugin");
        if (plugin == null) return false;
        JSONArray unsupported = plugin.optJSONArray("unsupported");
        return unsupported != null && unsupported.length() > 0
                && !"api".equals(plugin.optString("mode", ""));
    }

    /**
     * Phase2 bgVerdict 策略门（纯判定，与 JS spBgVerdictPolicy 同口径）：
     * 降级/未开后台包的 done/already 自报不落戳；失效信号回传。
     */
    static JSONObject bgVerdictPolicy(JSONObject up) {
        JSONObject out = new JSONObject();
        try {
            if (up == null) {
                out.put("accept", true); out.put("invalidate", false);
                return out;
            }
            JSONObject plugin = up.optJSONObject("plugin");
            boolean invalidated = up.optBoolean("spInvalidated", false)
                    || (plugin != null && plugin.optBoolean("invalidated", false));
            if (invalidated) {
                out.put("accept", false); out.put("invalidate", true);
                return out;
            }
            String outcome = up.optString("outcome", "");
            boolean doneLike = up.optBoolean("checkinDone", false)
                    || "done".equals(outcome) || "already".equals(outcome)
                    || "checked-in".equals(outcome);
            boolean downgraded = plugin != null && plugin.optBoolean("downgraded", false);
            boolean bgOff = plugin != null && plugin.has("bgAllowed")
                    && !plugin.optBoolean("bgAllowed", false);
            out.put("accept", !(doneLike && (downgraded || bgOff)));
            out.put("invalidate", false);
        } catch (Exception ignored) {}
        return out;
    }

    /** 前台 ckClaimedText（01-core-bridge-state.js）同口径，含否定词拦截。 */
    private static boolean claimedText(String text) {
        if (text == null || text.length() == 0) return false;
        String low = text.toLowerCase(Locale.US);
        if (low.contains("not already") || low.contains("not checked") || low.contains("not claimed")
                || low.contains("not signed") || low.contains("unclaimed") || low.contains("not yet")
                || low.contains("haven't") || low.contains("has not") || low.contains("have not")) return false;
        if (text.contains("尚未") || text.contains("未签") || text.contains("未领取")
                || text.contains("未领") || text.contains("还没有") || text.contains("没签到")
                || text.contains("未打卡")) return false;
        if (low.contains("already checked") || low.contains("already claimed")
                || low.contains("already signed") || low.contains("already received")
                || low.contains("checked in already") || low.contains("claimed today")
                || low.contains("already_check") || low.contains("already_claimed")) return true;
        if (low.matches(".*(^|[^a-z])claimed([^a-z]|$).*")) return true;
        return text.contains("已签到") || text.contains("今日已签") || text.contains("已领取")
                || text.contains("已打卡") || text.contains("重复签到")
                || text.contains("明天再来") || text.contains("明日再来");
    }

    private static JSONObject verdict(String outcome, String reason, boolean pending,
                                      boolean ambiguous, boolean clearGuard, double amount) {
        JSONObject m = new JSONObject();
        try {
            m.put("outcome", outcome);
            m.put("reasonCode", reason);
            m.put("pageModePending", pending);
            m.put("ambiguous", ambiguous);
            m.put("clearGuard", clearGuard);
            if (amount > 0) m.put("amount", amount);
        } catch (Exception ignored) {}
        return m;
    }

    /** 强已签整句锚定（与前台 ckStrongAlreadyText 同口径）：子串不算强。 */
    static boolean strongAlreadyText(String text) {
        if (text == null) return false;
        String s = text.replaceAll("\\s+", " ").trim();
        if (s.length() == 0 || s.length() > 40) return false;
        if (s.length() > 24 && s.matches(".*[\\u4e00-\\u9fff].*")) return false;
        if (s.contains("尚未") || s.contains("未签到") || s.contains("未领取")
                || s.contains("昨日") || s.contains("昨天") || s.contains("明细")
                || s.contains("记录") || s.contains("历史") || s.contains("公告")
                || s.contains("说明") || s.contains("规则")) return false;
        String low = s.toLowerCase(Locale.US);
        if (low.contains("yesterday") || low.contains("unclaimed") || low.contains("not yet")) return false;
        String[] cn = {"今日已签到", "今日已领取", "今日已领", "已完成今日签到", "今日签到完成"};
        for (String pre : cn) {
            if (s.startsWith(pre)) {
                String rest = s.substring(pre.length());
                return rest.length() <= 10 && (rest.length() == 0
                        || "，。,.!！:：+＋ ".contains(rest.substring(0, 1)));
            }
        }
        String[] en = {"already checked in today", "already claimed today",
                "checked in today", "claimed today's reward"};
        for (String pre : en) {
            if (low.startsWith(pre)) {
                String rest = s.substring(pre.length());
                return rest.length() <= 10 && (rest.length() == 0
                        || " ,.!".contains(rest.substring(0, 1)));
            }
        }
        return false;
    }

    /**
     * ACT_JS 原始结果 -> 后台签到判定。amount 为接口回执金额（quota 已折算），
     * 币种分账由调用方按站类型处理。clicked 未确认时调用方还可做余额 delta
     * 二次核验（deltaCredited），核验通过改判 done、失效改判 expired。
     */
    static JSONObject mapResult(JSONObject act, double quotaPerUnit) {
        if (act == null) {
            return verdict("manual", "page_exec_timeout", true, true, false, 0);
        }
        boolean clicked = act.optBoolean("clicked", false);
        if (act.optBoolean("needRegion", false) && !clicked) {
            // 自定义全等未找到且无已存区域：后台不猜点，清守卫回落前台圈选。
            return verdict("manual", "page_exec_mismatch", true, false, true, 0);
        }
        if (act.optBoolean("needLogin", false)) {
            if (clicked && act.optBoolean("httpAuthRejected", false)) {
                return verdict("expired", "page_exec_relogin", true, false, true, 0);
            }
            return clicked
                    ? verdict("expired", "page_exec_relogin", true, true, false, 0)
                    : verdict("expired", "page_exec_relogin", false, false, true, 0);
        }
        String netErr = act.optString("netErr", "");
        String netErrLow = netErr.toLowerCase(Locale.US);
        boolean humanErr = netErrLow.contains("turnstile") || netErrLow.contains("captcha")
                || netErr.contains("安全验证") || netErr.contains("人机");
        if (act.optBoolean("challenge", false) || humanErr) {
            // 点击后撞人机：提交可能已发出，保留守卫防双提；未点击可清。
            return verdict("manual", "page_exec_human", true, clicked, !clicked, 0);
        }
        if (act.optBoolean("timeout", false) || act.optString("error", "").length() > 0
                || act.optBoolean("cancelled", false) || act.optBoolean("aborted", false)) {
            // abort/取消=客户端放弃等待，不证明服务端未处理：除明确
            // preClick 外一律 ambiguous，标记传导降级决策绝不双提。
            if (act.optBoolean("preClick", false)) {
                // 明确未注入/未点击（加载失败、跨源落页、创建失败）：清守卫回落前台。
                return verdict("manual", "page_exec_mismatch", true, false, true, 0);
            }
            // 结果未知：可能已点击提交，ambiguous 保留守卫，绝不自动重提。
            return verdict("manual", "page_exec_timeout", true, true, false, 0);
        }
        if (clicked) {
            double qpu = quotaPerUnit > 0 ? quotaPerUnit : 500000.0;
            double netQuota = act.optDouble("netQuota", 0);
            double netAmt = act.optDouble("netAmt", 0);
            double netPts = act.optDouble("netPts", 0);
            boolean isPoints = false;
            double amount = netQuota > 0 ? netQuota / qpu : (netAmt > 0 ? netAmt : 0);
            if (amount <= 0 && netPts > 0) {
                amount = netPts;
                isPoints = true;
            }
            boolean netOk = act.optBoolean("netOk", false);
            boolean successHint = act.optBoolean("successHint", false);
            if ((netOk || successHint) && amount > 0) {
                JSONObject m = verdict("done", "page_exec_done", false, false, true, amount);
                try {
                    m.put("netOk", netOk);
                    if (isPoints) m.put("isPoints", true);
                    // successHint 单独证据弱于前台：调用方须余额 delta 核验后才落戳。
                    if (!netOk) m.put("needsBalanceVerify", true);
                } catch (Exception ignored) {}
                return m;
            }
            if (act.optBoolean("netAlready", false) && !netOk && !successHint
                    && claimedText(act.optString("text", ""))) {
                // already 须签到类接口回执（优先读只读 netAlUrl，兼容 Turnstile 场景下 netReq 被有意清空），防非签到接口误判。
                JSONObject nr = act.optJSONObject("netReq");
                String nrUrl = act.optString("netAlUrl", "");
                if (nrUrl == null || nrUrl.length() == 0) {
                    nrUrl = nr != null ? nr.optString("url", "") : "";
                }
                nrUrl = nrUrl != null ? nrUrl.toLowerCase(java.util.Locale.US) : "";
                if (nrUrl.contains("check") || nrUrl.contains("sign") || nrUrl.contains("claim")
                        || nrUrl.contains("reward") || nrUrl.contains("welfare")
                        || nrUrl.contains("attendance") || nrUrl.contains("daily")
                        || nrUrl.contains("bonus") || nrUrl.contains("qiandao")) {
                    return verdict("already", "page_exec_already", false, false, true, 0);
                }
                JSONObject m = verdict("manual", "page_exec_unconfirmed", true, true, false, 0);
                try { m.put("needsBalanceVerify", true); } catch (Exception ignored) {}
                return m;
            }
            if (netErr.length() > 0 && !netOk) {
                // 与前台同口径：netErr（含 5xx）不清守卫，服务端可能已处理。
                return verdict("manual", "page_exec_failed", true, true, false, 0);
            }
            if (act.optInt("netHits", -1) == 0 && !netOk && !successHint) {
                // C2: clicked 无论 netHits 都不清守卫（请求可能未被观测），
                // ambiguous 待余额/状态核验，与前台 ckPageAct 同口径。
                JSONObject m0 = verdict("manual", "page_exec_unconfirmed", true, true, false, 0);
                try { m0.put("needsBalanceVerify", true); } catch (Exception ignored) {}
                return m0;
            }
            // 已点击但无金额回执：待余额 delta 二次核验，未核实前 ambiguous。
            JSONObject m = verdict("manual", "page_exec_unconfirmed", true, true, false, amount);
            try { m.put("needsBalanceVerify", true); } catch (Exception ignored) {}
            return m;
        }
        /* R1：只认结构判定 strongStruct，文本层不得覆盖显式 false。 */
        if (act.optBoolean("strongAlready", false)
                && act.optBoolean("strongStruct", false)) {
            // 强证据：结构判定（控件/状态区整句强文案+无任何可点签到钮，
            // ACT strongAlreadyStruct）才同步已签；全文子串/公告/历史/
            // 禁用「已领取」不算。弱 already/alreadyHint 不在此列。
            return verdict("already", "page_exec_already", false, false, true, 0);
        }
        // 未点击：弱 already/alreadyHint 只是页面信号，无流水核实不落戳。
        return verdict("manual", "page_exec_mismatch", true, false, true, 0);
    }
}
