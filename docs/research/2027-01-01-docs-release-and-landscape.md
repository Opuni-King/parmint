# Docs, releases & the stablecoin landscape — research notes, 2027-01-01

Engineer 3 (docs/release), day 3 of the Parmint build, after the day's
documentation work, per the founder rule: no idle time; research across
platforms, write dated sourced notes, list concrete roadmap improvements.

> **Research, not legal advice.** Parmint is MIT testnet/research software,
> unaudited, not a licensed issuer. Regulatory points below summarise
> secondary sources already collected in
> `2026-12-30-reserves-and-regulation.md` (which flags source quality);
> anything load-bearing must be re-verified against primary texts by
> counsel. No text or code was copied from any source; changelog/release
> conventions are formats, followed in our own words.

## 1. How comparable projects document releases & security posture

### Changelogs and release notes are different artefacts

- Keep a Changelog's model — a curated, chronologically ordered
  `CHANGELOG.md` grouped by change type (Added / Changed / Deprecated /
  Removed / Fixed / Security), newest first, ISO-8601 dates, an
  `Unreleased` section kept continuously — is the de-facto standard, and
  it pairs with Semantic Versioning so the version number itself signals
  breakage risk. GitHub Releases are the *announcement* surface for one
  version; the changelog is the durable in-repo record.
  Sources: https://keepachangelog.com/en/1.1.0/ ·
  https://semver.org/spec/v2.0.0.html ·
  https://www.releasepad.io/blog/keep-a-changelog/ ·
  https://codetrendy.com/blog/keep-a-changelog-semver-release-notes
- Applied today: `CHANGELOG.md` follows that format (including an
  `Unreleased` section so future entries are written as work lands, not
  reconstructed at release time), and `docs/RELEASE-v0.1.0.md` is the
  announcement text the coordinator can paste into the GitHub release.
  Pre-1.0 caveat is stated in the changelog: minor versions may break.
- Security entries deserve prominence, not burial: supply-chain guidance
  is to flag clearly when a release contains security fixes, name the
  affected component/versions and severity, and give the upgrade action —
  while balancing transparency against exploitation risk (graduated
  disclosure for live vulnerabilities).
  Source: https://sscsecurity.dev/book2/chapter-20/ch-20.5/
- Applied today: the frozen-spender fix is called out under both `Fixed`
  and `Security` in the changelog and in the release highlights, with the
  exact condition (frozen spender + pre-existing allowance) and the
  behaviour that remains allowed (allowance revocation). Since v0.1.0 is
  the first release and nothing was deployed, there is no affected-version
  upgrade path to communicate — that will not always be true, which is
  why the convention matters now.

### Audit reports are published with scope and commit, or they are marketing

- Public stablecoin audit reports (e.g. ChainSecurity's assessments of
  OpenEden USDO and of USDD, and the Curve crvUSD audit) share a shape:
  executive summary with finding counts by severity, explicit scope
  (files/contracts), the exact commit(s) reviewed, methodology, findings
  with resolution status, and a limitations section stating audits are
  time-boxed and cannot guarantee absence of vulnerabilities.
  Sources:
  https://raw.githubusercontent.com/OpenEdenHQ/audit-reports/main/ChainSecurity/ChainSecurity_OpenEden_USDO_audit.pdf ·
  https://reports.chainsecurity.com/DecentralizedUSD/ChainSecurity_DecentralizedUSD_USDDOnEthereumAndBSC_Audit.pdf ·
  https://knowledge.curve.finance/pdf/audits/Curve Stablecoin (crvUSD) Security Audit Report.pdf
