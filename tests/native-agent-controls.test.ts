import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// Swift tests exercise the speech callbacks. These checks cover the SwiftUI
// closures that connect the composer and the review sheet to their models.
test('dictation leaves route selection to the user and classifies the completed draft', () => {
  const composer = readFileSync('apps/ios/Lab86Mail/Features/Assistant/AssistantComposer.swift', 'utf8');
  // The button moves between two rows when the bar opens, so the bar stops the voice and not the button.
  expect(composer).toContain('DictationButton(voice: voice, draft: $draft, stopsOnDisappear: false)');
  expect(composer).toContain('.onDisappear { endVoice() }');
  expect(composer).not.toContain('model.presetRoute(.ask)');
  expect(composer).toMatch(
    /!capturing, !voice\.input\.transcript\.isEmpty \{ model\.updateDraft\(routeText\(draft\)\)/,
  );
  expect(composer).toMatch(/var canSend: Bool \{[^}]+!voice\.input\.isCapturing/);
});

test('the review must still be visible after approval before opening the investigation', () => {
  const source = readFileSync('apps/ios/Lab86Mail/Features/Mail/MailAgentsView.swift', 'utf8');
  const review = source.slice(
    source.indexOf('struct AgentReview:'),
    source.indexOf('private struct AgentSetup:'),
  );
  const today = readFileSync('apps/ios/Lab86Mail/Features/Today/TodayLivePage.swift', 'utf8');
  expect(today).toContain('AgentReview(model: model, item: item)');
  expect(today).toContain('model.desk(for: environment.sessionStore.ownerID)');
  expect(review).toContain('.onDisappear { isVisible = false }');
  expect(review).toMatch(/Button\("Close"\) \{\s+isVisible = false\s+dismiss\(\)/);
  const action = review.slice(review.indexOf('private func submit('));
  expect(action).toMatch(/guard await model\.submit\([^\n]+\),\s+isVisible else \{ return \}\s+dismiss\(\)/);
  expect(action.indexOf('navigation.openWork(')).toBeGreaterThan(action.indexOf('isVisible else'));
});

test('sign-out only dismisses Live Activities that belonged to the departing session', () => {
  const source = readFileSync('apps/ios/Lab86Mail/Core/Widget/TodayWidgetBridge.swift', 'utf8');
  const clear = source.slice(source.indexOf('static func clear()', source.indexOf('enum WorkWidgetBridge')));
  const [snapshot, cleanup] = clear.split('Task {');
  expect(snapshot).toContain('Set(Activity<WorkActivity>.activities.map(\\.id))');
  expect(cleanup).toContain(
    'for activity in Activity<WorkActivity>.activities where ids.contains(activity.id)',
  );
  expect(cleanup).toContain('await activity.end(nil, dismissalPolicy: .immediate)');
});
