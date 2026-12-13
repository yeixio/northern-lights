package com.yeix.northernlights;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.ServiceInfo;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.work.ForegroundInfo;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Sends one prepared upload (BackgroundUploadPlugin) while showing an
 * "Uploading" notification, which is what lets it go on with the app closed.
 * A dropped connection or a server error is tried again later, a few times.
 */
public class UploadWorker extends Worker {
    static final String FILE = "file";
    static final String URL = "url";
    static final String TOKEN = "token";
    static final String TYPE = "type";
    static final String TITLE = "title";
    private static final String CHANNEL = "uploads";
    private static final int MAX_ATTEMPTS = 5;

    public UploadWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        File file = new File(getInputData().getString(FILE));
        if (!file.exists()) return Result.success();
        try {
            setForegroundAsync(foreground(getInputData().getString(TITLE))).get();
        } catch (Exception ignored) {
            // Without the notification (Android didn't allow it) it still tries.
        }
        int status = 0;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(getInputData().getString(URL)).openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(30_000);
            conn.setReadTimeout(120_000);
            conn.setFixedLengthStreamingMode(file.length());
            conn.setRequestProperty("Content-Type", getInputData().getString(TYPE));
            String token = getInputData().getString(TOKEN);
            if (token != null && !token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
            try (InputStream in = new FileInputStream(file); OutputStream out = conn.getOutputStream()) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (isStopped()) return Result.retry();
                    out.write(buf, 0, n);
                }
            }
            status = conn.getResponseCode();
        } catch (Exception e) {
            status = 0;
        } finally {
            if (conn != null) conn.disconnect();
        }
        // Done, or refused for good (signed out, too large, post deleted): the file can go.
        boolean finished = status > 0 && status < 500 && status != 408 && status != 429;
        if (!finished && getRunAttemptCount() + 1 < MAX_ATTEMPTS) return Result.retry();
        //noinspection ResultOfMethodCallIgnored
        file.delete();
        // Success even when it gave up, so the uploads queued after it still go.
        return Result.success();
    }

    private ForegroundInfo foreground(String title) {
        Context context = getApplicationContext();
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, context.getString(R.string.uploads_channel), NotificationManager.IMPORTANCE_LOW));
        }
        Notification n = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title == null || title.isEmpty() ? context.getString(R.string.uploading) : title)
            .setOngoing(true)
            .setProgress(0, 0, true)
            .build();
        int id = getId().hashCode();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return new ForegroundInfo(id, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        return new ForegroundInfo(id, n);
    }
}
