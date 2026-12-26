package app.daybook.personal

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.util.Base64
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * On-device receipt OCR (ML Kit Text Recognition) and device lock
 * (BiometricPrompt / KeyguardManager) for the Money screen.
 * No money data or images ever leave this device.
 *
 * Official docs:
 * - https://developers.google.com/ml-kit/vision/text-recognition/v2/android
 * - https://developer.android.com/reference/android/hardware/biometrics/BiometricPrompt
 */
object MoneyHelper {
    private val recognizer by lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }

    /**
     * Receipts print names on the left and prices on the right, and the reader
     * returns those as separate columns. This joins what stands on the same
     * printed row, also when the photo is slightly tilted.
     */
    private fun readRows(result: Text): String {
        data class Piece(val text: String, val x: Double, val y: Double, val height: Double)

        val lines = result.textBlocks.flatMap { it.lines }.filter { it.boundingBox != null }
        if (lines.isEmpty()) return result.text
        val tilt = Math.toRadians(lines.map { it.angle.toDouble() }.sorted()[lines.size / 2])
        val pieces = lines.map { line ->
            val box = line.boundingBox!!
            val x = box.exactCenterX().toDouble()
            val y = box.exactCenterY().toDouble()
            Piece(
                line.text,
                x * cos(tilt) + y * sin(tilt),
                y * cos(tilt) - x * sin(tilt),
                box.height().toDouble() - box.width() * abs(sin(tilt)),
            )
        }.sortedBy { it.y }
        val typical = pieces.map { it.height }.sorted()[pieces.size / 2].coerceAtLeast(1.0)
        val rows = mutableListOf<MutableList<Piece>>()
        for (piece in pieces) {
            val row = rows.lastOrNull()
            if (row != null && piece.y - row.map { it.y }.average() < typical * 0.6) {
                row.add(piece)
            } else {
                rows.add(mutableListOf(piece))
            }
        }
        return rows.joinToString("\n") { row ->
            row.sortedBy { it.x }.joinToString("  ") { it.text }
        }
    }

    fun recognizeReceiptBase64(
        base64Image: String,
        onResult: (ok: Boolean, textOrError: String) -> Unit,
    ) {
        val bytes = try {
            Base64.decode(base64Image, Base64.DEFAULT)
        } catch (_: Exception) {
            onResult(false, "Could not decode receipt image.")
            return
        }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        if (bitmap == null) {
            onResult(false, "Unsupported or corrupted receipt image.")
            return
        }
        val image = InputImage.fromBitmap(bitmap, 0)
        recognizer.process(image)
            .addOnSuccessListener { visionText ->
                bitmap.recycle()
                onResult(true, readRows(visionText))
            }
            .addOnFailureListener {
                bitmap.recycle()
                onResult(false, "On-device text recognition failed. Enter the bill manually.")
            }
    }

    fun authenticateDeviceCredential(
        activity: Activity,
        title: String,
        subtitle: String,
        onComplete: (authenticated: Boolean, errorCode: String?) -> Unit,
        onLegacyIntent: (Intent) -> Unit,
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val authenticators =
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.DEVICE_CREDENTIAL
            val executor = Executors.newSingleThreadExecutor()
            val prompt = BiometricPrompt.Builder(activity)
                .setTitle(title)
                .setSubtitle(subtitle)
                .setAllowedAuthenticators(authenticators)
                .build()
            prompt.authenticate(
                CancellationSignal(),
                executor,
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(
                        result: BiometricPrompt.AuthenticationResult?,
                    ) {
                        onComplete(true, null)
                    }

                    override fun onAuthenticationError(
                        errorCode: Int,
                        errString: CharSequence?,
                    ) {
                        val code = if (
                            errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED ||
                            errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED
                        ) {
                            "cancelled"
                        } else if (
                            errorCode == BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS ||
                            errorCode == BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL ||
                            errorCode == BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT
                        ) {
                            "unavailable"
                        } else {
                            "failed"
                        }
                        onComplete(false, code)
                    }

                    override fun onAuthenticationFailed() {
                        // System prompt stays open for retry.
                    }
                },
            )
            return
        }
        val keyguard =
            activity.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        @Suppress("DEPRECATION")
        val intent = keyguard?.createConfirmDeviceCredentialIntent(title, subtitle)
        if (intent == null) {
            onComplete(false, "unavailable")
            return
        }
        onLegacyIntent(intent)
    }
}
