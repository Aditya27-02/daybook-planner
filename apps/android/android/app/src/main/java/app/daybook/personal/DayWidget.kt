package app.daybook.personal

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * Your day on the home screen. The app works the lines out and hands them
 * over; the widget only leaves out what is already past.
 * Docs: https://developer.android.com/develop/ui/views/appwidgets
 */
class DayWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { draw(context, manager, it) }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        draw(context, manager, id)
    }

    companion object {
        private const val PREFS = "daybook_widget"
        private const val KEY = "steps"
        const val EXTRA_OPEN = "daybook_open"

        private fun ids(context: Context): IntArray =
            AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, DayWidget::class.java))

        fun isPlaced(context: Context) = ids(context).isNotEmpty()

        /** Each step: at, end (milliseconds) and title. */
        fun save(context: Context, steps: JSONArray) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, steps.toString()).apply()
            val manager = AppWidgetManager.getInstance(context)
            ids(context).forEach { draw(context, manager, it) }
        }

        fun ask(context: Context): Boolean {
            val manager = AppWidgetManager.getInstance(context)
            return manager.isRequestPinAppWidgetSupported &&
                manager.requestPinAppWidget(ComponentName(context, DayWidget::class.java), null, null)
        }

        private fun open(context: Context, screen: String, code: Int): PendingIntent =
            PendingIntent.getActivity(
                context,
                code,
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(EXTRA_OPEN, screen),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

        private fun steps(context: Context): List<JSONObject> = try {
            val list = JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]"))
            (0 until list.length()).map { list.getJSONObject(it) }
        } catch (_: Exception) {
            emptyList()
        }

        private fun draw(context: Context, manager: AppWidgetManager, id: Int) {
            val now = System.currentTimeMillis()
            val day = SimpleDateFormat("yyyyMMdd", Locale.US)
            val clock = SimpleDateFormat("HH:mm", Locale.UK)
            val ahead = steps(context).filter { maxOf(it.optLong("end"), it.optLong("at") + 60_000L) > now }
            val today = ahead.filter { it.optLong("at") <= now || day.format(Date(it.optLong("at"))) == day.format(Date(now)) }
            // With nothing left today, the next day with a plan is more useful than an empty box.
            val next = ahead.firstOrNull()?.let { day.format(Date(it.optLong("at"))) }
            val shown = today.ifEmpty { ahead.filter { day.format(Date(it.optLong("at"))) == next } }
            val heading = when {
                today.isEmpty() && shown.isNotEmpty() -> SimpleDateFormat("EEEE d MMM", Locale.UK).format(Date(shown[0].optLong("at")))
                else -> SimpleDateFormat("EEE d MMM", Locale.UK).format(Date(now))
            }
            val height = manager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 180)
            val room = ((height - 78) / 25).coerceIn(1, 8)
            val views = RemoteViews(context.packageName, R.layout.day_widget)
            views.setTextViewText(R.id.widget_title, heading)
            views.removeAllViews(R.id.widget_rows)
            shown.take(room).forEach { step ->
                val from = step.optLong("at")
                val until = step.optLong("end")
                val time = when {
                    from <= now -> "now–" + clock.format(Date(until))
                    step.optBoolean("free") -> clock.format(Date(from)) + "–" + clock.format(Date(until))
                    else -> clock.format(Date(from))
                }
                val row = RemoteViews(context.packageName, R.layout.day_widget_row)
                row.setTextViewText(R.id.row_time, time)
                row.setTextViewText(R.id.row_title, step.optString("title"))
                views.addView(R.id.widget_rows, row)
            }
            views.setViewVisibility(R.id.widget_empty, if (shown.isEmpty()) View.VISIBLE else View.GONE)
            views.setOnClickPendingIntent(android.R.id.background, open(context, "Today", 9101))
            views.setOnClickPendingIntent(R.id.widget_add, open(context, "Chat", 9102))
            manager.updateAppWidget(id, views)
        }
    }
}
