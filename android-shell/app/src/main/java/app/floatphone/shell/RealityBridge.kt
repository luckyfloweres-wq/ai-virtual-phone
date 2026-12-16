package app.floatphone.shell

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Log
import android.view.KeyEvent
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * 现实桥（安卓原生半边）。
 *
 * 两件事：
 *  1) 把真机上发生的事（亮屏/息屏、插拔电、开机、收到的通知、到点的定时规则）
 *     攒成「信号队列」，等网页来取；这样即使小手机页面没开着，事情也不会丢。
 *  2) 让网页能反过来让这台真机做点事（手电、音量、亮度、勿扰、开应用、震动、通知、媒体键）。
 *
 * 网页侧接口名固定为 `window.RealityBridge`，取队列用 pull()，处理完必须 ack()，
 * 否则同一条信号会被重复投递。所有方法都必须能在没有权限时优雅失败，不许崩。
 */
class RealityBridge(private val appContext: Context) {

    companion object {
        const val JS_NAME = "RealityBridge"
        const val TAG = "RealityBridge"
        const val VERSION = "1.0.0"
        /** 定时规则触发的信号类型（网页侧按 ruleId 精确命中规则，不看这个名字） */
        const val SCHEDULE_SIGNAL_TYPE = "定时"
        const val NOTIFICATION_SIGNAL_TYPE = "通知"
        /** 队列上限，防止长期没人取把 SharedPreferences 撑爆 */
        private const val MAX_QUEUE = 80
    }

    private val prefs = RealityStore.prefs(appContext)

    /* ───────────────── 网页调用：状态 / 队列 ───────────────── */

    @JavascriptInterface
    fun getVersion(): String = VERSION

    /** 桥是否可用 + 各项权限现状，网页用它决定要不要显示「去授权」按钮。 */
    @JavascriptInterface
    fun status(): String {
        val audio = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val notif = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        return JSONObject().apply {
            put("ok", true)
            put("version", VERSION)
            put("pending", RealityStore.pendingCount(appContext))
            put("writeSettings", Settings.System.canWrite(appContext))
            put("dnd", notif?.isNotificationPolicyAccessGranted == true)
            put("notifications", notif?.areNotificationsEnabled() == true)
            put("notificationListener", RealityStore.isNotificationListenerEnabled(appContext))
            put("boot", true)
            put("maxVolume", audio?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: 0)
            put("volume", audio?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: 0)
        }.toString()
    }

    /** 取出待处理信号（不清空；网页 ack 之后才移除，避免取到一半页面被杀导致丢事件）。 */
    @JavascriptInterface
    fun pull(): String = RealityStore.pendingJson(appContext)

    /** 处理完的信号按 id 回执移除。 */
    @JavascriptInterface
    fun ack(idsJson: String) {
        runCatching {
            val ids = mutableListOf<String>()
            val arr = JSONArray(idsJson)
            for (i in 0 until arr.length()) ids.add(arr.optString(i))
            RealityStore.removeSignals(appContext, ids)
        }.onFailure { Log.w(TAG, "ack 失败", it) }
    }

    /**
     * 同步「需要原生负责的规则」：只关心带 schedule 的定时规则。
     * 网页每次保存规则或启动时推一次，原生据此重排闹钟。
     */
    @JavascriptInterface
    fun syncRules(rulesJson: String): String {
        return runCatching {
            val arr = JSONArray(rulesJson)
            prefs.edit().putString(RealityStore.KEY_RULES, arr.toString()).apply()
            RealityAlarms.rescheduleAll(appContext, arr)
            JSONObject().put("ok", true).put("count", arr.length()).toString()
        }.getOrElse {
            JSONObject().put("ok", false).put("error", it.message ?: "sync 失败").toString()
        }
    }

    /** 立即重排一次闹钟（开机、改系统时间后调用）。 */
    @JavascriptInterface
    fun reschedule() {
        runCatching { RealityAlarms.rescheduleAll(appContext, null) }
    }

    /* ───────────────── 网页调用：设备动作 ───────────────── */

