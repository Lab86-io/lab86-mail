import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// Swift tests exercise the speech callbacks. These checks cover the SwiftUI
// closures that connect the composer and the review sheet to their models.
test('dictation leaves route selection to the user and classifies the completed draft', () => {
  const composer = readFileSync('apps/ios/Lab86Mail/Features/Assistant/AssistantComposer.swift', 'utf8');
  expect(composer).toContain('DictationButton(voice: voice, draft: $draft)');
  expect(composer).not.toContain('model.presetRoute(.ask)');
  expect(composer).toMatch(
    /!capturing, !voice\.input\.transcript\.isEmpty \{ model\.updateDraft\(routeText\(draft\)\)/,
  );
  expect(composer).toMatch(/var canSend: Bool \{[^}]+!voice\.input\.isCapturing/);
});

test('the review must still be visible after approval before opening the investigation', () => {
  const source = readFileSync('apps/ios/Lab86Mail/Features/Mail/MailAgentsView.swift', 'utf8');
  const review = source.slice(
    source.indexOf('private struct AgentReview:'),
    source.indexOf('private struct AgentSetup:'),
  );
  expect(review).toContain('.onDisappear { isVisible = false }');
  expect(review).toMatch(/Button\("Close"\) \{\s+isVisible = false\s+dismiss\(\)/);
  const action = review.slice(review.indexOf('private func submit('));
  expect(action).toMatch(/guard await model\.submit\([^\n]+\),\s+isVisible else \{ return \}\s+dismiss\(\)/);
  expect(action.indexOf('navigation.openWork(')).toBeGreaterThan(action.indexOf('isVisible else'));
});
