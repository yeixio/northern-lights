package com.yeix.northernlights;

import android.util.Base64;

import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Sends photos and videos with WorkManager, so an upload keeps going when the
 * app is closed, and waits for a connection when there is none. The web view
 * copies the picked file over in pieces (begin, append, start); the request
 * body is the same multipart form it would send to /api/uploads. Where the
 * file goes afterwards (a post or an album) is in the address, so the site
 * files it even if the app is never opened again. See UploadWorker.
 */
@CapacitorPlugin(name = "BackgroundUpload")
public class BackgroundUploadPlugin extends Plugin {
    static final String QUEUE = "nl-uploads";

    private static final class Pending {
        final File file;
        final String boundary;
        final FileOutputStream out;

        Pending(File file, String boundary, FileOutputStream out) {
            this.file = file;
            this.boundary = boundary;
            this.out = out;
        }
    }

    private final Map<String, Pending> pending = new HashMap<>();

    static File folder(android.content.Context context) {
        File dir = new File(context.getFilesDir(), "uploads");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        return dir;
    }

    @PluginMethod
    public void begin(PluginCall call) {
        String name = call.getString("name", "file").replace("\"", "").replace("\r", "").replace("\n", "");
        String type = call.getString("type", "application/octet-stream");
        String id = UUID.randomUUID().toString();
        String boundary = "nl-" + UUID.randomUUID();
        try {
            File file = new File(folder(getContext()), id + ".body");
            FileOutputStream out = new FileOutputStream(file);
            String head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + name
                + "\"\r\nContent-Type: " + type + "\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.UTF_8));
            synchronized (pending) {
                pending.put(id, new Pending(file, boundary, out));
            }
            JSObject ret = new JSObject();
            ret.put("id", id);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Couldn't make room for the upload", e);
        }
    }

    @PluginMethod
    public void append(PluginCall call) {
        String id = call.getString("id");
        String data = call.getString("data");
        Pending p;
        synchronized (pending) {
            p = id == null ? null : pending.get(id);
        }
        if (p == null || data == null) {
            call.reject("No such upload");
            return;
        }
        try {
            p.out.write(Base64.decode(data, Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't copy the file", e);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        String id = call.getString("id");
        String url = call.getString("url");
        Pending p;
        synchronized (pending) {
            p = id == null ? null : pending.remove(id);
        }
        if (p == null || url == null || !url.startsWith("https://")) {
            call.reject("id and an https url are required");
            return;
        }
        try {
            p.out.write(("\r\n--" + p.boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
            p.out.close();
        } catch (Exception e) {
            call.reject("Couldn't copy the file", e);
            return;
        }
        Data input = new Data.Builder()
            .putString(UploadWorker.FILE, p.file.getAbsolutePath())
            .putString(UploadWorker.URL, url)
            .putString(UploadWorker.TOKEN, call.getString("token", ""))
            .putString(UploadWorker.TYPE, "multipart/form-data; boundary=" + p.boundary)
            .putString(UploadWorker.TITLE, call.getString("title", ""))
            .build();
        OneTimeWorkRequest work = new OneTimeWorkRequest.Builder(UploadWorker.class)
            .setInputData(input)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build();
        // One after another, in the order picked.
        WorkManager.getInstance(getContext()).enqueueUniqueWork(QUEUE, ExistingWorkPolicy.APPEND_OR_REPLACE, work);
        call.resolve();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id");
        Pending p;
        synchronized (pending) {
            p = id == null ? null : pending.remove(id);
        }
        if (p != null) {
            try {
                p.out.close();
            } catch (Exception ignored) {
                // Going away anyway.
            }
            //noinspection ResultOfMethodCallIgnored
            p.file.delete();
        }
        call.resolve();
    }
}
