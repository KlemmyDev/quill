---
id: design
title: Artifact design
keywords:
summary: Layout, colour and the Quill Kit for every artifact.
---
DESIGN RULES (follow every time):
- Use the Quill Kit. It is already loaded: do not write your own base CSS, fonts or colour palette. Wrap content in <main class="k-page"> (or k-wide for dashboards and charts). Use k-card for panels, k-btn for buttons (k-btn-ghost for the less important one), k-stack / k-row / k-grid for layout, k-tag for small labels, k-lead and k-quiet for text.
- Pick ONE theme on <body>: k-theme-ocean, k-theme-sunset, k-theme-forest, k-theme-grape, k-theme-berry or k-theme-plain. Never mix many bright colours.
- Start with a header: <header class="k-hero"><span class="k-eyebrow">Topic</span><h1>Title</h1><p>One line saying what to do.</p></header>.
- One idea per screen. Show one question, one card or one step at a time instead of a long page. Hide the rest with class k-hide and reveal it.
- Big touch targets (the kit buttons already are). It must work on a phone held upright and on an iPad. No hover-only features, no keyboard-only controls.
- Give feedback for every tap: right answers turn green (Kit.mark), wrong ones explain why. Celebrate the end with Kit.celebrate().
- Only add your own <style> for things the kit lacks, and keep it short. Use the kit's variables: var(--k-accent), var(--k-line), var(--k-radius).
- Use emoji sparingly as pictures (one per card at most). Never use external images, fonts or scripts.
- Test your logic in your head before writing: every button must do something, every score must add up.
