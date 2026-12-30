# Reserves & regulation research — 2026-12-30

Engineering Member 3 (Reserves/Compliance), after day-1 code, per the founder
rule: no idle time; research, write sourced notes, apply learnings next
increment.

> **Research, not legal advice.** Parmint is MIT testnet/research software,
> not a licensed issuer. Regulatory summaries below are from secondary
> sources found by web search on 2026-12-30 (several are commercial blogs of
> uneven quality — flagged where relevant). Anything that would gate a real
> launch must be re-verified against primary texts (statute, Federal
> Register, EUR-Lex, regulator guidance) by counsel. Facts and opinions are
> separated: §1–2 are sourced facts, §3 is our current state (verifiable in
> the repo), §4–5 are opinion/recommendation.

## 1. Facts: proof-of-reserves practice (exchanges)

- The canonical design (Buterin, 2022-11-19) is a **Merkle sum-tree of
  liabilities** — each node is a `(balance, hash)` pair, leaves are salted
  hashes of customer identity + balance, parent balance = sum of children,
  parent hash covers children and sums — plus proof the issuer controls the
  asset addresses. Users verify inclusion via the sibling path against the
  published root and total.
  Source: https://vitalik.eth.limo/general/2022/11/19/proof_of_solvency.html
- **Negative-balance attack:** a dishonest operator can insert a fake
  negative-balance account to shrink total liabilities. In a sum-tree the
  negative shows up in intermediate sums on that branch, so any user in that
  half who verifies catches it — but only if they check. Omitting users
  entirely has the same effect and is only caught by the omitted users.
  Same source; also https://dev.to/azaleakuts/what-an-exchanges-proof-of-reserves-actually-proves-1mn3
- **Privacy leakage:** sibling sums in a proof reveal neighbouring balances /
  subtotals; shuffling branches per publication reduces but does not remove
  leakage; an attacker controlling many accounts can learn more.
  Source: Buterin (above).