    @JavascriptInterface
    fun action(name: String, argsJson: String): String {
        val args = runCatching { if (argsJson.isBlank()) JSONObject() else JSONObject(argsJson) }
            .getOrElse { JSONObject() }
        return runCatching { RealityActions.run(appContext, name, args) }
            .getOrElse {
                Log.w(TAG, "动作 $name 失败", it)
                JSONObject().put("ok", false).put("detail", it.message ?: "执行失败").toString()
            }
    }

    /** 打开对应的授权页：writeSettings / dnd / notifications / notificationListener / battery */
    @JavascriptInterface
    fun requestPermission(kind: String) {
        val intent = when (kind) {
            "writeSettings" -> Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:${appContext.packageName}"))
            "dnd" -> Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
            "notificationListener" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            "notifications" -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, appContext.packageName)
            "battery" -> Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${appContext.packageName}"))
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${appContext.packageName}"))
        }
        runCatching { intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); appContext.startActivity(intent) }
    }

    /** 手动塞一条信号，用来验证链路（网页「测试一下」按钮）。 */
    @JavascriptInterface
    fun pushTestSignal(type: String, payload: String) {
        RealityStore.enqueueSignal(appContext, type.ifBlank { "测试" }, payload.ifBlank { "来自安卓壳的测试信号" })
    }
}

/* ═════════════════════════ 信号队列 ═════════════════════════ */

object RealityStore {
    private const val PREF = "reality_bridge_v1"
    const val KEY_SIGNALS = "signals"
    const val KEY_RULES = "rules"

    fun prefs(ctx: Context) = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE)

    @Synchronized
    fun enqueueSignal(ctx: Context, type: String, payload: String, ruleId: String? = null) {
        runCatching {
            val p = prefs(ctx)
            val arr = runCatching { JSONArray(p.getString(KEY_SIGNALS, "[]") ?: "[]") }.getOrElse { JSONArray() }
            val obj = JSONObject().apply {
                put("id", "s" + System.currentTimeMillis().toString(36) + (100..999).random())
                put("type", type)
                put("payload", payload.take(600))
                put("at", System.currentTimeMillis())
                if (!ruleId.isNullOrBlank()) put("ruleId", ruleId)
            }
            arr.put(obj)
            while (arr.length() > 80) arr.remove(0)
            p.edit().putString(KEY_SIGNALS, arr.toString()).apply()
        }.onFailure { Log.w(RealityBridge.TAG, "入队失败", it) }
    }

    @Synchronized
    fun pendingJson(ctx: Context): String =
        prefs(ctx).getString(KEY_SIGNALS, "[]") ?: "[]"

    @Synchronized
    fun pendingCount(ctx: Context): Int =
        runCatching { JSONArray(pendingJson(ctx)).length() }.getOrDefault(0)

    @Synchronized
    fun removeSignals(ctx: Context, ids: List<String>) {
        if (ids.isEmpty()) return
        val p = prefs(ctx)
        val arr = runCatching { JSONArray(p.getString(KEY_SIGNALS, "[]") ?: "[]") }.getOrElse { JSONArray() }
        val keep = JSONArray()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (!ids.contains(o.optString("id"))) keep.put(o)
        }
        p.edit().putString(KEY_SIGNALS, keep.toString()).apply()
    }

    fun isNotificationListenerEnabled(ctx: Context): Boolean = runCatching {
        val flat = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners") ?: ""
        flat.contains(ctx.packageName)
    }.getOrDefault(false)

    /** 包名 → 应用名，通知信号里带上中文名更好读 */
    fun appLabel(ctx: Context, pkg: String?): String {
        if (pkg.isNullOrBlank()) return "某个应用"
        return runCatching {
            val pm = ctx.packageManager
            pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
        }.getOrDefault(pkg)
    }
}

/* ═════════════════════════ 系统信号接收器 ═════════════════════════ */

/** 亮屏/息屏、插拔电：都是系统广播，注册在清单里即可，页面关着也收得到。 */
class RealitySignalReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val type = when (intent.action) {
            Intent.ACTION_SCREEN_ON -> "亮屏"
            Intent.ACTION_SCREEN_OFF -> "息屏"
            Intent.ACTION_POWER_CONNECTED -> "接上电源"
            Intent.ACTION_POWER_DISCONNECTED -> "拔掉电源"
            Intent.ACTION_USER_PRESENT -> "解锁"
            else -> return
        }
        val payload = when (type) {
            "接上电源", "拔掉电源" -> {
                val bm = context.getSystemService(Context.BATTERY_SERVICE) as? android.os.BatteryManager
                val level = bm?.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
                if (level in 0..100) "$type（电量 $level%）" else type
            }
            else -> type
        }
        RealityStore.enqueueSignal(context, type, payload)
    }
}