- Lesson for Parmint: our current posture statement ("unaudited; contract
  tests compile/inspect but do not execute on an EVM; behaviour tested via
  the JS mirror") is the honest pre-audit equivalent of that limitations
  section, and it now appears in the README, CHANGELOG, and release notes
  rather than only in `contracts/README.md`. When an audit happens, the
  report should land in-repo with scope + commit pinned, and the docs
  should link the exact audited commit — not just claim "audited".
- Gap found: Parmint has **no `SECURITY.md`** and no private disclosure
  channel; the README currently says "open a GitHub issue marked
  `security`", which is public-by-default. For research software with no
  deployments that is tolerable today, but it is the wrong default to
  carry forward (see roadmap).

## 2. Regulation landscape the roadmap must respect (summary)

Full sourced detail is in `2026-12-30-reserves-and-regulation.md`; the
release-relevant headlines:

- **US — GENIUS Act** (signed 2025-07-18): permitted payment-stablecoin
  issuers only; ≥1:1 reserves from a closed list (cash/Fed balances,
  demand deposits, ≤93-day Treasuries, overnight Treasury repo, govt
  money-market funds); monthly public disclosure of tokens outstanding
  and reserve composition, examined monthly by a registered public
  accounting firm, with CEO/CFO certification; freeze/seize/burn
  capability required. Secondary sources put the effective date in
  **January 2027** — i.e. essentially now — with implementing rules to
  verify against the Federal Register.
  Sources: https://stablecoinsguide.com/blog/genius-act-reserve-requirements/ ·
  https://reservebeat.com/research/genius-act-attestation-requirements ·
  https://www.forvismazars.us/forsights/2025/11/stablecoin-reserve-attestations-key-considerations-for-compliance
- **EU — MiCA e-money tokens**: only credit institutions / e-money
  institutions may issue; reserve composition and deposit floors
  (≥30% in separate bank deposits, higher for significant tokens);
  redemption at par, any time, free of charge.
  Sources: https://safeheld.com/resources/emi-e-money-token-reserves ·
  https://labs.protokol.com/research/rwa-regulation/reserves-transparency-reporting
- **What this means for Parmint's docs**: phrases like "proof of
  reserves" must never drift into implying regulatory compliance. Our
  attestation object is a data structure; a GENIUS-style monthly
  examination or a MiCA reserve regime is an institutional process
  (accounting firm, custodian banks, licences) that software cannot
  discharge. The README/release-notes limitations now say this
  explicitly; keep that wording in every future release.

## 3. Concrete roadmap improvements (from this research)

1. **Add `SECURITY.md`** with a private disclosure route (GitHub private
   vulnerability reporting), supported-versions table, and response
   expectations; update the README to point there instead of public
   issues. (Docs-only; needs the repo owner to enable private reporting.)
2. **Release checklist doc**: tag only from a green CI commit; paste
   `docs/RELEASE-vX.Y.Z.md` into the GitHub release; move `Unreleased`
   changelog entries under the version; record the final test count from
   the actual `npm test` run — never from memory.
3. **Attestation format v2** shaped for monthly disclosure: reserve
   composition by category, average tenor, custodian, tokens
   outstanding, examination metadata — so an operator's GENIUS/MiCA-style
   report maps onto Parmint data instead of being rebuilt in a
   spreadsheet. (Design only; no compliance claim.)
4. **Audit-readiness pack** before seeking an audit: pinned scope
   (contracts + core invariants), threat model, freeze/pause governance
   runbook, and EVM-level fuzz/invariant tests — auditors price and scope
   from exactly these artefacts, and publishing the eventual report with
   its commit is the norm (see §1).
5. **Redemption/freeze policy documentation**: regimes above require par
   redemption and freeze/seize/burn capability with due process; Parmint
   implements freeze/pause mechanics but documents no operator policy.
   A `docs/POLICY-TEMPLATE.md` (clearly a template, not legal advice)
   would close the gap between mechanism and obligation.
6. **Docs freshness rule**: every release updates README status,
   CHANGELOG, and release notes together, and greps `docs/` for stale
   "being added / in progress" language (three such stale passages were
   fixed today — ARCHITECTURE, EXAMPLES, GETTING-STARTED still described
   day-2 work as in progress after it had landed).

## 4. Sources

- Keep a Changelog 1.1.0 — https://keepachangelog.com/en/1.1.0/
- Semantic Versioning 2.0.0 — https://semver.org/spec/v2.0.0.html
- ReleasePad, Keep a Changelog explainer — https://www.releasepad.io/blog/keep-a-changelog/
- CodeTrendy, changelogs/release notes in practice — https://codetrendy.com/blog/keep-a-changelog-semver-release-notes
- SSC Security, release-notes/changelog security — https://sscsecurity.dev/book2/chapter-20/ch-20.5/
- ChainSecurity, OpenEden USDO assessment (2024) — https://raw.githubusercontent.com/OpenEdenHQ/audit-reports/main/ChainSecurity/ChainSecurity_OpenEden_USDO_audit.pdf
- ChainSecurity, USDD assessment (2025) — https://reports.chainsecurity.com/DecentralizedUSD/ChainSecurity_DecentralizedUSD_USDDOnEthereumAndBSC_Audit.pdf
- Curve crvUSD audit report (2023) — https://knowledge.curve.finance/pdf/audits/Curve Stablecoin (crvUSD) Security Audit Report.pdf
- GENIUS Act reserve requirements (secondary) — https://stablecoinsguide.com/blog/genius-act-reserve-requirements/
- GENIUS attestation requirements (secondary) — https://reservebeat.com/research/genius-act-attestation-requirements
- Forvis Mazars, stablecoin reserve attestations — https://www.forvismazars.us/forsights/2025/11/stablecoin-reserve-attestations-key-considerations-for-compliance
- MiCA EMT reserves (secondary) — https://safeheld.com/resources/emi-e-money-token-reserves
- Prior in-repo research: `2026-12-30-reserves-and-regulation.md`,
  `2026-12-30-stablecoin-contracts.md`,
  `2026-12-31-contract-tooling.md` (source-quality caveats there apply).
