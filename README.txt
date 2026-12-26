TuniSmart AI Shopper — Android wrapper project

This project wraps your supplied HTML app in an Android WebView so it can be installed as an Android app.

BUILD THE APK
1. Install Android Studio on a computer.
2. Open this folder (TuniSmartAndroid) in Android Studio.
3. Allow Gradle sync and install the Android SDK Platform 35 if prompted.
4. Choose Build > Build Bundle(s) / APK(s) > Build APK(s).
5. Android Studio creates the APK at:
   app/build/outputs/apk/debug/app-debug.apk
6. Copy app-debug.apk to your Android phone, open it, and allow installation from that source.

NOTES
- The HTML app is bundled locally inside the APK.
- Price edits and other localStorage data stay on the device.
- Internet is needed for the app's online AI/search requests and for its externally hosted Tailwind/Google Fonts assets.
- This is a project source package, not a precompiled APK. This environment does not have the Android SDK/Gradle build toolchain needed to compile and sign an APK.
