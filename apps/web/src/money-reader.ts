import type { DaybookNativeBridge } from "./android-bridge.js";

export type BillReadResult =
  | { ok: true; text: string; engine: "pdfjs" | "mlkit" | "tesseract" }
  | { ok: false; message: string };

const MAX_PDF_PAGES = 10;
export const MAX_BILL_FILE_BYTES = 5 * 1024 * 1024;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function readFileAsBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  return arrayBufferToBase64(buffer);
}

/** Reads text directly from a PDF on this device using bundled pdfjs-dist.
 *  Never sends PDF bytes over the network. */
export async function readPdfBillOnDevice(file: File): Promise<BillReadResult> {
  if (file.size > MAX_BILL_FILE_BYTES) {
    return {
      ok: false,
      message: "This PDF is larger than 5 MB. Use a smaller bill file.",
    };
  }
  try {
    const buffer = await file.arrayBuffer();
    const pdfjs = await import("pdfjs-dist");
    const workerUrl = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      disableFontFace: true,
    });
    const doc = await loadingTask.promise;
    const pageCount = Math.min(doc.numPages, MAX_PDF_PAGES);
    const parts: string[] = [];

    for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let current = "";
      let lastY: number | null = null;
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const y = Array.isArray(item.transform) ? item.transform[5] : null;
        if (
          lastY !== null &&
          y !== null &&
          Math.abs(y - lastY) > 4 &&
          current.trim()
        ) {
          lines.push(current.trim());
          current = "";
        }
        current += (current && !current.endsWith(" ") ? " " : "") + item.str;
        if ("hasEOL" in item && item.hasEOL && current.trim()) {
          lines.push(current.trim());
          current = "";
          lastY = null;
        } else {
          lastY = y;
        }
      }
      if (current.trim()) lines.push(current.trim());
      parts.push(lines.join("\n"));
    }

    await loadingTask.destroy();
    const text = parts.join("\n").trim();
    if (!text) {
      return {
        ok: false,
        message:
          "No selectable text was found in this PDF. It may be scanned — " +
          "upload a photo or paste the bill text instead.",
      };
    }
    return { ok: true, text, engine: "pdfjs" };
  } catch {
    return {
      ok: false,
      message:
        "Could not read this PDF on the device. Check that it is a valid, " +
        "unencrypted PDF or paste the bill text instead.",
    };
  }
}

const PHOTO_LONG_SIDE = 2600;

/** Phone photos are often larger than 5 MB and may be stored sideways. This
 *  makes an upright copy that is still sharp enough to read. */
export async function preparePhoto(file: File): Promise<File> {
  if (typeof createImageBitmap !== "function") return file;
  try {
    const image = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, PHOTO_LONG_SIDE / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const blob = await new Promise<Blob | null>((done) =>
      canvas.toBlob(done, "image/jpeg", 0.88),
    );
    return blob
      ? new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" })
      : file;
  } catch {
    return file;
  }
}

/** Reads text from a receipt photo on-device (Android ML Kit when available,
 *  otherwise tesseract.js in the browser). Never sends photos to any AI API. */
export async function readPhotoBillOnDevice(
  file: File,
  bridge?: DaybookNativeBridge,
): Promise<BillReadResult> {
  if (file.size > MAX_BILL_FILE_BYTES) {
    return {
      ok: false,
      message: "This image is larger than 5 MB. Use a smaller photo.",
    };
  }
  if (bridge && typeof bridge.recognizeReceiptText === "function") {
    try {
      const base64Image = await readFileAsBase64(file);
      const res = await bridge.recognizeReceiptText({
        base64Image,
        mimeType: file.type || "image/jpeg",
      });
      if (res.ok && res.text.trim()) {
        return { ok: true, text: res.text.trim(), engine: "mlkit" };
      }
      if (!res.ok) {
        return { ok: false, message: res.message };
      }
    } catch {
      // Fall through to browser OCR below.
    }
  }
  try {
    const tesseract = await import("tesseract.js");
    const result = await tesseract.recognize(file, "eng+deu");
    const text = result.data?.text?.trim() ?? "";
    if (!text) {
      return {
        ok: false,
        message:
          "Could not recognize readable text on this photo. Enter the " +
          "amount, date, and shop manually.",
      };
    }
    return { ok: true, text, engine: "tesseract" };
  } catch {
    return {
      ok: false,
      message:
        "On-device photo text recognition is unavailable right now (language " +
        "data may not be cached offline). Enter or paste the bill details below.",
    };
  }
}
