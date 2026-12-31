import fs from "node:fs";
import path from "node:path";
import { defineConfig, Plugin } from "vite";

function copyOrtWasmPlugin(): Plugin {
  const ortDist = path.resolve(__dirname, "node_modules/onnxruntime-web/dist");
  const ortFiles = [
    "ort-wasm-simd-threaded.jsep.wasm",
    "ort-wasm-simd-threaded.jsep.mjs",
    "ort-wasm-simd-threaded.wasm",
    "ort-wasm-simd-threaded.mjs",
  ];

  return {
    name: "copy-ort-wasm",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url || "").split("?")[0];
        if (!urlPath.startsWith("/ort/")) return next();
        const fileName = path.basename(urlPath);
        if (!ortFiles.includes(fileName)) return next();
        const full = path.join(ortDist, fileName);
        if (!fs.existsSync(full)) return next();
        res.setHeader(
          "Content-Type",
          fileName.endsWith(".wasm") ? "application/wasm" : "application/javascript",
        );
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        fs.createReadStream(full).pipe(res);
      });
    },
    writeBundle(options) {
      const outDir = options.dir || path.resolve(__dirname, "dist");
      const targetDir = path.join(outDir, "ort");
      fs.mkdirSync(targetDir, { recursive: true });
      for (const f of ortFiles) {
        const src = path.join(ortDist, f);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(targetDir, f));
        }
      }
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [copyOrtWasmPlugin()],
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
  optimizeDeps: {
    exclude: ["onnxruntime-web"],
  },
  worker: {
    format: "es",
  },
  build: {
    target: "es2022",
  },
});
