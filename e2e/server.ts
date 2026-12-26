import { build, preview } from 'vite'

/** Builds the web app and serves the production bundle inside the test process.
 *  Playwright's own `webServer` option hangs for about a minute on shutdown in some sandboxes. */
export default async function globalSetup() {
  const root = process.env.E2E_ROOT ?? 'apps/web'
  await build({ root, logLevel: 'error' })
  const server = await preview({
    root,
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: 4179, strictPort: true },
  })
  return async () => {
    await server.close()
  }
}
