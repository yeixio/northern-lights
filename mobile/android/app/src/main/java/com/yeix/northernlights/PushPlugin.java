package com.yeix.northernlights;

import android.Manifest;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

/**
 * Push notifications for src/hub/push.ts: asks to show notifications, gets
 * the Firebase token, keeps each site's key (PushKeys), and tells the app
 * when a notification was tapped.
 */
@CapacitorPlugin(name = "Push", permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") })
public class PushPlugin extends Plugin {
    @Override
    public void load() {
        PushService.ensureChannel(getContext());
        opened(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        opened(intent);
    }

    private void opened(Intent intent) {
        if (intent == null || !intent.hasExtra(PushService.EXTRA_SITE)) return;
        JSObject data = new JSObject();
        data.put("site", intent.getStringExtra(PushService.EXTRA_SITE));
        data.put("path", intent.getStringExtra(PushService.EXTRA_PATH));
        intent.removeExtra(PushService.EXTRA_SITE);
        // Kept until the app listens, for a tap that started the app.
        notifyListeners("open", data, true);
    }

    private String state() {
        if (!NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) return "prompt";
            return "denied";
        }
        return "granted";
    }

    @PluginMethod
    public void permission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("permission", state());
        call.resolve(ret);
    }

    @PluginMethod
    public void register(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterPermission");
            return;
        }
        token(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) {
            call.reject("Notifications aren't allowed");
            return;
        }
        token(call);
    }

    private void token(PluginCall call) {
        if (!NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            call.reject("Notifications aren't allowed");
            return;
        }
        // Builds without google-services.json have no Firebase, so no pushes.
        if (FirebaseApp.getApps(getContext()).isEmpty()) {
            call.reject("Push isn't set up in this build");
            return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!task.isSuccessful() || task.getResult() == null) {
                call.reject("Couldn't get a push token", task.getException());
                return;
            }
            JSObject ret = new JSObject();
            ret.put("platform", "android");
            ret.put("token", task.getResult());
            ret.put("sandbox", false);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void siteKey(PluginCall call) {
        String site = call.getString("site");
        if (site == null) { call.reject("site is required"); return; }
        try {
            String[] k = PushKeys.forSite(getContext(), site);
            JSObject ret = new JSObject();
            ret.put("id", k[0]);
            ret.put("key", k[1]);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Couldn't make a key", e);
        }
    }

    @PluginMethod
    public void forgetSite(PluginCall call) {
        String site = call.getString("site");
        if (site == null) { call.reject("site is required"); return; }
        PushKeys.forget(getContext(), site);
        call.resolve();
    }
}
