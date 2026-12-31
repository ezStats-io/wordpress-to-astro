# WordPress to Astro

An offline first pass for WordPress exports and rendered targets. Use Node 24 or newer. Download the [v0.1.0 source archive](https://github.com/ezStats-io/wordpress-to-astro/releases/tag/v0.1.0) and extract it before running these commands.

```sh
npm ci
npm test
npm run demo:broken
npm run demo:fixed
mkdir work
node bin/migrate.mjs inventory --wxr fixtures/accountant/export.xml --out work/source.json
node bin/migrate.mjs plan --source work/source.json --overrides fixtures/accountant/map.json --out work/plan
node bin/migrate.mjs convert --source work/source.json --plan work/plan --out work/target
node bin/migrate.mjs compare --plan work/plan --build fixtures/accountant/rendered --redirects fixtures/accountant/fixed.json --out work/report
```

The broken demo exits 3 for a missing redirect. The fixed demo exits 0 within the fixture scope. A required redirect without evidence exits 5. The plan preserves paths by default and writes candidate Cloudflare Pages rules. The conversion produces content data for editorial review, including text blocks, local media references and manual review flags. Keep WXR, derived content and work outputs private.

The initial comparison covers rendered destinations and synthetic redirect observations. Use [Website Launch](https://github.com/ezStats-io/website-launch) separately to reconcile navigation and quote event fixtures. Run host-level checks before a cutover. Restore the previous deployment and redirect rules if a required route fails after launch.
