package app.daybook.personal

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Made-up messages. */
class SignalStoreTest {
    @Test
    fun codesAreNeverKept() {
        assertTrue(SignalStore.hasSecret("123456 is your OTP for Rs 250. Do not share OTP with anyone."))
        assertTrue(SignalStore.hasSecret("Do not share your PIN 1234 with anyone"))
        assertTrue(SignalStore.hasSecret("Ihre TAN lautet 123456"))
    }

    @Test
    fun aPaymentWithAWarningIsNotACode() {
        assertFalse(SignalStore.hasSecret("Rs 250.00 debited to MUSTER STORE. Never share your OTP or PIN."))
        assertTrue(DaybookNotificationListener.AMOUNT.containsMatchIn("Rs. 250 paid"))
        assertTrue(DaybookNotificationListener.AMOUNT.containsMatchIn("₹1,250 paid"))
        assertFalse(DaybookNotificationListener.AMOUNT.containsMatchIn("4 hours 2 days"))
    }
}
