package com.adcc.relaypreview;

import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebView;

import androidx.webkit.Profile;
import androidx.webkit.ProfileStore;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public final class WebViewProfileBridge {

    private static final String PROFILE_PREFIX = "jz_";
    private static final ConcurrentHashMap<String, CookieManager> PROFILE_CM_CACHE =
            new ConcurrentHashMap<String, CookieManager>();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());

    private WebViewProfileBridge() {}

    public static boolean isMultiProfileSupported() {
        try {
            return WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE);
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static String profileNameForAccount(String acctKey) {
        if (acctKey == null) return Profile.DEFAULT_PROFILE_NAME;
        String clean = acctKey.trim();
        if (clean.length() == 0) return Profile.DEFAULT_PROFILE_NAME;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(clean.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(24);
            final char[] digits = "0123456789abcdef".toCharArray();
            for (int i = 0; i < 12; i++) {
                int v = digest[i] & 0xFF;
                hex.append(digits[v >>> 4]);
                hex.append(digits[v & 0x0F]);
            }
            return PROFILE_PREFIX + hex.toString();
        } catch (Throwable ignored) {
            return Profile.DEFAULT_PROFILE_NAME;
        }
    }

    public static CookieManager attachProfileAndGetCookieManager(WebView webView, String acctKey) {
        CookieManager fallback = CookieManager.getInstance();
        if (webView == null || acctKey == null || acctKey.trim().length() == 0 || !isMultiProfileSupported()) {
            return fallback;
        }
        try {
            String name = profileNameForAccount(acctKey);
            if (Profile.DEFAULT_PROFILE_NAME.equals(name)) return fallback;
            WebViewCompat.setProfile(webView, name);
            Profile p = null;
            try {
                p = WebViewCompat.getProfile(webView);
            } catch (Throwable ignoredGetProf) {}
            if (p == null) {
                p = ProfileStore.getInstance().getOrCreateProfile(name);
            }
            CookieManager pcm = (p != null) ? p.getCookieManager() : null;
            if (pcm != null) {
                PROFILE_CM_CACHE.put(name, pcm);
                return pcm;
            }
            return fallback;
        } catch (Throwable ignored) {
            return fallback;
        }
    }

    public static boolean attachProfileIfSupported(WebView webView, String acctKey) {
        CookieManager fallback = CookieManager.getInstance();
        CookieManager bound = attachProfileAndGetCookieManager(webView, acctKey);
        return bound != null && bound != fallback;
    }

    public static CookieManager getCookieManagerForAccount(String acctKey, final boolean createIfMissing) {
        if (acctKey == null || acctKey.trim().length() == 0 || !isMultiProfileSupported()) {
            return null;
        }
        final String name = profileNameForAccount(acctKey);
        if (Profile.DEFAULT_PROFILE_NAME.equals(name)) return null;
        CookieManager cached = PROFILE_CM_CACHE.get(name);
        if (cached != null) return cached;

        if (Looper.myLooper() == Looper.getMainLooper()) {
            return fetchProfileCmOnUiThread(name, createIfMissing);
        }

        final CookieManager[] holder = new CookieManager[1];
        final CountDownLatch latch = new CountDownLatch(1);
        MAIN_HANDLER.post(new Runnable() {
            @Override
            public void run() {
                try {
                    holder[0] = fetchProfileCmOnUiThread(name, createIfMissing);
                } finally {
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(1500L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        return holder[0];
    }

    private static CookieManager fetchProfileCmOnUiThread(String name, boolean createIfMissing) {
        try {
            ProfileStore store = ProfileStore.getInstance();
            Profile p = createIfMissing ? store.getOrCreateProfile(name) : store.getProfile(name);
            CookieManager pcm = (p != null) ? p.getCookieManager() : null;
            if (pcm != null) {
                PROFILE_CM_CACHE.put(name, pcm);
            }
            return pcm;
        } catch (Throwable ignored) {
            return null;
        }
    }

    public static boolean deleteProfileForAccount(String acctKey) {
        if (acctKey == null || acctKey.trim().length() == 0 || !isMultiProfileSupported()) {
            return false;
        }
        final String name = profileNameForAccount(acctKey);
        if (Profile.DEFAULT_PROFILE_NAME.equals(name)) return false;
        PROFILE_CM_CACHE.remove(name);
        if (Looper.myLooper() == Looper.getMainLooper()) {
            try {
                return ProfileStore.getInstance().deleteProfile(name);
            } catch (Throwable ignored) {
                return false;
            }
        }
        MAIN_HANDLER.post(new Runnable() {
            @Override
            public void run() {
                try {
                    ProfileStore.getInstance().deleteProfile(name);
                } catch (Throwable ignored) {}
            }
        });
        return true;
    }

    public static List<String> listIsolatedProfiles() {
        final List<String> out = new ArrayList<String>();
        if (!isMultiProfileSupported()) return out;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            try {
                for (String n : ProfileStore.getInstance().getAllProfileNames()) {
                    if (n != null && n.startsWith(PROFILE_PREFIX)) out.add(n);
                }
            } catch (Throwable ignored) {}
            return out;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        MAIN_HANDLER.post(new Runnable() {
            @Override
            public void run() {
                try {
                    for (String n : ProfileStore.getInstance().getAllProfileNames()) {
                        if (n != null && n.startsWith(PROFILE_PREFIX)) out.add(n);
                    }
                } catch (Throwable ignored) {}
                finally {
                    latch.countDown();
                }
            }
        });
        try {
            latch.await(1500L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        return out;
    }
}