/** 收到的通知：需要用户在系统里手动开启「通知使用权」，没开就静默不工作。 */
class RealityNotificationService : android.service.notification.NotificationListenerService() {
    override fun onNotificationPosted(sbn: android.service.notification.StatusBarNotification?) {
        val n = sbn ?: return
        // 自己发的、系统 UI 的、常驻通知都跳过，不然会自己触发自己
        if (n.packageName == packageName) return
        if (n.packageName == "android" || n.packageName.contains("systemui")) return
        val extras = n.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        if (title.isBlank() && text.isBlank()) return
        val app = RealityStore.appLabel(applicationContext, n.packageName)
        val payload = listOf(app, title, text).filter { it.isNotBlank() }.joinToString(" · ").take(300)
        RealityStore.enqueueSignal(applicationContext, RealityBridge.NOTIFICATION_SIGNAL_TYPE, payload)
    }
}

/* ═════════════════════════ 定时规则（闹钟） ═════════════════════════ */

object RealityAlarms {
    private const val REQ_BASE = 42000

    /** 读规则（传 null 则用本地存的），给每条 schedule 规则排下一次触发。 */
    fun rescheduleAll(ctx: Context, rules: JSONArray?) {
        val arr = rules ?: runCatching {
            JSONArray(RealityStore.prefs(ctx).getString(RealityStore.KEY_RULES, "[]") ?: "[]")
        }.getOrElse { JSONArray() }
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        var index = 0
        for (i in 0 until arr.length()) {
            val rule = arr.optJSONObject(i) ?: continue
            val schedule = rule.optJSONObject("schedule") ?: continue
            val ruleId = rule.optString("id")
            if (ruleId.isBlank()) continue
            val at = nextTrigger(schedule) ?: continue
            val pi = pendingIntent(ctx, ruleId, index++, rule.optString("name"))
            runCatching {
                if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
                } else {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
                }
            }.onFailure { Log.w(RealityBridge.TAG, "排闹钟失败 $ruleId", it) }
        }
    }

    private fun pendingIntent(ctx: Context, ruleId: String, index: Int, name: String): PendingIntent {
        val intent = Intent(ctx, RealityAlarmReceiver::class.java).apply {
            action = RealityAlarmReceiver.ACTION_FIRE
            putExtra("ruleId", ruleId)
            putExtra("ruleName", name)
        }
        var flags = PendingIntent.FLAG_UPDATE_CURRENT
        if (Build.VERSION.SDK_INT >= 23) flags = flags or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(ctx, REQ_BASE + (ruleId.hashCode() and 0xFFFF), intent, flags)
    }

    /** daily=每天的 HH:MM；weekly=每周 weekday 的 HH:MM；interval=每隔 N 分钟 */
    fun nextTrigger(schedule: JSONObject): Long? {
        val kind = schedule.optString("kind", "daily")
        val now = Calendar.getInstance()
        return when (kind) {
            "interval" -> {
                val minutes = schedule.optInt("minutes", 0)
                if (minutes <= 0) null else now.timeInMillis + minutes * 60_000L
            }
            "weekly" -> {
                val (h, m) = parseTime(schedule.optString("time", "09:00"))
                val target = schedule.optInt("weekday", now.get(Calendar.DAY_OF_WEEK))
                val cal = Calendar.getInstance().apply {
                    set(Calendar.HOUR_OF_DAY, h); set(Calendar.MINUTE, m)
                    set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
                }
                var delta = (target - cal.get(Calendar.DAY_OF_WEEK) + 7) % 7
                if (delta == 0 && cal.timeInMillis <= now.timeInMillis) delta = 7
                cal.add(Calendar.DAY_OF_YEAR, delta)
                cal.timeInMillis
            }
            else -> {
                val (h, m) = parseTime(schedule.optString("time", "09:00"))
                val cal = Calendar.getInstance().apply {
                    set(Calendar.HOUR_OF_DAY, h); set(Calendar.MINUTE, m)
                    set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
                }
                if (cal.timeInMillis <= now.timeInMillis) cal.add(Calendar.DAY_OF_YEAR, 1)
                cal.timeInMillis
            }
        }
    }

    private fun parseTime(text: String): Pair<Int, Int> {
        val parts = text.split(":")
        val h = parts.getOrNull(0)?.toIntOrNull()?.coerceIn(0, 23) ?: 9
        val m = parts.getOrNull(1)?.toIntOrNull()?.coerceIn(0, 59) ?: 0
        return h to m
    }
}

