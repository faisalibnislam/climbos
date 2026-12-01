# Email provider fixtures

- `*-nokey.json`, `snov-token-badcreds.json`: real answers recorded on 2026-12-01 without a key (Tomba answers a bad key with HTTP 400 and `authentication_failed`; People Data Labs and Snov.io with 401).
- `*.handwritten.json`: written by hand from each provider's published documentation (docs.tomba.io, snov.io/api, docs.peopledatalabs.com) because no keys are set yet. Names and addresses are invented examples on example.com.
