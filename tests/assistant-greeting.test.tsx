import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssistantGreeting, assistantGreeting } from '../components/shell/AssistantGreeting';

describe('the greeting of an empty chat', () => {
  test('it is a true sentence for the hour, with the first name', () => {
    expect(assistantGreeting({ hour: 2, name: ' Alex Morgan ' })).toBe('It is late, Alex.');
    expect(assistantGreeting({ hour: 9, name: 'Sam Lee' })).toBe('Good morning, Sam.');
    expect(assistantGreeting({ hour: 12, name: 'Sam Lee' })).toBe('Good afternoon, Sam.');
    expect(assistantGreeting({ hour: 21, name: 'Sam Lee' })).toBe('Good evening, Sam.');
  });

  test('it leaves the name out when no usable name is available', () => {
    for (const name of [undefined, null, '', '  ', 'alex@example.test'])
      expect(assistantGreeting({ hour: 9, name })).toBe('Good morning.');
  });

  test('it names the open item first, then the scope of the chat', () => {
    expect(
      assistantGreeting({ hour: 9, name: 'Alex', openItem: ' Photography dates ', scopeLabel: 'Home' }),
    ).toBe('You have “Photography dates” open.');
    expect(assistantGreeting({ hour: 9, name: 'Alex', openItem: ' ', scopeLabel: 'Home' })).toBe(
      'This chat stays with Home.',
    );
  });

  test('it renders without an authentication provider', () => {
    const html = renderToStaticMarkup(<AssistantGreeting hour={9} userName="Alex Morgan" />);
    expect(html).toContain('Good morning, Alex.');
    expect(html).toContain('data-assistant-greeting');
  });
});
