import type { CapacitorConfig } from '@capacitor/cli';

// The phone apps (Google Play and App Store) use the same app as the website, built into `dist`.
const config: CapacitorConfig = {
  appId: 'com.diasporaconnectt.app',
  appName: 'Diaspora Connect',
  webDir: 'dist',
  android: {
    // the app is not drawn under the status bar or the navigation buttons
    adjustMarginsForEdgeToEdge: 'auto',
  },
  ios: {
    contentInset: 'automatic',
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      backgroundColor: '#ffffff',
      showSpinner: false,
    },
  },
};

export default config;
