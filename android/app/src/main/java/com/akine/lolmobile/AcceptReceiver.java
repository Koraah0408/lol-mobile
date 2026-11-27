package com.akine.lolmobile;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.Toast;

import okhttp3.MediaType;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** Botón "Aceptar" de la notificación: acepta la partida sin abrir la app. */
public class AcceptReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        final PendingResult pending = goAsync();
        final Context app = ctx.getApplicationContext();
        app.getSystemService(NotificationManager.class).cancel(AlertService.ID_ALERT);
        new Thread(() -> {
            boolean ok = false;
            try {
                SharedPreferences p = app.getSharedPreferences(AlertService.PREFS, Context.MODE_PRIVATE);
                Request req = new Request.Builder()
                        .url(p.getString("server", "") + "/api/accept")
                        .header("X-Token", p.getString("token", ""))
                        .post(RequestBody.create("{}", MediaType.get("application/json")))
                        .build();
                try (Response r = AlertService.client().newCall(req).execute()) { ok = r.isSuccessful(); }
            } catch (Exception ignored) {
                // sin conexión
            }
            final boolean done = ok;
            new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                Toast.makeText(app, done ? "Partida aceptada" : "No se pudo aceptar", Toast.LENGTH_SHORT).show();
                pending.finish();
            });
        }).start();
    }
}
