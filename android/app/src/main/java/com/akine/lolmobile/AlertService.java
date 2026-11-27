package com.akine.lolmobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Servicio en primer plano que mantiene la conexión con la PC aunque la pantalla esté apagada
 * y avisa con una notificación (con botón "Aceptar") cuando se encuentra partida o te toca elegir.
 */
public class AlertService extends Service {
    static final String PREFS = "lolm_alerts";
    static final String CH_ALERT = "lolm_match";
    static final String CH_SERVICE = "lolm_service";
    static final int ID_SERVICE = 1;
    static final int ID_ALERT = 2;

    /** La actividad está en pantalla: la app web ya avisa, no hace falta notificación. */
    static volatile boolean appVisible = false;

    static OkHttpClient http;

    private WebSocket ws;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean running = false;
    private String alertedReady = null;
    private int alertedAction = -1;
    private String lastPhase = "";

    static OkHttpClient client() {
        if (http == null) {
            http = new OkHttpClient.Builder()
                    .pingInterval(30, TimeUnit.SECONDS)
                    .connectTimeout(20, TimeUnit.SECONDS)
                    .readTimeout(0, TimeUnit.MILLISECONDS)
                    .build();
        }
        return http;
    }

    static void start(Context ctx, String server, String token) {
        ctx.getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString("server", server).putString("token", token).putBoolean("enabled", true).apply();
        Intent i = new Intent(ctx, AlertService.class);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
    }

    static void stop(Context ctx) {
        ctx.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("enabled", false).apply();
        ctx.stopService(new Intent(ctx, AlertService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = new NotificationCompat.Builder(this, CH_SERVICE)
                .setSmallIcon(R.drawable.ic_stat_lol)
                .setContentTitle("LoL Mobile conectado")
                .setContentText("Te avisaré cuando encuentres partida")
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setContentIntent(openApp(this))
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(ID_SERVICE, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(ID_SERVICE, n);
        }
        SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (!p.getBoolean("enabled", false)) { stopSelf(); return START_NOT_STICKY; }
        if (!running) { running = true; connect(); }
        return START_STICKY;
    }

    private void connect() {
        if (!running) return;
        SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
        String server = p.getString("server", "");
        String token = p.getString("token", "");
        if (server.isEmpty() || token.isEmpty()) { stopSelf(); return; }
        String url = server.replaceFirst("^http", "ws") + "/ws?t=" + android.net.Uri.encode(token);
        Request req = new Request.Builder().url(url).build();
        ws = client().newWebSocket(req, new WebSocketListener() {
            @Override public void onMessage(WebSocket socket, String text) { handle(text); }
            @Override public void onClosed(WebSocket socket, int code, String reason) { retry(code); }
            @Override public void onFailure(WebSocket socket, Throwable t, Response r) {
                retry(r != null && r.code() == 401 ? 4003 : 0);
            }
        });
    }

    private void retry(int code) {
        ws = null;
        if (code == 4003) { // desvinculado desde la PC
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("enabled", false).apply();
            running = false;
            stopSelf();
            return;
        }
        handler.postDelayed(this::connect, 5000);
    }

    private void handle(String text) {
        try {
            JSONObject msg = new JSONObject(text);
            if (!"live".equals(msg.optString("type"))) return;
            JSONObject live = msg.getJSONObject("live");
            String phase = live.optString("phase", "");
            JSONObject rc = live.optJSONObject("readyCheck");

            if (rc != null && "None".equals(rc.optString("response"))) {
                String key = String.valueOf(rc.optLong("at"));
                if (!key.equals(alertedReady)) {
                    alertedReady = key;
                    boolean auto = live.optBoolean("autoAccept");
                    notifyMatch(auto);
                }
            } else if (rc == null || !"None".equals(rc.optString("response"))) {
                if (alertedReady != null) cancelAlert();
                alertedReady = null;
            }

            JSONObject cs = live.optJSONObject("champSelect");
            JSONObject cur = cs != null ? cs.optJSONObject("current") : null;
            if (cur != null) {
                int id = cur.optInt("id", -1);
                if (id != alertedAction) {
                    alertedAction = id;
                    boolean ban = "ban".equals(cur.optString("type"));
                    notifySimple(ban ? "Te toca banear" : "Te toca elegir campeón", "Toca para abrir el draft");
                }
            } else if (alertedAction != -1 && !"ChampSelect".equals(phase)) {
                alertedAction = -1;
            }
            lastPhase = phase;
        } catch (Exception ignored) {
            // mensaje inválido
        }
    }

    private void notifyMatch(boolean autoAccept) {
        if (appVisible) return;
        Intent accept = new Intent(this, AcceptReceiver.class);
        PendingIntent acceptPi = PendingIntent.getBroadcast(this, 10, accept,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CH_ALERT)
                .setSmallIcon(R.drawable.ic_stat_lol)
                .setContentTitle("¡Partida encontrada!")
                .setContentText(autoAccept ? "Se aceptará sola en unos segundos" : "Tienes unos segundos para aceptar")
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setTimeoutAfter(15000)
                .setVibrate(new long[]{0, 400, 150, 400, 150, 700})
                .setContentIntent(openApp(this))
                .setFullScreenIntent(openApp(this), true);
        if (!autoAccept) b.addAction(0, "Aceptar", acceptPi);
        getSystemService(NotificationManager.class).notify(ID_ALERT, b.build());
    }

    private void notifySimple(String title, String body) {
        if (appVisible) return;
        Notification n = new NotificationCompat.Builder(this, CH_ALERT)
                .setSmallIcon(R.drawable.ic_stat_lol)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setTimeoutAfter(30000)
                .setContentIntent(openApp(this))
                .build();
        getSystemService(NotificationManager.class).notify(ID_ALERT + 1, n);
    }

    private void cancelAlert() {
        getSystemService(NotificationManager.class).cancel(ID_ALERT);
    }

    static PendingIntent openApp(Context ctx) {
        Intent i = new Intent(ctx, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(ctx, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void createChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        NotificationChannel alert = new NotificationChannel(CH_ALERT, "Partida encontrada", NotificationManager.IMPORTANCE_HIGH);
        alert.setDescription("Aviso cuando se encuentra partida o te toca elegir");
        alert.enableVibration(true);
        alert.setVibrationPattern(new long[]{0, 400, 150, 400, 150, 700});
        alert.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build());
        alert.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        NotificationChannel service = new NotificationChannel(CH_SERVICE, "Conexión con la PC", NotificationManager.IMPORTANCE_MIN);
        service.setDescription("Mantiene la conexión para poder avisarte");
        service.setShowBadge(false);
        nm.createNotificationChannel(alert);
        nm.createNotificationChannel(service);
    }

    @Override
    public void onDestroy() {
        running = false;
        handler.removeCallbacksAndMessages(null);
        if (ws != null) ws.close(1000, "stop");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
