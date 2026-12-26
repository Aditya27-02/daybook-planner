package app.daybook.personal

import android.os.Bundle
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * Displays Health Connect privacy rationale when the user taps Daybook's
 * privacy link in Health Connect settings.
 * Docs: https://developer.android.com/health-and-fitness/health-connect/get-started
 */
class PermissionsRationaleActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val padding = (24 * resources.displayMetrics.density).toInt()
        val body = TextView(this).apply {
            textSize = 16f
            text = buildString {
                appendLine("Daybook Health Connect Privacy")
                appendLine()
                appendLine("Daybook reads steps, sleep sessions, heart rate, and exercise records from Health Connect only after you grant permission.")
                appendLine()
                appendLine("• Sleep start and end adapt your daily plan when a record arrives after waking. Manual check-ins always win.")
                appendLine("• Steps, heart rate, and exercise show data age and gently nudge energy hints for planning. Missing readings stay unknown and are never treated as zero.")
                appendLine("• Health data is never used for medical advice, never logged, and never sent to any AI model.")
                appendLine("• Data stays on this phone unless you enable end-to-end encrypted sync to your own paired device.")
                appendLine("• You can deny or revoke access at any time in Health Connect settings.")
            }
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(padding, padding, padding, padding)
            addView(body)
        }
        setContentView(ScrollView(this).apply { addView(container) })
    }
}
