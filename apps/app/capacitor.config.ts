import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  // Placeholder until the company and its domain exist. It cannot change after the first
  // store upload, so settle it in the release ticket (#145).
  appId: 'mx.tamal.app',
  appName: 'Tamal',
  webDir: 'dist',
  plugins: {
    CapacitorSQLite: {
      // The local database is the app's own data, not a document of the person: it lives in
      // Library, out of the Files app, where iOS keeps what an app needs to work.
      iosDatabaseLocation: 'Library/CapacitorDatabase',
    },
  },
};

export default config;
