# CatsCo Website Instructions

This is the public CatsCo marketing site, separate from the authenticated workspace in `webapp/`. CatsCo is an AI employee for non-technical office users: a user gives it a goal, authorizes a work environment, and receives a finished deliverable. Public copy describes user value and control, never implementation terms.

Design source of truth after the code itself: `design-system/catsco/MASTER.md` globally, `design-system/catsco/pages/<page>.md` per page.

## Brand and content judgment calls

- Brand spelling is always `CatsCo`.
- Visual tone: light, calm, professional, trustworthy, future-facing. Avoid generic AI purple, neon glow, robots, brains, chat bubbles, heavy glassmorphism, decorative particles.
- Do not invent customer logos, compliance certifications, availability claims or performance numbers.
- Legal text stays a clearly marked pre-launch draft until reviewed against the real operating entity and data flows.
- Verify 390px, 768px, 1024px and 1440px layouts visually; never hide horizontal overflow instead of fixing the overflowing element.

Page-specific work belongs in that page's component, stylesheet and design brief — not in shared chrome files (`App.tsx`, `site-routes.ts`, `Header/Footer`, `base.css`, site chrome styles), which are integration-owned.
