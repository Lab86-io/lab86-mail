import { describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { AddEditEventDialog } from '../components/calendar/engine/add-edit-event-dialog';
import { CalendarProvider } from '../components/calendar/engine/calendar-context';
import { CalendarWeekView } from '../components/calendar/engine/calendar-week-view';
import { DndProvider } from '../components/calendar/engine/dnd-context';
import { DraggableEvent } from '../components/calendar/engine/draggable-event';
import type { IEvent } from '../components/calendar/engine/interfaces';
import { ResizableEvent } from '../components/calendar/engine/resizable-event';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const inCalendar = (node: ReactNode) => (
  <CalendarProvider users={[{ id: 'cal', name: 'Work', picturePath: null }]} events={[]} view="week">
    <DndProvider>{node}</DndProvider>
  </CalendarProvider>
);

describe('the week opens fast', () => {
  test('each half hour can open the form, and the grid is readable in the first frame', () => {
    const html = renderToStaticMarkup(
      inCalendar(<CalendarWeekView singleDayEvents={[]} multiDayEvents={[]} />),
    );
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(7 * 48);
    expect(html).not.toContain('opacity:0');
  });

  test('a form is built when the user opens it', async () => {
    const slot = (
      <AddEditEventDialog startDate={new Date(2030, 0, 7)} startTime={{ hour: 9, minute: 30 }}>
        <button type="button">Nine thirty</button>
      </AddEditEventDialog>
    );
    // The form needs the calendar. A closed slot does not.
    let closed!: ReturnType<typeof create>;
    await act(async () => {
      closed = create(slot);
    });
    expect(closed.root.findByType('button').props['aria-expanded']).toBe(false);

    let page!: ReturnType<typeof create>;
    await act(async () => {
      page = create(inCalendar(slot));
    });
    await act(async () => page.root.findByType('button').props.onClick({ defaultPrevented: false }));
    const trigger = page.root.findByType('button').props;
    expect(trigger['aria-haspopup']).toBe('dialog');
    expect(trigger['aria-expanded']).toBe(true);
    expect(trigger.children).toBe('Nine thirty');
    // The same button closes it, and the form stays for the next time.
    await act(async () => trigger.onClick({ defaultPrevented: false }));
    expect(page.root.findByType('button').props['aria-expanded']).toBe(false);
  });

  test('an event of the last visit does not move and does not change its length', () => {
    const event = {
      id: 'e1',
      title: 'Garden plan',
      startDate: '2030-01-07T09:00:00.000Z',
      endDate: '2030-01-07T10:00:00.000Z',
      color: 'blue',
      description: '',
      user: { id: 'cal', name: 'Work', picturePath: null },
    } as IEvent;
    const htmlOf = (readOnly: boolean) =>
      renderToStaticMarkup(
        inCalendar(
          <ResizableEvent event={{ ...event, readOnly }}>
            <DraggableEvent event={{ ...event, readOnly }}>Garden plan</DraggableEvent>
          </ResizableEvent>,
        ),
      );
    expect(htmlOf(false)).toContain('draggable="true"');
    expect(htmlOf(false)).toContain('ns-resize');
    expect(htmlOf(true)).toContain('draggable="false"');
    expect(htmlOf(true)).not.toContain('ns-resize');
  });
});
