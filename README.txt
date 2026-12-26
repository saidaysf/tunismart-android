TuniSmart AI Shopper — Free online APK build

You do NOT need Android Studio. This project is configured to build its APK for free using GitHub Actions.

ONE-TIME SETUP
1. Create or sign in to a free GitHub account: https://github.com
2. Create a NEW repository (for example, tunismart-android). You can keep it Private.
3. Extract this ZIP on your computer.
4. Upload the CONTENTS of the extracted TuniSmartAndroid folder into the repository's main branch.
   IMPORTANT: Include the hidden .github folder. It contains .github/workflows/build-apk.yml.
   On GitHub, use Add file > Upload files. If your browser does not upload the hidden .github folder,
   create the file manually using Add file > Create new file and name it:
       .github/workflows/build-apk.yml
   Then paste the contents of the build-apk.yml file from this project.
5. Commit the files to the main branch. The workflow should start automatically after the push.
6. In your repository, open the Actions tab and select "Build TuniSmart Android APK".
7. Wait for the run to finish with a green check. Open that run and scroll to Artifacts.
8. Download "TuniSmart-debug-apk". Extract the downloaded artifact ZIP; inside is app-debug.apk.
9. Send app-debug.apk to your Android phone, open it, and allow installation if Android asks.

TO BUILD AGAIN LATER
Open Actions > Build TuniSmart Android APK > Run workflow.

NOTES
- The APK is a debug APK suitable for personal installation/testing. It is not a Play Store release.
- The HTML app is bundled locally inside the APK. The app's locally saved data stays on the device.
- Internet is required for online AI/search requests and externally hosted Tailwind/Google Fonts assets.
- Keep the GitHub repository private if you do not want the source code publicly visible.
- GitHub Actions usage is free within GitHub's current included usage limits; GitHub may change its limits.
