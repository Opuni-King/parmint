# Compliance hooks — what Parmint does and does not do

> This document is engineering documentation, not legal advice. Operating a
> fiat-backed stablecoin is regulated activity in most jurisdictions. In the
> US that can involve state money-transmitter licences or a trust charter,
> FinCEN registration, BSA/AML programme requirements, sanctions compliance,
> reserve and disclosure rules, and evolving federal stablecoin legislation.
> Get counsel and banking partners before anything real. Parmint is
> testnet/research software and its authors are not a licensed issuer.

## What `packages/compliance` provides

A small, deterministic rules engine evaluated before mint/redeem/transfer:

1. **Frozen accounts** — hard block, for the account or its counterparty.
   Freeze/unfreeze at runtime (e.g. on legal order or sanctions match).
2. **Block list** — accounts/counterparties that must never transact.
3. **Allow list** — if configured, only listed accounts may transact
   (the usual model: KYC'd customers only).
4. **Limits** — per-transaction and daily caps in smallest units, with
   per-account overrides. Daily volume is supplied by the caller from its
   ledger; the engine itself is stateless about volume.
5. **Screening interface** — plug in a real sanctions/AML vendor:

   ```js
   const provider = {
     name: 'my-vendor',
     async screen({ accountId, counterpartyId, amount, direction, metadata }) {
       // call vendor; map their response to:
       return { status: 'clear' | 'review' | 'blocked',
                reasons: [{ code: '...', message: '...' }] };
     },
   };
   ```

6. **Decisions with reasons** — every evaluation returns
   `allow | review | block` plus machine-readable reason codes
   (`ACCOUNT_FROZEN`, `PER_TX_LIMIT`, `SCREENING_BLOCKED`, …) so API
   responses, manual-review queues, and audit logs all speak the same
   language. `block` beats `review` beats `allow`.

7. **Fail-closed screening** — if the vendor errors or returns garbage, the
   decision is `block` (configurable to `review`), never a silent `allow`.

8. **Audit log builder** — `buildAuditEntry` produces hash-chained,
   tamper-evident entries with **no PII by default**: account IDs are
   hashed, known PII metadata keys (email, name, phone, DOB, tax ID, …) are
   stripped, and nested metadata is dropped. Chain entries via
   `previousHash` and verify with `verifyAuditEntry`.

## The stub provider — read this

`createStubScreeningProvider` screens against two in-memory lists so tests
and demos are deterministic. It is named
`stub-screening-provider-NOT-FOR-PRODUCTION` on purpose. It performs **no**
sanctions, PEP, adverse-media, or wallet-risk screening. Gating real funds
on it would be negligent.

## What Parmint does not provide

- KYC/KYB identity verification, document checks, or customer onboarding
- Sanctions/AML screening data or vendor contracts (bring your own)
- Transaction monitoring, suspicious-activity detection, or case management
- Regulatory reporting (SARs, CTRs, reserve disclosures, examinations)
- Licences, banking/reserve accounts, or legal opinions
- Tax reporting, consumer-protection disclosures, or redemption rights —
  these are issuer obligations that software cannot discharge

## Operator checklist (illustrative, not exhaustive)

- [ ] Legal structure + licences for every jurisdiction served
- [ ] Reserve banking partners; reserves in cash/T-bills per policy + law
- [ ] KYC/AML programme, sanctions screening vendor, monitoring, reporting
- [ ] Independent audit of contracts, ledger, and reserve controls
- [ ] Proof-of-reserves cadence with independent attestation
- [ ] Freeze/pause governance: who can invoke, approval process, logging
- [ ] Incident response, key management (HSM/multisig), bug bounty
- [ ] Clear user disclosures: redemption rights, freeze powers, no yield

Parmint's job is to make the software side of that list buildable and
testable. The rest is on the operator.
