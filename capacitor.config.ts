import type { CapacitorConfig } from '@capacitor/cli';
const config: CapacitorConfig = {
  appId: 'com.mzhou.go2pocket', appName: 'Go2 Pocket', webDir: 'dist',
  // Capacitor debug logging otherwise prints plugin responses, including credentials.
  ios: { contentInset: 'never', backgroundColor: '#f5f5f0', allowsInlineMediaPlayback: true, loggingBehavior: 'none' },
  android: { backgroundColor: '#f5f6f2', adjustMarginsForEdgeToEdge: 'auto' },
  plugins: { CapacitorHttp: { enabled: false }, Keyboard: { resize: 'body' } },
};
export default config;
