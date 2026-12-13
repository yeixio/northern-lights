package com.yeix.northernlights;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugins that live in this project, not in an npm package.
        registerPlugin(SecureStorePlugin.class);
        registerPlugin(ScreenGuardPlugin.class);
        registerPlugin(BackgroundUploadPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
