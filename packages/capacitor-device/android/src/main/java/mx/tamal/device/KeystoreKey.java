package mx.tamal.device;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/**
 * The device's key, in the Android Keystore: made on this tablet, kept by the system (in
 * secure hardware where the tablet has it), and never handed to the app. The app can only ask
 * the Keystore to encrypt and decrypt with it. It is not in a backup, so a backup restored on
 * another tablet brings sealed values that nothing there can open.
 *
 * The key asks for no fingerprint or PIN of the tablet: a POS must sync with the screen off.
 */
final class KeystoreKey {

    private static final String PROVIDER = "AndroidKeyStore";
    static final String ALIAS = "mx.tamal.device.secrets.v1";

    private KeystoreKey() {}

    /** The key, or null when this tablet never made one (or lost it). */
    static SecretKey existing() throws GeneralSecurityException, IOException {
        KeyStore keystore = KeyStore.getInstance(PROVIDER);
        keystore.load(null);
        Key key = keystore.getKey(ALIAS, null);
        return key instanceof SecretKey ? (SecretKey) key : null;
    }

    static SecretKey getOrCreate() throws GeneralSecurityException, IOException {
        SecretKey key = existing();
        if (key != null) return key;
        KeyGenerator generator =
                KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
        generator.init(
                new KeyGenParameterSpec.Builder(
                                ALIAS,
                                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build());
        return generator.generateKey();
    }
}
