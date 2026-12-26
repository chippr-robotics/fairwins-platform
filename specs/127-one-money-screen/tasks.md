# Tasks: One money screen (spec 127)

- [x] T001 `appNav.js`: mode paths, asset paths, legacy mapping; retire the Transfer item.
- [x] T002 `LegacyMoneyRedirects.jsx`, used by `App.jsx` for `/wagers` and `?tab=paytransfer`.
- [x] T003 `PayPanel`: From, vault wording, Max, fee line, linked asset, Bitcoin price (US1).
- [x] T004 `AmountKeypad`: paste, asset decimals, sizes that fit one phone screen.
- [x] T005 `HomeScreen`: mode in the URL; `WagerActions` and `MembershipBanner` (US2).
- [x] T006 `TradeSection` and `BridgePanel`; the `swap` gate moves to the Swap tab (US3).
- [x] T007 Search index, portfolio sheet, network card and admin links (US4, FR-009).
- [x] T008 Delete `TransferForm`, `TransferAssetSelect`, `PayTransferPanel`, `Dashboard` and
  `OpenChallengeModal`, whose last consumer was the dashboard.
- [x] T009 Port or replace the unit tests of what was deleted.
- [x] T010 Cypress specs in all three tiers; matrix rows to `covered`.
- [x] T011 Developer guide, user guide, workbook and `CLAUDE.md`.
- [x] T012 Capture review at five widths, light and dark (SC-004).
- [x] T013 `witness`.
