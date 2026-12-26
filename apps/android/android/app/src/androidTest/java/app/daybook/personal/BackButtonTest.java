package app.daybook.personal;

import static org.junit.Assert.assertEquals;

import android.accessibilityservice.AccessibilityService;
import android.os.SystemClock;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Presses Android's own back button in the real app. */
@RunWith(AndroidJUnit4.class)
public class BackButtonTest {
    private static final String SCREEN = "document.querySelector('main')?.dataset.tab ?? ''";

    @Test
    public void backGoesOneScreenBackAndThenLeaves() throws Exception {
        ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class);
        waitFor(app, SCREEN, "\"Today\"");
        for (int round = 0; round < 10; round++) {
            ask(app, "[...document.querySelectorAll('nav button')].at(-1).click()");
            waitFor(app, SCREEN, "\"More\"");
            ask(app, "document.querySelector('.more-card[aria-label=\"Settings\"]').click()");
            waitFor(app, SCREEN, "\"Settings\"");
            back(app);
            waitFor(app, SCREEN, "\"More\"");
            back(app);
            waitFor(app, SCREEN, "\"Today\"");
        }
        back(app);
        long end = SystemClock.uptimeMillis() + 15_000;
        while (app.getState() != Lifecycle.State.CREATED && SystemClock.uptimeMillis() < end) SystemClock.sleep(200);
        assertEquals(Lifecycle.State.CREATED, app.getState());
    }

    /** Only a press that Daybook itself can get counts: a message of Android's own takes it first. */
    private static void back(ActivityScenario<MainActivity> app) {
        AtomicReference<Boolean> inFront = new AtomicReference<>(false);
        long end = SystemClock.uptimeMillis() + 60_000;
        while (!inFront.get() && SystemClock.uptimeMillis() < end) {
            app.onActivity(activity -> inFront.set(activity.hasWindowFocus()));
            if (!inFront.get()) SystemClock.sleep(200);
        }
        assertEquals("Daybook is in front", true, inFront.get());
        android.util.Log.i("BackButtonTest", "press");
        InstrumentationRegistry.getInstrumentation().getUiAutomation().performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK);
    }

    private static void waitFor(ActivityScenario<MainActivity> app, String script, String wanted) throws Exception {
        long end = SystemClock.uptimeMillis() + 60_000;
        String got = ask(app, script);
        while (!wanted.equals(got) && SystemClock.uptimeMillis() < end) {
            SystemClock.sleep(200);
            got = ask(app, script);
        }
        assertEquals(wanted, got);
    }

    private static String ask(ActivityScenario<MainActivity> app, String script) throws Exception {
        AtomicReference<String> answer = new AtomicReference<>();
        CountDownLatch done = new CountDownLatch(1);
        app.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(script, value -> {
            answer.set(value);
            done.countDown();
        }));
        done.await(10, TimeUnit.SECONDS);
        return answer.get();
    }
}
