package com.yeix.northernlights;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.ByteBuffer;
import java.security.KeyStore;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * The keys that open each site's pushes (docs/push.md). One random AES-256
 * key per site, known only to this phone and that site, kept encrypted with
 * a key that never leaves the Android Keystore. A push names its key by a
 * random id, which says nothing about the site.
 */
final class PushKeys {
    private static final String KEY_ALIAS = "nl-push-keys";
    private static final String PREFS = "nl-push";
    private static final int IV_BYTES = 12;

    private PushKeys() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey wrapping() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) return (SecretKey) ks.getKey(KEY_ALIAS, null);
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return gen.generateKey();
    }

    private static String random(int bytes) {
        byte[] b = new byte[bytes];
        new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }

    /** The site's key id and key (base64), made the first time. */
    static synchronized String[] forSite(Context context, String site) throws Exception {
        SharedPreferences p = prefs(context);
        String id = p.getString("site:" + site, null);
        if (id != null) {
            byte[] key = key(context, id);
            if (key != null) return new String[] { id, Base64.encodeToString(key, Base64.NO_WRAP) };
        }
        id = random(16);
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, wrapping());
        byte[] iv = cipher.getIV();
        byte[] sealed = cipher.doFinal(key);
        String stored = Base64.encodeToString(ByteBuffer.allocate(iv.length + sealed.length).put(iv).put(sealed).array(), Base64.NO_WRAP);
        p.edit().putString("site:" + site, id).putString("key:" + id, stored).commit();
        return new String[] { id, Base64.encodeToString(key, Base64.NO_WRAP) };
    }

    /** The key with this id, or null when there is none (the site was removed). */
    static byte[] key(Context context, String id) {
        String stored = prefs(context).getString("key:" + id, null);
        if (stored == null) return null;
        try {
            ByteBuffer buf = ByteBuffer.wrap(Base64.decode(stored, Base64.NO_WRAP));
            byte[] iv = new byte[IV_BYTES];
            buf.get(iv);
            byte[] sealed = new byte[buf.remaining()];
            buf.get(sealed);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, wrapping(), new GCMParameterSpec(128, iv));
            return cipher.doFinal(sealed);
        } catch (Exception e) {
            return null;
        }
    }

    static synchronized void forget(Context context, String site) {
        SharedPreferences p = prefs(context);
        String id = p.getString("site:" + site, null);
        SharedPreferences.Editor e = p.edit().remove("site:" + site);
        if (id != null) e.remove("key:" + id);
        e.commit();
    }

    /** Opens a push: "<key id>.<base64 of nonce, ciphertext and tag>". Null if it isn't for this phone. */
    static String open(Context context, String payload) {
        int dot = payload.indexOf('.');
        if (dot <= 0) return null;
        byte[] key = key(context, payload.substring(0, dot));
        if (key == null) return null;
        try {
            byte[] raw = Base64.decode(payload.substring(dot + 1), Base64.DEFAULT);
            if (raw.length < IV_BYTES + 16) return null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, raw, 0, IV_BYTES));
            return new String(cipher.doFinal(raw, IV_BYTES, raw.length - IV_BYTES), java.nio.charset.StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }
}
