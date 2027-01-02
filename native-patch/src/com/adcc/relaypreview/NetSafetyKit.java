package com.adcc.relaypreview;

import android.content.Context;
import android.os.Build;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.URL;
import java.net.UnknownHostException;
import java.util.List;
import java.util.Locale;

/**
 * Deep SSRF, literal-IP, DNS-rebinding & VPN-station network safety boundary (ADR-008).
 */
final class NetSafetyKit {
    private NetSafetyKit() {}

    private static boolean isDisallowedIpv4Bytes(int a, int b, int c, int d) {
        if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return true;
        if (a == 0 || a == 10 || a == 127) return true;
        if (a == 100 && b >= 64 && b <= 127) return true;
        if (a == 169 && b == 254) return true;
        if (a == 172 && b >= 16 && b <= 31) return true;
        if (a == 192 && b == 0 && c == 0) return true;
        if (a == 192 && b == 0 && c == 2) return true;
        if (a == 192 && b == 88 && c == 99) return true;
        if (a == 192 && b == 168) return true;
        if (a == 198 && (b == 18 || b == 19)) return true;
        if (a == 198 && b == 51 && c == 100) return true;
        if (a == 203 && b == 0 && c == 113) return true;
        if (a >= 224) return true;
        return false;
    }

    private static boolean isDisallowedIpAddress(InetAddress addr) {
        if (addr == null) return true;
        if (addr.isAnyLocalAddress() || addr.isLoopbackAddress() || addr.isLinkLocalAddress()
                || addr.isSiteLocalAddress() || addr.isMulticastAddress()) return true;
        byte[] raw = addr.getAddress();
        if (raw == null) return true;
        if (raw.length == 4) return isDisallowedIpv4Bytes(raw[0] & 0xFF, raw[1] & 0xFF, raw[2] & 0xFF, raw[3] & 0xFF);
        if (raw.length == 16) {
            int b0 = raw[0] & 0xFF, b1 = raw[1] & 0xFF, b2 = raw[2] & 0xFF, b3 = raw[3] & 0xFF;
            if ((b0 & 0xFE) == 0xFC) return true;
            if (b0 == 0xFE && (b1 & 0xC0) == 0x80) return true;
            if (b0 == 0xFE && (b1 & 0xC0) == 0xC0) return true;
            if (b0 == 0xFF) return true;
            if (b0 == 0x01 && b1 == 0x00 && b2 == 0x00 && b3 == 0x00) return true;
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x0D && b3 == 0xB8) return true;
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00) return true;
            if (b0 == 0x20 && b1 == 0x02) return isDisallowedIpv4Bytes(raw[2] & 0xFF, raw[3] & 0xFF, raw[4] & 0xFF, raw[5] & 0xFF);
            if (b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B) {
                if ((raw[4] & 0xFF) == 0 && (raw[5] & 0xFF) == 1) return true;
                return isDisallowedIpv4Bytes(raw[12] & 0xFF, raw[13] & 0xFF, raw[14] & 0xFF, raw[15] & 0xFF);
            }
            boolean first10Zero = true;
            for (int i = 0; i < 10; i++) { if (raw[i] != 0) { first10Zero = false; break; } }
            if (first10Zero) {
                int b10 = raw[10] & 0xFF, b11 = raw[11] & 0xFF;
                if ((b10 == 0xFF && b11 == 0xFF) || (b10 == 0x00 && b11 == 0x00)) {
                    if (b10 == 0x00 && b11 == 0x00) return true;
                    return isDisallowedIpv4Bytes(raw[12] & 0xFF, raw[13] & 0xFF, raw[14] & 0xFF, raw[15] & 0xFF);
                }
            }
            boolean first8Zero = true;
            for (int i = 0; i < 8; i++) { if (raw[i] != 0) { first8Zero = false; break; } }
            if (first8Zero && (raw[8] & 0xFF) == 0 && (raw[9] & 0xFF) == 0 && (raw[10] & 0xFF) == 0xFF && (raw[11] & 0xFF) == 0xFF) {
                return isDisallowedIpv4Bytes(raw[12] & 0xFF, raw[13] & 0xFF, raw[14] & 0xFF, raw[15] & 0xFF);
            }
            return false;
        }
        return true;
    }

    public static boolean isDisallowedHostLiteral(String rawHost) {
        if (rawHost == null) return true;
        String h = rawHost.trim().toLowerCase(Locale.US);
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        while (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        if (h.length() == 0) return true;
        for (int i = 0; i < h.length(); i++) {
            char ch = h.charAt(i);
            if (ch <= 0x20 || ch == '/' || ch == '\\' || ch == '@' || ch == '%' || ch == '?' || ch == '#') return true;
        }
        if ("localhost".equals(h) || "localhost.localdomain".equals(h)
                || "ip6-localhost".equals(h) || "ip6-loopback".equals(h)
                || "metadata".equals(h) || "metadata.google.internal".equals(h) || "instance-data".equals(h)
                || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".localdomain")
                || h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home.arpa") || h.endsWith(".arpa")) return true;
        if (h.contains(":")) {
            // IPv6 literal: parse without DNS and apply the same private/
            // loopback/link-local rules (previously ::1 slipped through).
            try {
                InetAddress addr = InetAddress.getByName(h);
                if (addr.getAddress() != null && addr.getAddress().length == 16) {
                    return isDisallowedIpAddress(addr);
                }
                return true;
            } catch (Exception e) {
                return true;
            }
        }
        if (!h.contains(":")) {
            String[] parts = h.split("\\.", -1);
            boolean allNumeric = parts.length >= 1 && parts.length <= 4;
            for (int i = 0; allNumeric && i < parts.length; i++) {
                String p = parts[i];
                if (p.length() == 0) { allNumeric = false; break; }
                if (!p.matches("^(?:0x[0-9a-f]+|0[0-7]+|[0-9]+)$")) allNumeric = false;
            }
            if (allNumeric) {
                if (parts.length != 4) return true;
                int[] oct = new int[4];
                for (int i = 0; i < 4; i++) {
                    String p = parts[i];
                    if (p.startsWith("0x") || (p.length() > 1 && p.startsWith("0"))) return true;
                    try { oct[i] = Integer.parseInt(p, 10); } catch (Exception e) { return true; }
                    if (oct[i] < 0 || oct[i] > 255) return true;
                }
                return isDisallowedIpv4Bytes(oct[0], oct[1], oct[2], oct[3]);
            }
        }
        return false;
    }

    private static boolean hasEffectiveProxy(Context ctx, URL u) {
        try {
            Proxy explicit = MirrorNativeKit.resolveProxyForUrl(ctx, u.toString());
            if (explicit != null && explicit.type() != Proxy.Type.DIRECT) return true;
            boolean explicitDirect = (explicit != null && explicit.type() == Proxy.Type.DIRECT);
            if (!explicitDirect) {
                ProxySelector ps = ProxySelector.getDefault();
                if (ps != null) {
                    List<Proxy> proxies = ps.select(u.toURI());
                    if (proxies != null) {
                        for (Proxy p : proxies) { if (p != null && p.type() != Proxy.Type.DIRECT) return true; }
                    }
                }
                String hp = System.getProperty("https.proxyHost");
                String htp = System.getProperty("http.proxyHost");
                String sp = System.getProperty("socksProxyHost");
                if ((hp != null && hp.trim().length() > 0)
                        || (htp != null && htp.trim().length() > 0)
                        || (sp != null && sp.trim().length() > 0)) {
                    return true;
                }
            }
            if (ctx != null) {
                android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                        ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    if (!explicitDirect && Build.VERSION.SDK_INT >= 23) {
                        android.net.ProxyInfo defProxy = cm.getDefaultProxy();
                        if (defProxy != null && defProxy.getHost() != null && defProxy.getHost().trim().length() > 0 && defProxy.getPort() > 0) {
                            return true;
                        }
                    }
                    // [PERMANENT CONTRACT — DO NOT REMOVE AS AN SSRF "FIX"]
                    // Android proxy apps (Clash/Mihomo/V2Ray/Sing-box/Shadowrocket) route via
                    // VpnService (TRANSPORT_VPN) without setting a system HTTP proxy. Their
                    // Fake-IP / TUN DNS (e.g. 198.18/15, 172.18/19.x.x, 10.x.x.x, fc00::/7)
                    // and domain-based sniffing rules break connectivity tests if we run local
                    // private-IP DNS blocks or force raw IP pinning. Literal-IP SSRF checks
                    // (isDisallowedHostLiteral) still block direct private/loopback URLs for
                    // non-station requests. Enforced by scripts/impeccable-ui-audit.py.
                    if (!explicitDirect && Build.VERSION.SDK_INT >= 23) {
                        android.net.Network activeNet = cm.getActiveNetwork();
                        if (activeNet != null) {
                            android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(activeNet);
                            if (caps != null && caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) {
                                return true;
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    private static boolean isFakeIpAddress(InetAddress addr) {
        if (addr == null) return false;
        byte[] raw = addr.getAddress();
        if (raw == null) return false;
        if (raw.length == 4) {
            return (raw[0] & 0xFF) == 198 && ((raw[1] & 0xFF) == 18 || (raw[1] & 0xFF) == 19);
        }
        if (raw.length == 16) {
            int b0 = raw[0] & 0xFF, b1 = raw[1] & 0xFF, b2 = raw[2] & 0xFF;
            if (b0 == 0xFC && b1 == 0x00 && (b2 & 0xC0) == 0x00) return true;
            boolean z10 = true;
            for (int i = 0; i < 10; i++) { if (raw[i] != 0) { z10 = false; break; } }
            if (z10 && (raw[10] & 0xFF) == 0xFF && (raw[11] & 0xFF) == 0xFF) {
                return (raw[12] & 0xFF) == 198 && ((raw[13] & 0xFF) == 18 || (raw[13] & 0xFF) == 19);
            }
        }
        return false;
    }

    public static InetAddress validatePublicUrl(Context ctx, String rawUrl) throws Exception {
        if (!MirrorNativeKit.isHttpOrHttpsUrl(rawUrl)) throw new SecurityException("仅允许访问 http:// 或 https:// 公网地址");
        URL u = new URL(rawUrl.trim());
        String scheme = u.getProtocol() == null ? "" : u.getProtocol().toLowerCase(Locale.US);
        if (!"http".equals(scheme) && !"https".equals(scheme)) throw new SecurityException("不支持的协议：" + scheme);
        if (u.getUserInfo() != null && u.getUserInfo().length() > 0) throw new SecurityException("安全拦截：URL 禁止包含凭据片段");
        int port = u.getPort();
        if (port != -1 && (port < 1 || port > 65535)) throw new SecurityException("无效端口：" + port);
        String rawHost = u.getHost();
        if (isDisallowedHostLiteral(rawHost)) throw new SecurityException("安全拦截：禁止访问本机、私网或保留地址 (" + rawHost + ")");
        String cleanHost = rawHost.trim();
        if (cleanHost.startsWith("[") && cleanHost.endsWith("]")) cleanHost = cleanHost.substring(1, cleanHost.length() - 1);
        boolean usesProxy = hasEffectiveProxy(ctx, u);
        // v4.0.66: with a proxy the target resolves remotely; local DNS may
        // return fake-ip (198.18/15) or hijacked answers that say nothing
        // about the real target. Skip the local resolution check entirely
        // (literal-host check above still applies).
        if (usesProxy) return null;
        try {
            InetAddress[] resolved = InetAddress.getAllByName(cleanHost);
            if (resolved == null || resolved.length == 0) throw new UnknownHostException("域名解析为空: " + cleanHost);
            boolean sawFakeIp = false;
            for (InetAddress ip : resolved) {
                if (isFakeIpAddress(ip)) { sawFakeIp = true; continue; }
                if (isDisallowedIpAddress(ip)) throw new SecurityException("安全拦截：目标域名解析到本机/私网/保留地址 (" + cleanHost + ")");
            }
            return sawFakeIp ? null : resolved[0];
        } catch (SecurityException se) {
            throw se;
        } catch (UnknownHostException uhe) {
            throw uhe;
        }
    }

    /** J-18: private/LAN allow decision is the native opt-in gate only
     *  (DB row + meta privateHostOptInOrigins + first-allow unlocked).
     *  The former bgMeta snapshot fallback is deleted: JS-written meta alone
     *  can no longer allow a LAN origin. Public origins return false here
     *  (allowPrivate=false) and are validated as public by Rust/Java. */
    public static boolean isUserConfiguredStationUrl(Context ctx, String rawUrl) {
        return MirrorNativeKit.privateHostGate(ctx, rawUrl, null);
    }

    /** J-18 narrowed VPN/proxy allow: only a user-configured station
     *  origin (stations DB row) may pass allowPrivate while a VPN/TUN or
     *  proxy is active, so TUN DNS answers in CGNAT/ULA ranges do not
     *  break configured stations. Arbitrary public hostnames get NO
     *  blanket allow: they go to Rust with allowPrivate=false, where
     *  SafeDnsResolver filters per resolved address — Fake-IP answers
     *  (198.18/15, sing-box fc00::/18, mihomo fdfe:dcba:9876::/64) pass,
     *  true private/LAN answers (192.168/10/172.16/ULA/CGNAT) are
     *  filtered or blocked, closing DNS rebinding to the LAN. Literal
     *  private hosts stay strictly gated by privateHostGate. */
    public static boolean isVpnConfiguredStationAllowed(Context ctx, String rawUrl) {
        if (ctx == null || rawUrl == null) return false;
        String host = MirrorNativeKit.hostOfUrl(rawUrl);
        if (host.length() == 0 || isDisallowedHostLiteral(host)) return false;
        if (!MirrorNativeKit.isConfiguredStationOrigin(ctx, rawUrl)) return false;
        try {
            if (android.os.Build.VERSION.SDK_INT >= 23) {
                android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                        ctx.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    android.net.Network nw = cm.getActiveNetwork();
                    if (nw != null) {
                        android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(nw);
                        if (caps != null && caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) {
                            return true;
                        }
                    }
                    android.net.ProxyInfo dp = cm.getDefaultProxy();
                    if (dp != null && dp.getHost() != null && dp.getHost().trim().length() > 0 && dp.getPort() > 0) {
                        return true;
                    }
                }
            }
        } catch (Throwable ignored) {}
        try {
            String spec = RustCoreBridge.resolveProxySpec(ctx, rawUrl);
            if (spec != null && spec.length() > 0 && !"direct".equalsIgnoreCase(spec)) return true;
        } catch (Throwable ignored) {}
        return false;
    }
}
