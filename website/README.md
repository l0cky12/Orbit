# Orbit website

The public page for Orbit. It is a static Vite site with its own `package.json`, separate from the desktop app.

## Run it

Use Node 24.

```sh
cd website
npm ci
npm run dev
```

## Test it

```sh
npx playwright install chromium firefox webkit
npm test
```

`npm test` builds the site, then checks it in all three browsers. The tests cover the install commands, sample chats, keyboard use, failed downloads and accessibility.

## Deploy it to Vercel

1. In Vercel, import the `l0cky12/Orbit` repository.
2. Set **Root Directory** to `website`. Vercel detects Vite, runs `npm run build` and serves `dist`.
3. Deploy.

The build reads Vercel's own domain variables to write the sharing image and canonical links. To force a different address, set `SITE_URL`, for example `https://orbit.example`.

## Update the install section

The page names the last commit that passed a clean install. Before you change it:

1. Start a fresh Arch Linux container and create a regular user with sudo access.
2. Run the commands exactly as the page's **Copy** button gives them.
3. Run `pacman -Qk orbit-desktop` and check that no files are missing.
4. Open Orbit, then update the version and commit in `index.html`.

## Add a download

Orbit has no published release, so the page has no download button. The `Package` workflow already builds an AppImage and a `.deb`. After a release includes them, link to the files on that release and test each one before you add its button.
