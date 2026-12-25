import { formatDate } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCalendar } from '@/components/calendar/engine/calendar-context';
import { navigateDate, rangeText } from '@/components/calendar/engine/helpers';
import type { TCalendarView } from '@/components/calendar/engine/types';
import { Button } from '@/components/ui/button';

export function DateNavigator({ view }: { view: TCalendarView }) {
  const { selectedDate, setSelectedDate } = useCalendar();
  const range = rangeText(view, selectedDate);
  const heading = formatDate(
    selectedDate,
    view === 'day' ? 'MMMM d, yyyy' : view === 'year' ? 'yyyy' : 'MMMM yyyy',
  );
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0">
        <p className="truncate font-display text-[15px] font-medium" title={heading}>
          {heading}
        </p>
        {view === 'week' ? (
          <p className="truncate text-[11px] text-[var(--color-text-muted)]" title={range}>
            {range.replaceAll(/,? \d{4}/g, '').replace(' - ', ' – ')}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Previous date range"
          onClick={() => setSelectedDate(navigateDate(selectedDate, view, 'previous'))}
        >
          <ChevronLeft className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Next date range"
          onClick={() => setSelectedDate(navigateDate(selectedDate, view, 'next'))}
        >
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}