/** 闹钟到点：塞一条信号，然后给同一条规则排下一次。 */
class RealityAlarmReceiver : BroadcastReceiver() {
    companion object { const val ACTION_FIRE = "app.floatphone.shell.REALITY_ALARM" }

    override fun onReceive(context: Context, intent: Intent) {
        val ruleId = intent.getStringExtra("ruleId").orEmpty()
        val name = intent.getStringExtra("ruleName").orEmpty()
        RealityStore.enqueueSignal(
            context,
            RealityBridge.SCHEDULE_SIGNAL_TYPE,
            if (name.isBlank()) "定时规则到点" else "定时规则「$name」到点",
            ruleId.ifBlank { null },
        )
        // 排下一次（daily/weekly/interval 都靠这条自举）
        runCatching { RealityAlarms.rescheduleAll(context, null) }
    }
}

/* ═════════════════════════ 设备动作 ═════════════════════════ */

object RealityActions {

    fun run(ctx: Context, name: String, args: JSONObject): String {
        return when (name) {
            "torch" -> torch(ctx, args.optString("mode", if (args.optBoolean("on")) "on" else "toggle"))
            "volume" -> volume(ctx, args)
            "brightness" -> brightness(ctx, args)
            "dnd" -> dnd(ctx, args.optString("mode", "off"))
            "openApp" -> openApp(ctx, args)
            "openUrl" -> openUrl(ctx, args.optString("url"))
            "vibrate" -> vibrate(ctx, args.optInt("ms", 300))
            "notify" -> showNotification(ctx, args)
            "media" -> media(ctx, args.optString("key", "toggle"))
            "toast" -> ok("已提示")
            else -> fail("不认识的动作：$name")
        }
    }

