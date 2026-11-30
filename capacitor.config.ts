import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.futurechange.app",
  appName: "FutureChange",
  webDir: "apps/web/dist",
  bundledWebRuntime: false,
  android: { allowMixedContent: false },
  server: { androidScheme: "https" }
};

export default config;
