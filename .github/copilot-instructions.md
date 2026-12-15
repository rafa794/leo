# Copilot instructions

Everything an agent needs to work on Leo is in [`AGENTS.md`](../AGENTS.md) at the repository root:
what the project is, its rules (free, local, no GPU required, no paid services, translations for every UI text),
core concepts and known traps, plus a table pointing to `docs/agents/*.md` per area (video, photo, makeup, effects / AI,
texts / stickers / music, commands, phone, tests / releases). **Read it, then only the area file the task is about.**

Short version:
- Talk to the maintainer in Spanish; code and docs in English; UI text in Spanish first + `src/i18n/{en,fr,pt}.json`.
- Tracks are ordered top → bottom and the top one is in front; keep both timelines in that order.
- While developing: `npx tsc --noEmit -p .` after changes (+ a unit test now and then). Only before a release:
  `npm test`, `npm run test:app`, then rebuild the app (`npm run mac:build`). Publish only when the maintainer asks.
- Ask multiple-choice questions before big features, then build all of it.
- Never commit secrets or signing keys, and never reference the maintainer's employer or work accounts.
- **Ongoing (Dec 2026): the Android app goes fully native except the interface.** Before touching Android, video
  engine, sound or AI, read the «Hand-over» at the top of `docs/agents/native-inventory.md` and keep it updated after
  every step (sessions can expire).
