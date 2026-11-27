package com.akine.lolmobile;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AlertPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onResume() {
        super.onResume();
        AlertService.appVisible = true;
    }

    @Override
    public void onPause() {
        AlertService.appVisible = false;
        super.onPause();
    }
}
