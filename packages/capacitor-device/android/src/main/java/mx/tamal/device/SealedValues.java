package mx.tamal.device;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * How a secret is written before it touches the disk: AES-GCM with the device's key.
 *
 * One sealed value is `version (1 byte) | nonce (12 bytes) | ciphertext and tag`. The name the
 * value is saved under is authenticated with it, so a value cannot be moved to another name.
 * The nonce is chosen by the cipher itself: the Android Keystore refuses a caller's own, and a
 * fresh random one for every write is what GCM needs.
 *
 * No Android class in this file, so it is tested on the JVM with an ordinary key.
 */
final class SealedValues {

    static final byte VERSION = 1;
    private static final int NONCE_BYTES = 12;
    private static final int TAG_BITS = 128;
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";

    private SealedValues() {}

    static byte[] seal(SecretKey key, String name, String value) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] nonce = cipher.getIV();
        if (nonce == null || nonce.length != NONCE_BYTES) {
            throw new GeneralSecurityException("the cipher did not give a 12-byte nonce");
        }
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        byte[] out = new byte[1 + NONCE_BYTES + sealed.length];
        out[0] = VERSION;
        System.arraycopy(nonce, 0, out, 1, NONCE_BYTES);
        System.arraycopy(sealed, 0, out, 1 + NONCE_BYTES, sealed.length);
        return out;
    }

    /**
     * The value back. Throws {@link AEADBadTagException} when it was not sealed with this key
     * for this name, or was changed: it can never be read, and the caller forgets it.
     */
    static String open(SecretKey key, String name, byte[] sealed) throws GeneralSecurityException {
        if (sealed == null || sealed.length < 1 + NONCE_BYTES + TAG_BITS / 8 || sealed[0] != VERSION) {
            throw new AEADBadTagException("not a sealed value of this version");
        }
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        byte[] nonce = Arrays.copyOfRange(sealed, 1, 1 + NONCE_BYTES);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, nonce));
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        byte[] value = cipher.doFinal(sealed, 1 + NONCE_BYTES, sealed.length - 1 - NONCE_BYTES);
        return new String(value, StandardCharsets.UTF_8);
    }
}
