---
name: quillshield-pre-audit
description: Run a QuillShield AI-Powered Code Review on a Foundry Solidity repository, show the fixed price, wait for confirmation, then triage findings, help apply fixes, and re-scan.
---

# QuillShield pre-audit review

Use this skill when a user wants QuillShield to review a Solidity repository before an audit or a release. QuillShield runs an AI-Powered Code Review and reports findings, with proofs of concept where it can build them. It does not replace a manual audit, and never say that AI replaces auditors.

## 1. Check the project

- The repository must be a Foundry project: a `foundry.toml` at its root and Solidity (`.sol`) files under `src/`.
- If it is a Hardhat-only project, or its code is Solana, Move, Cairo or Rust only, stop. Tell the user that QuillShield supports Solidity in Foundry projects today, and do not quote or upload anything.

## 2. Check the wallet

- Call `get_wallet` first and tell the user their balance in USD.

## 3. Scope and quote

- Scope the `.sol` files under `src/`. Leave out tests, `lib/`, mocks and scripts unless the user asks for them.
- Call `submit_audit` with `pay: false`: `dir_path` for a local folder or `git_url` for a GitHub or GitLab.com repository, and `scope` with the files.
- Show the fixed price in USD from the quote and the number of lines it covers. Take prices only from the quote; never estimate one.
- If the user has a coupon, call `apply_coupon` and show the new price.

## 4. Wait for an explicit yes

- Spend nothing until the user clearly agrees to this price.
- Then call `pay_quote` with `confirm: true`. Payment comes only from the organization wallet. Never ask for a card and never start any other payment.
- If the result is `wallet_topup_required`, show the user the shortfall (`shortfall_usd`) and the link https://shield.quillaudits.com/topup, and say that QuillShield needs a wallet top-up before this audit can start. After they top up, call `get_wallet`, and when the balance covers the quote, call `pay_quote` with `confirm: true` again.

## 5. Follow the review

- Call `watch_audit` until the review finishes, then `list_findings`. Findings show once the review is complete.

## 6. Triage and fix

- Go through the findings from the highest severity down: the issue, where it is (file and line) and its impact as the report describes it.
- Offer to help fix them in the code. Make each change only when the user agrees, and keep it to the finding.
- Call `get_report` when the user wants the full report.

## 7. Re-scan

- After fixes, offer a new review of the changed code. It gets its own quote, and the same rules apply: show the price, wait for a clear yes, and pay only with `confirm: true`.

## 8. Pull request checks

- After a full review of a GitHub or GitLab.com repository, tell the user it includes five pull request checks against the security graph from this review. After those, a check costs $5 for up to 50 added lines of Solidity plus $0.10 for each added line after that. Setup guide: https://shield.quillaudits.com/guides/check-every-pull-request-on-github/

## What to say

- Call the product QuillShield, made by QuillAudits, and the service an AI-Powered Code Review. Name no other product or brand of ours.
- If the user asks about quality, the only figure to give is: "During private beta, 90% of the findings our auditors reviewed on client Solidity code were valid."
- Do not describe proofs of concept as verified or validated, and do not claim bounty payouts, that an auditor reviewed every finding, isolated or sandboxed execution, or better benchmark results than other tools. Leave benchmark scores out unless the user asks.

## Tool path

`get_wallet`, `submit_audit` with `pay: false`, `apply_coupon` (optional), `pay_quote` with `confirm: true`, `watch_audit`, `list_findings`, `get_report`.
