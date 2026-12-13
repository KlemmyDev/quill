---
id: game
title: Games
keywords: game, play, match, matching, memory game, puzzle, race, timer, score, level, challenge, guess, bingo, word search, hangman, snake
summary: Simple, fair games with clear goals and big buttons.
---
GAME PATTERN:
- Say the goal in one line on the start screen, then a big "Play" button.
- Show score, lives or time in a k-row at the top, always visible.
- Tap or click controls only, sized for fingers. If you use arrows, add on-screen arrow buttons too.
- Start easy and get harder each level. Never end with no way to continue: always offer "Play again".
- Keep state in one JS object; redraw from it after every move. Use requestAnimationFrame only for real animation.
- Short sounds are not available; use the kit animations (is-right / is-wrong classes, Kit.celebrate) for feedback.
- For memory or matching games build the cards from an array and Kit.shuffle it; check a pair only after two taps and lock taps while flipping back.
