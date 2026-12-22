package com.yeix.northernlights;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import org.json.JSONObject;

/**
 * Pushes from Firebase. They arrive sealed (docs/push.md): this opens them
 * with the site's key and shows the notification. One that can't be opened,
 * such as from a site removed from the app, is dropped.
 */
public class PushService extends FirebaseMessagingService {
    static final String CHANNEL = "activity";
    static final String EXTRA_SITE = "nl_push_site";
    static final String EXTRA_PATH = "nl_push_path";

    @Override
    public void onMessageReceived(RemoteMessage message) {
        String sealed = message.getData().get("c");
        if (sealed == null) return;
        String text = PushKeys.open(this, sealed);
        if (text == null) return;
        try {
            JSONObject m = new JSONObject(text);
            show(this, m.optString("s"), m.optString("t", "Northern Lights"), m.optString("b"), m.optString("u", "/app/notifications"));
        } catch (Exception ignored) {
            // Not a push this version of the app understands.
        }
    }

    @Override
    public void onNewToken(String token) {
        // The app hands the new token to each site the next time it opens (src/hub/push.ts).
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, context.getString(R.string.push_channel), NotificationManager.IMPORTANCE_HIGH));
    }

    static void show(Context context, String site, String title, String body, String path) {
        ensureChannel(context);
        Intent open = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_SITE, site)
            .putExtra(EXTRA_PATH, path);
        // One notification per conversation or post: a newer one replaces it.
        int id = (site + " " + path).hashCode();
        PendingIntent tap = PendingIntent.getActivity(context, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder n = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .setAutoCancel(true)
            .setContentIntent(tap);
        try {
            NotificationManagerCompat.from(context).notify(id, n.build());
        } catch (SecurityException ignored) {
            // Notifications were turned off for the app.
        }
    }
}
