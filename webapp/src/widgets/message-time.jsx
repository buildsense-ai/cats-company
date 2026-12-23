import React, { createContext, memo, useContext, useEffect, useState } from 'react';

const MessageDay = createContext(null);
const localMidnight = () => new Date().setHours(0, 0, 0, 0);

// One clock for the transcript. Only timestamps need to repaint at midnight.
export function MessageDayProvider({ children }) {
  const [today, setToday] = useState(localMidnight);
  useEffect(() => {
    let timer;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(localMidnight());
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, next.getTime() - now.getTime() + 50);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return <MessageDay.Provider value={today}>{children}</MessageDay.Provider>;
}

export const MessageTime = memo(function MessageTime({ value }) {
  const today = useContext(MessageDay) ?? localMidnight();
  if (value == null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const year = date.getFullYear();
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  const fullDate = `${year}年${monthDay}`;
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const day = new Date(year, date.getMonth(), date.getDate()).getTime();
  const tomorrow = new Date(year, date.getMonth(), date.getDate() + 1).getTime();
  const label = day === today ? '今天' : tomorrow === today ? '昨天'
    : year === new Date(today).getFullYear() ? monthDay : fullDate;
  return (
    <time className="v3-msg-time" dateTime={value} title={`${fullDate} ${time}`}>
      {label} {time}
    </time>
  );
});
