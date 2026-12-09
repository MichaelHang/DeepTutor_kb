import assert from "node:assert/strict";
import test from "node:test";
import { optionIsAnswer } from "../lib/question-bank-answers";

test("option matching accepts a letter key", () => {
  assert.equal(
    optionIsAnswer("B", "To remove all trees from wide streets.", "B"),
    true,
  );
  assert.equal(
    optionIsAnswer("A", "To find places with little existing shade.", "B"),
    false,
  );
});

test("option matching accepts stored choice text from reading quizzes", () => {
  assert.equal(
    optionIsAnswer(
      "B",
      "To remove all trees from wide streets.",
      "To remove all trees from wide streets.",
    ),
    true,
  );
  assert.equal(
    optionIsAnswer(
      "A",
      "To find places with little existing shade.",
      "To find places with little existing shade.",
    ),
    true,
  );
  assert.equal(
    optionIsAnswer(
      "A",
      "To find places with little existing shade.",
      "To remove all trees from wide streets.",
    ),
    false,
  );
});

test("option matching ignores extra whitespace and letter prefixes", () => {
  assert.equal(
    optionIsAnswer("A", "Atlantic  ocean", "  atlantic ocean "),
    true,
  );
  assert.equal(optionIsAnswer("B", "Shade pavement", "B. Shade pavement"), true);
  assert.equal(
    optionIsAnswer("B", "Shade pavement", "B) Shade pavement"),
    true,
  );
  assert.equal(optionIsAnswer("A", "Shade pavement", ""), false);
});

test("option matching accepts every option a multiple-choice answer names", () => {
  // A multi-choice answer is a list: "A,C". Marking one option means the
  // answer is visible; marking none means the learner cannot see it at all.
  assert.equal(optionIsAnswer("A", "Pacific", "A,C"), true);
  assert.equal(optionIsAnswer("C", "Arctic", "A,C"), true);
  assert.equal(optionIsAnswer("B", "Atlantic", "A,C"), false);
  assert.equal(optionIsAnswer("D", "Baltic", "A,C"), false);
  // The separators do not matter.
  assert.equal(optionIsAnswer("A", "Pacific", "A, C"), true);
  assert.equal(optionIsAnswer("C", "Arctic", "A;C"), true);
  assert.equal(optionIsAnswer("A", "Pacific", "A C"), true);
});

test("option matching keeps an answer that is a body, not a list", () => {
  // "Pacific Ocean" splits into two words, never into single letters.
  assert.equal(optionIsAnswer("B", "Pacific Ocean", "Pacific Ocean"), true);
  assert.equal(optionIsAnswer("A", "Arctic Ocean", "Pacific Ocean"), false);
});
