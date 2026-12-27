import { defineConfig } from "vite";

const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const site = process.env.SITE_URL || (host && `https://${host}`);
const origin = site ? new URL(site).origin : "";

export default defineConfig({
  appType: "mpa",
  plugins: [
    {
      name: "orbit-sharing",
      transformIndexHtml() {
        const image = `${origin}/orbit.png`;
        const tags = [
          { tag: "meta", attrs: { property: "og:image", content: image } },
          { tag: "meta", attrs: { name: "twitter:image", content: image } },
        ];
        if (origin) {
          tags.push(
            { tag: "link", attrs: { rel: "canonical", href: `${origin}/` } },
            { tag: "meta", attrs: { property: "og:url", content: `${origin}/` } },
          );
        }
        return tags;
      },
    },
  ],
});
