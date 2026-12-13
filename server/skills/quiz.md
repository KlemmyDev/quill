---
id: quiz
title: Quizzes and practice
keywords: quiz, test me, practice, practise, questions, trivia, revision, revise, spelling, times tables, multiplication, quiz me, worksheet, homework, learn
summary: One question at a time, instant feedback, a score at the end.
---
QUIZ AND PRACTICE PATTERN:
1. Start screen: title, what it covers, how many questions, a big "Start" k-btn.
2. Question screen: a k-progress bar and "Question 3 of 8" above; the question large; answers as <div class="k-choices"> with <button class="k-choice"> (3 or 4 options). Typed answers use <input class="k-input" inputmode="numeric"> plus a "Check" button.
3. After an answer: lock the choices (Kit.mark(btn, isRight, rightBtn)), show <div class="k-feedback good|bad"> with a one-line reason, then a "Next" button. Wrong answers always show the right one and why.
4. End screen (class k-done): the score as k-big ("6 / 8"), a kind message that fits the score, stars (k-stars), "Try again" (reshuffles) and "Review answers".
- Keep questions in a JS array of objects: {q, choices, answer, why}. Shuffle questions and choices with Kit.shuffle. 8 to 10 questions unless asked.
- Make wrong options believable (common mistakes), not silly.
- For maths, generate numbers in code with Kit.rand and compute the answer in code, so it is always right.
