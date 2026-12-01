import { registerPlugin } from '@capacitor/core';

/**
 * Why a call to the secure store was rejected, in the `code` of the error:
 * `INVALID_ARGUMENT` (no key, or no value), `UNAVAILABLE` (the system's store did not answer:
 * the phone was restarted and not unlocked yet, or the Keystore is busy; try again) and
 * `FAILED` (anything else, with the system's own status in the message).
 *
 * A value that is not there is NOT an error: `get` resolves with `value: null`.
 */
export type TamalSecureStoreErrorCode = 'INVALID_ARGUMENT' | 'UNAVAILABLE' | 'FAILED';

export interface TamalSecureStorePlugin {
  /**
   * The value saved under `key`, or null when there is none.
   *
   * Android only: a value that can never be read again (it came from a backup of another
   * phone, whose Keystore key does not exist here) is removed and answered as null.
   */
  get(options: { key: string }): Promise<{ value: string | null }>;

  /**
   * Saves `value` under `key`, replacing what was there.
   *
   * iOS: a generic password in the Keychain, `AfterFirstUnlockThisDeviceOnly`: it is not in a
   * backup, not in iCloud, and never moves to another device. It outlives the app being
   * deleted, which the caller must expect.
   * Android: AES-256-GCM with a key that lives in the Android Keystore and cannot be
   * exported; the encrypted text is kept in the app's private preferences.
   */
  set(options: { key: string; value: string }): Promise<void>;

  /** Removes the value. Removing one that is not there is not an error. */
  remove(options: { key: string }): Promise<void>;
}

export interface TamalHapticsPlugin {
  /** The system's "that was refused" touch. Resolves at once; never rejects. */
  error(): Promise<void>;
  /** The system's "that worked" touch. Resolves at once; never rejects. */
  success(): Promise<void>;
}

/** Native on iOS and Android. In a browser every call rejects: there is no such store. */
export const TamalSecureStore = registerPlugin<TamalSecureStorePlugin>('TamalSecureStore');

/** Native on iOS and Android. In a browser every call rejects. */
export const TamalHaptics = registerPlugin<TamalHapticsPlugin>('TamalHaptics');
