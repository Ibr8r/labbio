import type { ExpoConfig } from "expo/config";

// development / preview builds install next to the store app and never share its identity
const variant = process.env.APP_VARIANT ?? "development";
const suffix = variant === "production" ? "" : variant === "preview" ? ".preview" : ".dev";
const BASE_ID = "app.labbio.mobile"; // to confirm before the first store upload: it cannot change afterwards

const config: ExpoConfig = {
  name: variant === "production" ? "labbio" : `labbio (${variant})`,
  slug: "labbio",
  scheme: "labbio",
  version: "0.1.0",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  icon: "./assets/images/logo.png",
  ios: {
    bundleIdentifier: `${BASE_ID}${suffix}`,
    supportsTablet: true,
    infoPlist: { ITSAppUsesNonExemptEncryption: false, CFBundleAllowMixedLocalizations: true },
  },
  android: {
    package: `${BASE_ID}${suffix}`,
    // session and drafts stay out of cloud backups
    allowBackup: false,
    adaptiveIcon: { foregroundImage: "./assets/images/logo.png", backgroundColor: "#ffffff" },
  },
  web: { bundler: "metro", output: "single" },
  plugins: [
    "expo-router",
    ["expo-localization", { supportsRTL: true }],
    ["expo-secure-store", { configureAndroidBackup: true, faceIDPermission: "Use Face ID to open your saved labbio session." }],
    ["expo-local-authentication", { faceIDPermission: "Use Face ID to open your saved labbio session." }],
    [
      "expo-image-picker",
      {
        cameraPermission: "labbio uses the camera to add photos to your requests.",
        photosPermission: "labbio opens your photos so you can add them to your requests.",
        microphonePermission: false,
      },
    ],
    ["expo-splash-screen", { image: "./assets/images/logo.png", imageWidth: 140, backgroundColor: "#f6f7f9", dark: { backgroundColor: "#15181d" } }],
  ],
  experiments: { typedRoutes: true },
};

export default config;