- Current exchange practice (as reported late 2026): Binance = Merkle tree +
  **zk-SNARK** proving inclusion, non-negative net balances, and total;
  OKX = Merkle sum-tree + **zk-STARK** (no trusted setup), monthly reports,
  open-source verifier; Kraken = Merkle tree built/checked by an
  **independent accountant**, signed-wallet asset side, ratios only.
  Sources: https://kriptotech.news/articles/exchange-proof-of-reserves-how-it-works-and-what-it-cannot-prove ·
  https://www.spark.money/tools/crypto-attestation-service-comparison ·
  https://orochi.network/blog/proof-of-reserves-crypto-exchanges
  (Commercial/secondary sources; figures and cadences should be re-verified
  on each exchange's own page before being quoted.)
- **Universal limits:** a PoR is a point-in-time snapshot. It cannot show
  omitted liabilities, assets borrowed for the snapshot, shared/encumbered
  keys, off-tree debts (loans, claims), or fiat in bank accounts (that needs
  conventional audit). Suggested mitigations: frequent/coordinated proofs,
  independent accountant, ZK non-negativity.
  Sources: https://www.syntaqx.com/books/investing-and-digital-assets/proof-of-reserves ·
  http://magicsquare.io/blog/proof-of-reserves-explained ·
  https://cryptospotted.com/guides/proof-of-reserves-explained

## 2. Facts: stablecoin regulation & attestation standards

### 2.1 US — GENIUS Act (federal)

- The GENIUS Act (Public Law 119-27) was signed 2025-07-18; multiple
  secondary sources report an effective date of **2027-01-18** (18 months
  after enactment, or 120 days after final implementing rules), with OCC/FDIC
  final rules published Oct/Dec 2026 taking effect the same date. Treat the
  rulemaking details as **to-verify against the Federal Register**.
  Sources: https://stablecoinsguide.com/blog/genius-act-reserve-requirements/ ·
  https://reservebeat.com/research/genius-act-attestation-requirements ·
  https://cryptooexpert.com/articles/payment-stablecoin-reserves-united-states-2026-genius-act-rules
- **Reserves:** identifiable reserves backing outstanding payment stablecoins
  at **≥1:1**, from a **closed list**: US coins/currency or Fed balances;
  demand deposits at insured depository institutions; Treasury bills/notes/
  bonds with **≤93 days** remaining maturity; overnight Treasury repo /
  reverse repo; government money-market funds holding only permitted assets;
  tokenized forms of most of the above. Reserves generally may not be
  pledged, rehypothecated, or reused (narrow exceptions).
  Sources: stablecoinsguide + cryptooexpert (above);
  https://www.forvismazars.us/forsights/2025/11/stablecoin-reserve-attestations-key-considerations-for-compliance
- **Disclosure/attestation:** monthly public report of tokens outstanding +
  reserve amount/composition (reportedly incl. average tenor and geographic
  location per category); each month examined by a **registered public
  accounting firm** (PCAOB-registered); CEO + CFO certify accuracy to the
  regulator; knowingly false certification is criminal. An examination
  (attestation over management assertions) is narrower than a financial
  audit.
  Sources: https://www.mstrcat.com/academy/lesson/t9-2-4-stablecoin-reserves-held-in-trust/ ·
  stablecoinsguide, reservebeat (above).
- **AML/sanctions/freeze:** permitted issuers are BSA financial institutions:
  AML programme (risk assessment, designated officer), record retention,
  suspicious-transaction monitoring/reporting, customer identification
  programme with enhanced due diligence, sanctions programme incl. list
  verification, and **technical capability to block, freeze, and reject**
  impermissible transactions. Issuance is allowed only if the issuer can and
  will comply with **lawful orders to seize, freeze, burn, or prevent
  transfer**. FinCEN/OFAC implementing rules were still proposals as of
  Dec 2026 per these sources.
  Sources: https://findaml.me/stablecoin-aml/ ·
  https://kyc-chain.com/kyc-for-stablecoin-issuers/ ·
  https://complead.ai/blog/genius-act
  (One further source, finlexicon.org, asserts specific examiner practices
  e.g. HSM quorums and 15-minute freeze SLAs; we could not corroborate those
  specifics — do not rely on them.)

### 2.2 US — New York DFS guidance (state, pre-GENIUS baseline)

- NYDFS guidance (2022-06-08) for DFS-regulated USD stablecoin issuers:
  **fully backed** — reserve market value ≥ outstanding nominal value at end
  of **each business day**; reserves **segregated** from proprietary assets,
  held for holders' benefit at FDIC-insured depositories / DFS-approved
  custodians; eligible assets limited (T-bills ≤3 months, T-bill-collateralised
  reverse repo, government MMFs, deposits).
- **Redemption at par, timely:** clear conspicuous policy; lawful holder may
  redeem 1:1 net of disclosed fees, within **T+2 business days** of a
  compliant redemption order (holder onboarded, conditions met).
- **Attestation:** monthly independent CPA **examination** under AICPA
  attestation standards, covering month-end **and at least one randomly
  selected business day** (anti-window-dressing), public + delivered to DFS;
  annual attestation over internal controls.
  Sources: https://www.davispolk.com/insights/client-update/new-york-dfs-issues-guidance-issuers-u-s-dollar-backed-stablecoins ·
  https://www.cooley.com/api/downloadpdf?contextItemId=%7B0BB47E6E-77F4-483D-B528-724166A269CC%7D

### 2.3 EU — MiCA e-money tokens (EMT)

- EMT = token referencing a single official currency; only **credit
  institutions and e-money institutions (EMIs)** may issue (MiCA Art. 48);
  Titles III/IV have applied since 2024-06-30.
- **Redemption:** holders redeem **at par, at any time, free of charge**
  (stricter than NYDFS T+2/net-of-fees). **No interest** may be paid on EMTs.
- **Reserves (EMI, non-significant):** funds safeguarded under E-Money
  Directive Art. 7 + MiCA Art. 54: **≥30% always as deposits in separate
  accounts at credit institutions**; remainder in secure, low-risk, highly
  liquid instruments **denominated in the token's currency**.
- **Significant EMT/ART** (≥3 of 7 Art. 43 criteria, e.g. >10m holders,
  >€5bn, >2.5m daily txns and >€500m daily value): EBA supervision, full
  reserve-of-assets regime (Arts. 36–38: segregated, ≥ holder claims at
  market value, **independent audit every six months**), **60% deposit
  floor**, higher own funds (reportedly 3% of average reserves), liquidity
  stress testing, recovery/redemption plans. ART issuers: monthly public
  reserve disclosure (Art. 30); six-monthly reserve audit.
- Concentration/liquidity detail (e.g. ≤10% of reserve at a single credit
  institution) comes from EBA technical standards per secondary sources.
  Sources: https://safeheld.com/resources/emi-e-money-token-reserves ·
  https://labs.protokol.com/research/rwa-regulation/reserves-transparency-reporting ·
  https://www.buckinghamcapitalconsulting.com/post/mica-stablecoin-licence-how-to-issue-an-emt-or-art-in-europe-2026 ·
  https://www.yakauleu.com/research-library/p/regulatory-risk-emerging-risk-governance-approach-crypto-regulation-mica.html

### 2.4 Attestation standards — AICPA

- AICPA **Criteria for Stablecoin Reporting, Part I** (Mar 2025): presentation
  of (1) redeemable tokens outstanding, (2) redemption assets available,
  (3) reconciliation/comparison incl. timing and classification differences;
  disclosures on token population, reserve composition, redemption terms,
  custody, risks to redeemability.
- **Part II** (reported Jan 2026): 15 operational-control criteria (SC1–SC15)
  across token lifecycle, reserve-asset management, vendor oversight, and IT
  incl. cryptographic key management.
- Engagements are examinations under AICPA attestation standards (AT-C 205),
  reasonable assurance over management's assertion — a step up from legacy
  agreed-upon-procedures (AUP) snapshots, which give no opinion. Point-in-time
  attestations cannot detect intraday shortfalls or hidden liabilities.
  Sources: https://coincamps.ai/article/s867 ·
  https://www.spark.money/glossary/reserve-attestation-standard ·
  Forvis Mazars (above). One source (bato.com.np) claims annual controls
  examinations and audited GAAP statements above $50bn outstanding under the
  OCC rule — plausible but uncorroborated here; verify before relying.

### 2.5 Freeze / seizure in practice (Circle USDC as reference)

- Circle's published policy: blocklisting (access denial) prevents an address
  sending/receiving USDC/EURC; it does not reverse completed transfers.
  Grounds: compliance with law/valid legal orders from competent authorities,
  certain urgent government requests, and threats to network security/
  integrity. Unblocking when the authority confirms the obligation has
  lifted, or the security incident no longer requires it.
  Source (primary): https://help.circle.com/support/en/understand-circle-s-stablecoin-blocklisting-process?id=support_article_view&sysparm_article=KB0011513
- Secondary reporting on USDC terms: issuer may block addresses it judges
  linked to illegal activity, freeze at custodied addresses, and may be
  required to freeze/surrender segregated USD under legal order; sending to /
  receiving from a blocked address can itself lead to freezing and loss of
  redemption rights. The FiatToken design has blacklist/pause roles and **no
  seize/destroy-balance function** — frozen balances stay in total supply
  (reported as "access denied tokens") until unblocked or contract upgrade;
  seizure/forfeiture then happens through courts against the reserve dollars,
  not by burning tokens unilaterally.
  Sources: https://www.syntaqx.com/books/investing-and-digital-assets/freezes-and-onchain-compliance ·
  https://valken.legal/services/crypto-unlock/usdc-frozen-circle ·
  https://cryptocited.com/finance/stablecoin-issuers-freeze-stolen-crypto/

## 3. What Parmint already matches (repo-verifiable)

From `packages/reserves`, `packages/compliance`, `docs/ARCHITECTURE.md`,
`docs/COMPLIANCE.md` as of day 1:

- ✅ Merkle **sum-tree** (not plain Merkle): domain-separated leaf/node
  hashes, sums committed in node hashes, deterministic ordering,
  duplicate/negative/float rejection at build time, optional per-account
  salts, inclusion proofs verified against a published root + total,
  tampered-proof tests. This is the Buterin baseline design.
- ✅ Honest limits documented: sum-tree proves consistent liability
  commitment, not reserve existence/encumbrance/completeness; unsalted
  leaves brute-forceable; salts recommended.
- ✅ Coverage check with configurable minimum ratio (default 100%) —
  matches the ≥1:1 rule shape in GENIUS/NYDFS/MiCA.
- ✅ Attestation object: issuer, as-of timestamp, currency, reserve line
  items (asset, amount, custodian, account ref), liabilities root, totals,
  coverage, optional auditor/notes, content-addressed ID, internal-
  consistency validation. Directionally matches AICPA Part I's three items
  (tokens outstanding ↔ totalLiabilities; redemption assets ↔ reserve items;
  comparison ↔ coverage) — but see gaps.
- ✅ Compliance engine: freeze/block/allow lists incl. counterparty,
  per-tx/daily limits with overrides, screening-provider interface,
  **fail-closed** on provider error/garbage, `allow|review|block` + reason
  codes, runtime freeze/block (legal-order hook), PII-free hash-chained
  audit log. Directionally matches GENIUS block/freeze/reject capability.
- ✅ No-yield stance, freeze/pause as disclosed trust assumption,
  testnet-only + counsel/audit gates in PLAN.md and COMPLIANCE.md.

## 4. Gaps, ranked (opinion)

**P0 — correctness/credibility of the reserve claim**

1. **No reserve-asset eligibility model.** `asset` is a free-text string; any
   asset (BTC, corporate loans, 10-year bonds) counts toward coverage. Every
   regime above has a closed/constrained list (GENIUS ≤93-day Treasuries
   etc.; MiCA same-currency, highly liquid, 30%/60% deposit floors;
   concentration caps). Our coverage number is meaningless without an
   eligibility + haircut + maturity + currency + segregation model.
2. **Attestation lacks the fields examiners/regulators actually require:**
   no reserve category taxonomy, no average tenor/maturity, no geographic
   location, no segregation/encumbrance flag, no custodian type, no
   tokens-outstanding **by chain/contract** reconciliation (timing/
   classification differences per AICPA Part I), no management-assertion
   text, no examiner identity/engagement type (examination vs AUP), no
   CEO/CFO certification block, no period (month-end + random-day) concept.
   Also `auditor` is an unvalidated string — nothing stops a self-attestation
   looking identical to an examined one.
3. **Snapshot-only, no cadence/window-dressing defence.** NYDFS requires
   daily backing + random-day examination; GENIUS monthly examination.
   Parmint has no attestation schedule, no "as-of" freshness check in
   `validateAttestation` (a year-old attestation validates fine), and no
   history/continuity check (root/total jumps between attestations).

**P1 — proof strength & privacy**

4. **Negative-balance / omission defence relies on users checking.** We
   reject negatives at build time, but a malicious operator builds the tree;
   verifiers only see their branch. Exchanges moved to ZK non-negativity +
   total proofs (Binance/OKX) or independent-accountant tree construction
   (Kraken). We have neither, and don't document the residual risk as
   sharply as Buterin does. (ZK is out of scope for 3 days; honest docs +
   verifier tooling are not.)
5. **Privacy leakage via sibling sums** is undocumented in our docs (we cover
   unsalted-leaf brute force only), and salts are opt-in with no guidance on
   salt generation/storage/rotation, nor branch shuffling.
6. **No standalone verifier.** Exchanges ship open-source verifiers so users
   don't trust the issuer's website button. Parmint users must write code
   against the library; there's no CLI `verify-proof` / `verify-attestation`.

**P1 — compliance/legal-process realism**

7. **Freeze exists; lawful-order lifecycle doesn't.** No order intake record
   (authority, jurisdiction, legal basis, scope, expiry), no
   freeze→seize/burn/reissue distinction (GENIUS requires seize/freeze/burn
   capability; Circle's design notably cannot destroy balances — a real
   design fork we haven't documented), no unfreeze criteria/appeal path, no
   "access-denied tokens still count in supply/liabilities" accounting rule,
   no taint rule for counterparties of blocked addresses.
8. **Redemption terms absent from the model.** Regimes differ materially
   (MiCA: par, any time, free; NYDFS: par net of disclosed fees, T+2;
   GENIUS: published fees, 7-day change notice per one source). Parmint has
   no redemption-policy object, fee schedule, or SLA clock in
   payments/compliance — yet redemption is the holder's core right.
9. **Screening interface is thinner than BSA expectations:** no list-version
   pinning (which SDN list version screened this?), no rescreening trigger
   on list update, no record-retention fields (reported 5 years for SAR
   material under proposal), no CIP/EDD status field, no case/review-queue
   state. Audit log is good; it just isn't yet an AML record.

**P2 — polish**

10. No multi-currency reserve handling (MiCA same-currency rule; GENIUS USD),
    no FX/haircut treatment, amounts assume one currency's smallest unit.
11. No significance/threshold monitoring (MiCA significant-token criteria,
    GENIUS large-issuer tiers) — fine for research software, worth a docs
    note so operators see the cliffs.
12. Attestation/coverage use bps integers; regulators publish composition
    percentages + tenor — a report renderer (Markdown/JSON) matching the
    monthly-disclosure shape would make the demo legible to non-engineers.

## 5. Concrete day-2 / day-3 changes proposed (opinion)

Day 2 (2026-12-31) — reserves/compliance slice, each with tests:

1. **Reserve eligibility model** (`packages/reserves`): typed asset
   categories (`cash`, `demand-deposit`, `t-bill`, `t-note`, `repo`,
   `reverse-repo`, `gov-mmf`, `other`), fields `maturityDays`, `currency`,
   `custodianType`, `segregated`, `encumbered`; `assessReserves(items,
   policy)` with policy presets `genius` (≤93d, closed list, no
   encumbrance), `nydfs`, `mica-emt` (same-currency, ≥30% deposits,
   `mica-emt-significant` ≥60%); ineligible items excluded from coverage
   with reason codes. Tests: ineligible asset doesn't count; deposit-floor
   breach flagged; encumbered excluded.
2. **Attestation v2 fields** (back-compat: version bump): reserve items gain
   the fields above; add `period {start,end}`, `tokensOutstandingByChain[]`,
   `reconciliation {timingDifferences, classificationDifferences}`,
   `managementAssertion`, `examination {firm, type: examination|aup|none,
   reportRef}`, `certification {ceo, cfo, certifiedAt}` (all optional but
   `validateAttestation` warns — new `warnings[]` — when absent, so a bare
   self-attestation can't masquerade as examined). Add `maxAgeDays` freshness
   option to validation. Tests: stale attestation flagged; missing
   examination → warning, not silent pass.
3. **Lawful-order record + freeze lifecycle** (`packages/compliance`):
   `createLegalOrder({authority, jurisdiction, basis, action:
   freeze|seize|burn|prevent-transfer, scope, issuedAt, expiresAt})`,
   freeze entries carry `orderId` + reason; `unfreeze` requires
   `releaseBasis`; audit entries include order reference (hashed). Document
   the burn-vs-access-denied design fork in COMPLIANCE.md. Tests: freeze
   without basis rejected in strict mode; expired order flagged for review.
4. **Docs:** ARCHITECTURE.md gains sibling-sum privacy leakage + residual
   negative/omission risk (Buterin) + why no ZK yet; COMPLIANCE.md gains
   redemption-regime comparison table (MiCA/NYDFS/GENIUS) and freeze
   lifecycle. Cite this note.

Day 3 (2027-01-01) — hardening/release slice:

5. **Verifier CLI** (with Eng-2's CLI work): `parmint verify-attestation
   file.json [--max-age-days 35]`, `parmint verify-proof proof.json
   --root <hex> --total <n>`; exit codes + human-readable failures. This is
   the single highest-trust feature per exchange practice.
6. **Monthly-disclosure renderer:** attestation → Markdown report in the
   GENIUS/AICPA shape (composition %, average tenor, custodian table,
   coverage, examination/certification blocks, explicit "not examined"
   banner when absent).
7. **Property tests:** random liability sets → proof verifies; any single-
   field tamper → verification fails; eligibility assessment is monotonic
   (adding ineligible reserves never improves coverage).
8. **Screening record fields:** `listVersion`, `screenedAt`, retention-until
   timestamp in audit entries; rescreen-on-list-update hook documented.

Explicitly **not** proposed for the 3-day build: ZK proofs, real vendor
integration, mainnet anything, or claiming GENIUS/MiCA compliance. The goal
is that Parmint's data model stops being *incapable* of expressing what
regulators and examiners require, and that its docs state residual trust as
plainly as Buterin and Circle do.

## Sources

Primary/near-primary: Buterin proof-of-solvency essay; Circle blocklisting
help page. Law-firm/regulator-adjacent: Davis Polk & Cooley on NYDFS
guidance; Forvis Mazars on GENIUS/AICPA. Everything else is commercial or
editorial secondary material, used for orientation and cross-checked across
at least two sources for load-bearing claims (GENIUS reserve list, monthly
examination + certification, MiCA 30%/60% deposit floors, par redemption).
Full URLs are inline above. Re-verify against primary texts before any
external claim.
