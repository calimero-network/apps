import React from 'react';
import { useCalendar } from '../../hooks/useCalendar';
import { useModal } from '../../hooks/useModal';
import { useTypedSelector } from '../../hooks/useTypedSelector';
import Header from '../common/header/Header';

import './calendar.scss';
import YearCalendar from './components/year-calendar/YearCalendar';
import MonthCalendar from './components/month-calendar/MonthCalendar';
import WeekCalendar from './components/week-calendar/WeekCalendar';
import CalendarSidebar from './components/calendar-sidebar/CalendarSidebar';

interface CalendarProps {
  /** The event to start on: its day, with it open. One that is gone starts on today. */
  openEvent?: string;
  onBack?: () => void;
  onOpenBookingLinks?: () => void;
}

// The app shell: the floating top bar, then the rail beside the grid. The
// shell fills the viewport and only the grid scrolls, so the bar and the rail
// stay put.
export default function Calendar({ openEvent, onBack, onOpenBookingLinks }: CalendarProps) {
  const [linked] = React.useState(
    useTypedSelector(({ events }) => events.events).find((e) => e.id === openEvent),
  );
  const { openModalEdit } = useModal();
  React.useEffect(() => {
    if (linked) openModalEdit({ eventData: linked, eventId: linked.id });
    // Once, as the calendar opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { state, functions } = useCalendar({
    selectedDate: linked ? new Date(linked.start) : new Date(),
  });
  return (
    <div className="calendar-shell">
      <Header
        onClickArrow={functions.onClickArrow}
        displayedDate={state.displayedDate}
        onChangeOption={functions.setMode}
        selectedOption={state.mode}
        onBack={onBack}
        onOpenBookingLinks={onOpenBookingLinks}
      />
      <div className="calendar-shell__body">
        <CalendarSidebar
          selectedDay={state.selectedDay}
          onSelectDate={functions.onChangeState}
        />
        <section className="calendar">
          {state.mode === 'year' && (
            <YearCalendar
              selectedDay={state.selectedDay}
              selectedMonth={state.selectedMonth}
              monthesNames={state.monthesNames}
              weekDaysNames={state.weekDaysNames}
              calendarDaysOfYear={state.calendarDaysOfYear}
              onChangeState={functions.onChangeState}
            />
          )}

          {state.mode === 'month' && (
            <MonthCalendar
              weekDaysNames={state.weekDaysNames}
              calendarDaysOfMonth={state.calendarDaysOfMonth}
              selectedMonth={state.selectedMonth}
              onClickArrow={functions.onClickArrow}
            />
          )}

          {state.mode === 'week' && (
            <WeekCalendar
              weekDays={state.weekDays}
              weekDaysNames={state.weekDaysNames}
            />
          )}
        </section>
      </div>
    </div>
  );
}
