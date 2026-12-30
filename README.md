# 39th Armoury Loans

Lease-to-own armour for 39th Street members. Live at https://loans.darkfire.digital

- **Public page** (`/`): How it works, and a sign-in link for leaders.
- **Member pages** (`/#<private code>`): one member's own loan (balance, next payment, payoff today, schedule, payments). Leaders copy the link from the loan.
- **Leaders** (`/#manage`): sign in with your own Torn API key (Public Only is enough). Only players on the leader list get in; Darkfire manages the list on the page.

## How it fits together
- `index.html` is the whole site, served by GitHub Pages (custom domain in `CNAME`). It's built from `site-src/` with `node site-src/build.mjs`; the relay address lives in `site-src/relay.txt`.
- `worker/` is the relay: a Cloudflare Worker with one Durable Object holding the loan book. It checks each leader's key with Torn (never storing the key), applies changes one at a time, and serves member pages by private code. Pushing a change under `worker/` deploys it through `.github/workflows/deploy-relay.yml`, which needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- Loan data lives only in the relay, never in this repo.

## Tests
`cd worker && npm install`, then from the repo root: `node qa/relay.test.mjs` (relay in Cloudflare's local runtime) and `node qa/site.test.mjs` (the page in a real browser against the relay). Both use made-up keys and players.
