-keep class com.adcc.relaypreview.RustCoreBridge { *; }
-keep class com.adcc.relaypreview.RustCoreBridge$* { *; }
-keep class com.adcc.relaypreview.MirrorNativeKit { *; }
-keep class com.adcc.relaypreview.MirrorDbHelper { *; }
-keep class com.adcc.relaypreview.LoginActivity { *; }
-keep class com.adcc.relaypreview.MainActivity { *; }
-keep class com.adcc.relaypreview.WebViewProfileBridge { *; }
-keep class com.adcc.relaypreview.CustomTabsLauncher { *; }
-keep class com.adcc.relaypreview.MirrorWorkScheduler { *; }
-keep class com.adcc.relaypreview.MirrorBgWorker { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
