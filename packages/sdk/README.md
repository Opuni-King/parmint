# @parmint/sdk

Server-side JavaScript SDK for the Parmint payments API (testnet/research, MIT).
Never embed the API key in a browser or mobile app.

```js
import { ParmintClient, verifyWebhookSignature } from '@parmint/sdk';

const parmint = new ParmintClient({
  baseUrl: process.env.PARMINT_API_URL,
  apiKey: process.env.PARMINT_API_KEY,
});

const intent = await parmint.createPaymentIntent({
  amount: '25.50', asset: 'USDC', chain: 'base', recipient: '0x…',
}); // idempotency key auto-generated; safe to retry

const invoice = await parmint.createInvoice({
  amount: '25.50', asset: 'USDC', customer: 'Acme Ltd',
});

// In your webhook handler, with the RAW body:
verifyWebhookSignature(rawBody, req.headers['parmint-signature'], process.env.PARMINT_WEBHOOK_SECRET);
```

## Retries, timeouts, idempotency

Requests time out after 30s (`timeoutMs`). Network errors, timeouts and
5xx responses are retried up to twice (`maxRetries`, exponential backoff
from `retryDelayMs`) — only for GETs and POSTs carrying an idempotency
key, and every attempt reuses the **same** key, so a retry cannot create
a duplicate. 4xx responses are never retried. Failures throw
`ParmintApiError` with `status` (0 for network/timeout), `code`, and the
server's `x-request-id` when present.

If you retry at the application level — a fresh `createPaymentIntent`
call after an error — pass the **same** `idempotencyKey` as the original
attempt. A fresh call with a fresh key is a new payment. Amounts must be
decimal strings; the SDK rejects JS numbers before they reach the API.
