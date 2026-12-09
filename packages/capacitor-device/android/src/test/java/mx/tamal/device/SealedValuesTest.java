package mx.tamal.device;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import javax.crypto.AEADBadTagException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Test;

/**
 * The sealing of a secret, on the JVM with an ordinary AES key. The Android Keystore itself
 * only exists on a device: hardware check H14.
 */
public class SealedValuesTest {

    private static SecretKey newKey() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance("AES");
        generator.init(256);
        return generator.generateKey();
    }

    @Test
    public void whatIsSealedOpensToTheSameText() throws Exception {
        SecretKey key = newKey();
        String value = "{\"token\":\"dev_demo\",\"nombre\":\"Caja 1 ñ á\"}";
        byte[] sealed = SealedValues.seal(key, "deviceCredential", value);
        assertEquals(value, SealedValues.open(key, "deviceCredential", sealed));
    }

    @Test
    public void theTextIsNotReadableInWhatIsStored() throws Exception {
        byte[] sealed = SealedValues.seal(newKey(), "deviceCredential", "dev_demo_token_value");
        String stored = new String(sealed, StandardCharsets.ISO_8859_1);
        assertFalse(stored.contains("dev_demo_token_value"));
    }

    @Test
    public void sealingTwiceNeverRepeatsTheNonce() throws Exception {
        SecretKey key = newKey();
        byte[] first = SealedValues.seal(key, "k", "same");
        byte[] second = SealedValues.seal(key, "k", "same");
        assertFalse(Arrays.equals(first, second));
        assertFalse(
                Arrays.equals(Arrays.copyOfRange(first, 1, 13), Arrays.copyOfRange(second, 1, 13)));
    }

    @Test
    public void aValueCannotBeMovedToAnotherName() throws Exception {
        SecretKey key = newKey();
        byte[] sealed = SealedValues.seal(key, "deviceCredential", "secret");
        assertThrows(AEADBadTagException.class, () -> SealedValues.open(key, "other", sealed));
    }

    @Test
    public void aChangedValueIsRefused() throws Exception {
        SecretKey key = newKey();
        byte[] sealed = SealedValues.seal(key, "k", "secret");
        sealed[sealed.length - 1] ^= 1;
        assertThrows(AEADBadTagException.class, () -> SealedValues.open(key, "k", sealed));
    }

    @Test
    public void anotherDevicesKeyCannotOpenIt() throws Exception {
        byte[] sealed = SealedValues.seal(newKey(), "k", "secret");
        SecretKey other = newKey();
        assertThrows(AEADBadTagException.class, () -> SealedValues.open(other, "k", sealed));
    }

    @Test
    public void whatIsNotASealedValueIsRefused() throws Exception {
        SecretKey key = newKey();
        assertThrows(AEADBadTagException.class, () -> SealedValues.open(key, "k", new byte[0]));
        assertThrows(AEADBadTagException.class, () -> SealedValues.open(key, "k", new byte[40]));
    }
}
