import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.ciphervault.app",
  appName: "CipherVault",
  webDir: "out",
  server: {
    androidScheme: "https",
  },
};

export default config;
