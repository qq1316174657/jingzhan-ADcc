package com.adcc.relaypreview;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;

import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;

import java.util.Arrays;
import java.util.List;

public final class CustomTabsLauncher {

    private static final List<String> PREFERRED_PACKAGES = Arrays.asList(
            "com.android.chrome",
            "com.chrome.beta",
            "com.chrome.dev",
            "com.microsoft.emmx",
            "org.mozilla.firefox"
    );

    private CustomTabsLauncher() {}

    public static boolean open(Context ctx, String url, boolean darkMode, boolean preferChrome) {
        if (ctx == null || !MirrorNativeKit.isHttpOrHttpsUrl(url)) return false;
        try {
            String pkg = preferChrome
                    ? CustomTabsClient.getPackageName(ctx, PREFERRED_PACKAGES, true)
                    : CustomTabsClient.getPackageName(ctx, null, false);
            if (pkg == null || pkg.trim().length() == 0) {
                pkg = CustomTabsClient.getPackageName(ctx, PREFERRED_PACKAGES, false);
            }
            if (pkg == null || pkg.trim().length() == 0) return false;

            int lightBar = Color.parseColor("#F4F6FB");
            int darkBar = Color.parseColor("#000000");

            CustomTabColorSchemeParams lightParams = new CustomTabColorSchemeParams.Builder()
                    .setToolbarColor(lightBar)
                    .setNavigationBarColor(lightBar)
                    .build();
            CustomTabColorSchemeParams darkParams = new CustomTabColorSchemeParams.Builder()
                    .setToolbarColor(darkBar)
                    .setNavigationBarColor(darkBar)
                    .build();

            CustomTabsIntent customTabsIntent = new CustomTabsIntent.Builder()
                    .setColorScheme(darkMode ? CustomTabsIntent.COLOR_SCHEME_DARK : CustomTabsIntent.COLOR_SCHEME_LIGHT)
                    .setDefaultColorSchemeParams(darkMode ? darkParams : lightParams)
                    .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_LIGHT, lightParams)
                    .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_DARK, darkParams)
                    .setShowTitle(true)
                    .setUrlBarHidingEnabled(true)
                    .setShareState(CustomTabsIntent.SHARE_STATE_ON)
                    .build();

            customTabsIntent.intent.setPackage(pkg);
            if (!(ctx instanceof Activity)) {
                customTabsIntent.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            }
            customTabsIntent.launchUrl(ctx, Uri.parse(url));
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }
}
