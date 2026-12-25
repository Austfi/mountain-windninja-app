import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// Build only the live, read-only scene. Mode "demo" enables the fork's
// CustomHeightmapTerrainProvider sampling without importing its demo data.
export default defineConfig(({ mode }) => {
  if (mode !== "demo") throw new Error("Use vite build --config vite.breck.config.ts --mode demo");
  const out = resolve("dist-breck");
  return {
    base: "./",
    publicDir: false,
    envPrefix: [],
    resolve: {
      alias: { "@": resolve("src") },
      dedupe: ["cesium", "@cesium/engine", "@cesium/widgets"],
    },
    build: {
      outDir: out,
      target: "es2022",
      rollupOptions: { input: resolve("breck.html") },
    },
    plugins: [
      react(),
      {
        name: "breck-local-cesium",
        apply: "build",
        writeBundle() {
          renameSync(resolve(out, "breck.html"), resolve(out, "index.html"));
          for (const folder of ["Workers", "Assets", "Widgets", "ThirdParty"]) {
            cpSync(resolve("node_modules/cesium/Build/Cesium", folder),
                   resolve(out, "cesium", folder), { recursive: true });
          }
          const notices: string[] = [];
          for (const pkg of ["cesium", "cesium-wind-layer", "react", "react-dom", "scheduler", "zod"]) {
            const base = resolve("node_modules",pkg);
            const info = JSON.parse(readFileSync(resolve(base,"package.json"),"utf8"));
            const filename = ["LICENSE","LICENSE.md","LICENSE.txt","LICENSE-MIT"].find(f=>existsSync(resolve(base,f)));
            notices.push(pkg+" "+info.version+" · "+info.license+"\n"+
              (filename ? readFileSync(resolve(base,filename),"utf8") : "https://www.npmjs.com/package/"+pkg));
          }
          const thirdParty = resolve("node_modules/cesium/ThirdParty.json");
          if (existsSync(thirdParty)) notices.push(readFileSync(thirdParty,"utf8"));
          mkdirSync(out,{recursive:true});
          writeFileSync(resolve(out,"notices.txt"),notices.join("\n\n"));
        },
      },
    ],
  };
});
