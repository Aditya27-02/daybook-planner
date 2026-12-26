package app.daybook.personal;

import android.content.ComponentCallbacks2;
import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final java.util.concurrent.ConcurrentLinkedQueue<String> SHARED = new java.util.concurrent.ConcurrentLinkedQueue<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(DaybookNativePlugin.class);
        registerPlugin(DaybookPhonePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        captureSharedIntent(getIntent());
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN ||
            level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ||
            level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) {
            LocalModelRunner.Companion.releaseSharedOnMemoryPressure();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        captureSharedIntent(intent);
    }

    private static volatile String openScreen = null;

    /** The screen a tap on the widget asked for, once. */
    public static String consumeOpenScreen() {
        String value = openScreen;
        openScreen = null;
        return value;
    }

    private void captureSharedIntent(Intent intent) {
        if (intent == null) return;
        String screen = intent.getStringExtra(DayWidget.EXTRA_OPEN);
        if (screen != null) {
            openScreen = screen;
            intent.removeExtra(DayWidget.EXTRA_OPEN);
            if (getBridge() != null) getBridge().triggerWindowJSEvent("daybook-open");
        }
        if (Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (text != null && !text.isBlank()) {
                if (SHARED.size() < 20) SHARED.add(text.length() > 100_000 ? text.substring(0, 100_000) : text);
                // An app that is already open looks at once instead of at the next minute.
                if (getBridge() != null) getBridge().triggerWindowJSEvent("daybook-shared");
            }
        }
    }

    public static String consumeSharedText() {
        return SHARED.poll();
    }
}
