import { describe, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ApprovalCard } from '../components/tool-ui/approval-card';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the approval card in the conversation', () => {
  test('shows the words that go out, and only its two buttons answer', async () => {
    const answers: string[] = [];
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <ApprovalCard
          id="send"
          title="Send this email?"
          message="Thursday at two works for me."
          confirmLabel="Send"
          cancelLabel="Do not send"
          onConfirm={() => void answers.push('send')}
          onCancel={() => void answers.push('stop')}
        />,
      );
    });
    const card = view.root.findByProps({ 'data-slot': 'approval-card' });
    // Escape closes the chat around it. It must not refuse the request.
    expect(card.props.role).toBe('group');
    expect(card.props.onKeyDown).toBeUndefined();
    expect(JSON.stringify(view.toJSON())).toContain('Thursday at two works for me.');
    const button = (label: string) =>
      view.root
        .findAllByType('button')
        .find((node) => JSON.stringify(node.props.children).includes(`"${label}"`));
    await act(async () => button('Do not send')?.props.onClick({}));
    await act(async () => button('Send')?.props.onClick({}));
    expect(answers).toEqual(['stop', 'send']);
    await act(async () => view.unmount());
  });
});
