# CharDesk docs template

Set up a documentation site with Node 24 and an installed version of the template. CharDesk provides a tarball from `node scripts/docs/pack-template.mjs <output-directory>`. The package includes the reading UI and its assets.

Create `docs.config.json` beside your project's `docs/` directory:

```json
{
  "title": "My project",
  "language": "en",
  "siteUrl": "https://example.com/docs/",
  "content": "docs",
  "home": "getting-started"
}
```

The `home` value is the file path within `content` without its extension. The pathname in `siteUrl` is the deployment mount. Set `repositoryFiles` to the repository's file browser URL with a trailing slash to route relative links outside the content directory to source files. If the config lives in a subdirectory, set `repositoryRoot` relative to the config. Set `navigation` to a JSON file with `groups` and optional search `aliases` to group selected pages. Unlisted pages are placed in an automatic group.

Run `npx chardesk-docs dev` for local reading and `npx chardesk-docs build` to produce `dist`. Serve that directory at the configured mount.
