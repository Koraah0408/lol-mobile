package com.akine.lolmobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Puente JS → servicio de avisos en segundo plano. */
@CapacitorPlugin(name = "LolAlerts")
public class AlertPlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        String server = call.getString("server", "");
        String token = call.getString("token", "");
        if (server.isEmpty() || token.isEmpty()) { call.reject("Faltan datos"); return; }
        try {
            AlertService.start(getContext(), server, token);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        AlertService.stop(getContext());
        call.resolve();
    }

    /** ¿Android puede cortar la conexión para ahorrar batería? */
    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        PowerManager pm = getContext().getSystemService(PowerManager.class);
        r.put("batteryOptimized", Build.VERSION.SDK_INT >= 23 && pm != null
                && !pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        r.put("enabled", getContext().getSharedPreferences(AlertService.PREFS, 0).getBoolean("enabled", false));
        call.resolve(r);
    }

    /** Pide quitar la optimización de batería (para que el aviso llegue siempre). */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }
}
