---
id: flashcards
title: Flashcards
keywords: flashcard, flashcards, flash cards, vocabulary, vocab, words, definitions, memorise, memorize, cards
summary: Flip cards with sorting into "know it" and "still learning".
---
FLASHCARDS PATTERN:
- One card at a time: <button class="k-flash"><div class="k-front">word</div><div class="k-back">meaning</div></button>; tapping toggles class is-flipped.
- Under it: "Still learning" (k-btn-ghost) and "Got it" (k-btn). Cards marked "still learning" come back later in the round.
- Show progress ("4 of 12") and a k-progress bar. End with how many were known and "Practise the tricky ones".
- Add a small "Read it to me" k-btn-small that calls Kit.say(text).
