# Architecture rules

- Keep the React frontend in the root `src/` tree and the deployable API in the single `backend/index.js` file, because this project depends on that deployment layout.
- Every write must enforce the same service-status, ownership, and uniqueness rules in MongoDB and local fallback storage, because either persistence mode may be active.
- Previous-month deposits use `source: previous_month_adjustment`; the legacy note remains display-only compatibility, because note text must not define record ownership.
- Offline mutations must be queued and replayed after MongoDB reconnects, because local storage is a temporary persistence layer rather than an independent data source.
- Third-party account passwords must stay server-side, be encrypted at rest, and never use browser/local fallback, because credential exposure cannot be repaired by synchronization.
- DESCO encryption uses an explicit production environment key and an ignored persistent key file only for local development, because encrypted credentials must survive restarts without exposing the key.
- Keep DESCO setup split into server-verified login saving and account ownership verification, because all live requests must use an account authorized by the saved login.
- Keep backend dependencies and a start script in `backend/package.json`, because local DESCO requests require the Express API to run on port 5000.