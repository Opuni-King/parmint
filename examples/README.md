# Parmint examples

Runnable examples using the real packages. **Testnet/research only** —
unaudited, no real funds, no network by default, no secrets in source
(any secret-looking value is a labelled demo value that protects nothing).

| Example | Run | Shows |
|---|---|---|
| [`demo/`](demo/) | `node examples/demo/demo.js` | Full loop: compliance → mint → invoice → intent → settle → pay → proof of reserves → webhook → reconciliation |

Requires Node.js ≥ 20. Nothing to install: examples import the packages via
relative paths, the same zero-install convention as the rest of the monorepo.
