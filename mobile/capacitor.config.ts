import type { CapacitorConfig } from '@capacitor/cli';

// Optional HTTPS origin for testing the connected website inside the app.
// Leave unset for the normal bundled frontend build.
const preview = process.env.SWASTHYAM_MOBILE_PREVIEW_URL?.trim();
const url = preview ? new URL(preview) : undefined;
if (url && (url.protocol !== 'https:' || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash)) {
  throw new Error('SWASTHYAM_MOBILE_PREVIEW_URL must be an HTTPS origin.');
}

const config: CapacitorConfig = {
  appId: 'com.swastika8.swasthyam',
  appName: 'Swasthyam',
  webDir: 'www',
  backgroundColor: '#f8f6ef',
  loggingBehavior: 'debug',
  server: {
    androidScheme: 'https',
    ...(url ? { url: url.origin } : {})
  }
};

export default config;
