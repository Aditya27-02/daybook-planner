import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function emitOfflineAssetList(): Plugin {
  return {
    name: "daybook-offline-assets",
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter(
          (name) =>
            name.endsWith(".js") ||
            name.endsWith(".mjs") ||
            name.endsWith(".css"),
        )
        .sort();
      const manifest = JSON.stringify(assets.map((name) => `/${name}`));
      this.emitFile({
        type: "asset",
        fileName: "precache-manifest.json",
        source: manifest,
      });
      const swPath = resolve(import.meta.dirname, "public/sw.js");
      const swTemplate = readFileSync(swPath, "utf8");
      const marker = 'const CACHE = "daybook-shell-v1";';
      if (!swTemplate.includes(marker)) {
        throw new Error(`Expected cache marker not found in ${swPath}`);
      }
      const shellFiles = [
        "public/manifest.webmanifest",
        "public/privacy.html",
        "public/icons/daybook.svg",
        "public/icons/icon-192.png",
        "public/icons/icon-512.png",
        "public/icons/icon-maskable-512.png",
        "public/icons/apple-touch-icon.png",
      ];
      const hash = createHash("sha256")
        .update(manifest)
        .update("\n")
        .update(swTemplate);
      for (const file of shellFiles) {
        hash.update("\n").update(readFileSync(resolve(import.meta.dirname, file)));
      }
      const version = hash.digest("hex").slice(0, 12);
      const swSource = swTemplate.replace(
        marker,
        `const CACHE = "daybook-shell-${version}";`,
      );
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: swSource,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), emitOfflineAssetList()],
  optimizeDeps: { include: ["react", "react-dom/client"], noDiscovery: true },
  server: { fs: { allow: ["../.."] } },
});
