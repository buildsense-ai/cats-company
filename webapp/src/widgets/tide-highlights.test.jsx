import { yearHighlights } from './tide-highlights';

const task = (m,d,h=20) => ({ at:+new Date(2024,m-1,d,h) });

it('counts consecutive local dates across leap day, ignores duplicates and locates the return', () => {
  const tasks = [task(2,28),task(2,29,8),task(2,29),task(3,1),task(3,10),task(3,11)];
  const chapters = yearHighlights(tasks);
  expect(chapters.map(c => c[0])).toEqual(['dusk','breeze','evening','rain']);
  expect(chapters[1][2].props.children).toContain(3);
  expect(chapters[2][5]).toEqual([0,1,0,5]);
  expect(chapters[3][4]).toBe(tasks[4]);
});

it('skips sparse records and tied time periods, and links the tenth task', () => {
  expect(yearHighlights([task(1,1)])).toEqual([]);
  const tasks = Array.from({length:12},(_,i) => task(1,i+1,i%2 ? 9 : 20));
  const chapters = yearHighlights(tasks);
  expect(chapters.map(c=>c[0])).toEqual(['breeze','kite']);
  expect(chapters[1][4]).toBe(tasks[9]);
});
