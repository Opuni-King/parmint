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
