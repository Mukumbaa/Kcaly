import { parseNum, round1 } from "./utils.js";

let html5QrCode = null;
let isScanning = false;
let isStarting = false;
let scanLock = false;

function getSupportedFormats() {
  if (typeof Html5QrcodeSupportedFormats === "undefined") return undefined;
  return [
    Html5QrcodeSupportedFormats.EAN_13,
    Html5QrcodeSupportedFormats.EAN_8,
    Html5QrcodeSupportedFormats.UPC_A,
    Html5QrcodeSupportedFormats.UPC_E,
    Html5QrcodeSupportedFormats.CODE_128,
    Html5QrcodeSupportedFormats.QR_CODE
  ];
}

export async function startCameraScanner(elementId, onDecoded, onError) {
  if (isScanning || isStarting) return;
  if (typeof Html5Qrcode === "undefined") {
    onError?.("Libreria scanner non caricata. Usa il codice manuale.");
    return;
  }

  isStarting = true;
  scanLock = false;

  try {
    html5QrCode = new Html5Qrcode(elementId, {
      formatsToSupport: getSupportedFormats(),
      verbose: false
    });

    await html5QrCode.start(
      { facingMode: "environment" },
      {
        fps: 12,
        qrbox: (viewfinderWidth, viewfinderHeight) => {
          const w = Math.max(180, Math.min(280, Math.floor(viewfinderWidth * 0.82)));
          const h = Math.max(110, Math.min(160, Math.floor(viewfinderHeight * 0.52)));
          return { width: w, height: h };
        }
      },
      async (decodedText) => {
        if (scanLock) return;
        scanLock = true;
        await stopCameraScanner();
        onDecoded(decodedText);
      },
      () => {}
    );
    isScanning = true;
  } catch (_) {
    await stopCameraScanner();
    onError?.("Fotocamera non disponibile: usa il campo manuale.");
  } finally {
    isStarting = false;
  }
}

export async function stopCameraScanner() {
  if (html5QrCode) {
    if (isScanning) {
      try {
        await html5QrCode.stop();
      } catch (_) {}
      isScanning = false;
    }
    try {
      html5QrCode.clear();
    } catch (_) {}
    html5QrCode = null;
  }
}

export async function scanBarcodeFromImage(file) {
  if (typeof Html5Qrcode === "undefined") {
    throw new Error("LIB_MISSING");
  }
  const fileScanner = new Html5Qrcode("file-qr-reader", {
    formatsToSupport: getSupportedFormats(),
    verbose: false
  });
  try {
    return await fileScanner.scanFile(file, false);
  } finally {
    try {
      fileScanner.clear();
    } catch (_) {}
  }
}

export async function fetchOpenFoodFacts(rawBarcode, timeoutMs = 6000) {
  const barcode = String(rawBarcode || "").trim();
  if (!barcode || !navigator.onLine) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=product_name,product_name_it,brands,nutriments`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();

    if (!data || data.status !== 1 || !data.product) return null;

    const p = data.product;
    const n = p.nutriments || {};
    let kcal = n["energy-kcal_100g"];
    if (kcal === undefined || kcal === null || kcal === "") {
      const kj = parseNum(n["energy-kj_100g"] ?? n["energy_100g"]);
      kcal = kj > 0 ? round1(kj / 4.184) : 0;
    }

    return {
      id: barcode,
      barcode,
      name: (p.product_name_it || p.product_name || "").trim(),
      brand: (p.brands || "").trim(),
      kcal100: round1(parseNum(kcal)),
      prot100: round1(parseNum(n["proteins_100g"])),
      carb100: round1(parseNum(n["carbohydrates_100g"])),
      fat100: round1(parseNum(n["fat_100g"]))
    };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}