    /* 手电：CameraManager.torchMode，不需要额外权限 */
    private var torchOn = false
    private fun torch(ctx: Context, mode: String): String {
        val cm = ctx.getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return fail("没有相机服务")
        val id = runCatching { cm.cameraIdList.firstOrNull { camId ->
            cm.getCameraCharacteristics(camId).get(android.hardware.camera2.CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        } }.getOrNull() ?: return fail("这台设备没有闪光灯")
        val next = when (mode) {
            "on" -> true
            "off" -> false
            else -> !torchOn
        }
        return runCatching {
            cm.setTorchMode(id, next)
            torchOn = next
            ok(if (next) "手电已打开" else "手电已关闭")
        }.getOrElse { fail("手电操作被拒绝：${it.message}") }
    }

    /* 音量：支持设绝对值、加减、静音 */
    private fun volume(ctx: Context, args: JSONObject): String {
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return fail("没有音频服务")
        val stream = AudioManager.STREAM_MUSIC
        val max = am.getStreamMaxVolume(stream)
        val current = am.getStreamVolume(stream)
        val mode = args.optString("mode", if (args.has("value")) "set" else "up")
        val target = when (mode) {
            "mute" -> 0
            "max" -> max
            "set" -> {
                val raw = args.optDouble("value", -1.0)
                if (raw < 0) return fail("没给音量值")
                val pct = args.optBoolean("percent", false) || raw <= 1.0
                (if (pct) Math.round(raw.toFloat() * max) else raw.toInt()).coerceIn(0, max)
            }
            "down" -> (current - args.optInt("step", 1)).coerceAtLeast(0)
            else -> (current + args.optInt("step", 1)).coerceAtMost(max)
        }
        am.setStreamVolume(stream, target, 0)
        return ok("音量 $target/$max")
    }

    /* 亮度：需要「修改系统设置」权限，没授权就让网页引导去开 */
    private fun brightness(ctx: Context, args: JSONObject): String {
        if (!Settings.System.canWrite(ctx)) return fail("需要「修改系统设置」权限")
        val raw = args.optDouble("value", -1.0)
        if (raw < 0) return fail("没给亮度值")
        val pct = args.optBoolean("percent", false) || raw <= 1.0
        val value = if (pct) (raw * 255).toInt() else raw.toInt()
        return runCatching {
            Settings.System.putInt(ctx.contentResolver, Settings.System.SCREEN_BRIGHTNESS, value.coerceIn(1, 255))
            ok("亮度已设为 ${value.coerceIn(1, 255)}/255")
        }.getOrElse { fail("改亮度失败：${it.message}") }
    }

    /* 勿扰：需要「勿扰访问」权限 */
    private fun dnd(ctx: Context, mode: String): String {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return fail("没有通知服务")
        if (!nm.isNotificationPolicyAccessGranted) return fail("需要「勿扰访问」权限")
        val filter = when (mode) {
            "on", "total" -> NotificationManager.INTERRUPTION_FILTER_NONE
            "priority", "alarms" -> NotificationManager.INTERRUPTION_FILTER_PRIORITY
            else -> NotificationManager.INTERRUPTION_FILTER_ALL
        }
        return runCatching {
            nm.setInterruptionFilter(filter)
            ok(if (filter == NotificationManager.INTERRUPTION_FILTER_ALL) "勿扰已关闭" else "勿扰已开启")
        }.getOrElse { fail("勿扰切换失败：${it.message}") }
    }

    private fun openApp(ctx: Context, args: JSONObject): String {
        val pkg = args.optString("package")
        val query = args.optString("name").ifBlank { args.optString("app") }
        val pm = ctx.packageManager
        val target = when {
            pkg.isNotBlank() -> pkg
            query.isNotBlank() -> runCatching {
                // 按应用名模糊找一个能启动的
                pm.getInstalledApplications(0).firstOrNull { info ->
                    pm.getLaunchIntentForPackage(info.packageName) != null &&
                        pm.getApplicationLabel(info).toString().contains(query, ignoreCase = true)
                }?.packageName
            }.getOrNull()
            else -> null
        } ?: return fail(if (query.isNotBlank()) "没找到应用「$query」" else "没给应用名")
        val intent = pm.getLaunchIntentForPackage(target) ?: return fail("「$target」没有可启动的界面")
        return runCatching {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(intent)
            ok("已打开 ${RealityStore.appLabel(ctx, target)}")
        }.getOrElse { fail("打开失败：${it.message}") }
    }

    private fun openUrl(ctx: Context, url: String): String {
        if (!url.startsWith("http")) return fail("链接不合法")
        return runCatching {
            ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            ok("已打开链接")
        }.getOrElse { fail("打开链接失败") }
    }

    private fun vibrate(ctx: Context, ms: Int): String = runCatching {
        val vib = if (Build.VERSION.SDK_INT >= 31) {
            (ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        vib.vibrate(VibrationEffect.createOneShot(ms.coerceIn(50, 3000).toLong(), VibrationEffect.DEFAULT_AMPLITUDE))
        ok("已震动")
    }.getOrElse { fail("震动失败") }

    private fun showNotification(ctx: Context, args: JSONObject): String = runCatching {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channelId = "reality_bridge"
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(
                NotificationChannel(channelId, "现实桥", NotificationManager.IMPORTANCE_DEFAULT)
            )
        }
        val title = args.optString("title", "现实桥")
        val body = args.optString("body", "")
        val n = Notification.Builder(ctx, channelId)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .build()
        nm.notify((System.currentTimeMillis() % 100000).toInt(), n)
        ok("已发通知")
    }.getOrElse { fail("发通知失败") }

    private fun media(ctx: Context, key: String): String = runCatching {
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return fail("没有音频服务")
        val code = when (key) {
            "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "prev" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            else -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
        }
        am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        ok("已发送媒体键")
    }.getOrElse { fail("媒体键失败") }

    private fun ok(detail: String): String = JSONObject().put("ok", true).put("detail", detail).toString()
    private fun fail(detail: String): String = JSONObject().put("ok", false).put("detail", detail).toString()
}
