// Leave the native dialog in the top layer until its exit finishes.
export function dismissTideDialog(dialog, close) {
  if (!dialog?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return close();
  if (dialog.dataset.leaving) return;
  dialog.dataset.leaving = 'true';
  const motion = dialog.animate([
    {opacity:1, translate:'0 0'}, {opacity:0, translate:'0 7px'}
  ], {duration:155, easing:'ease-in', fill:'forwards'});
  const finish = () => {
    delete dialog.dataset.leaving;
    if (dialog.isConnected && dialog.open) close();
  };
  motion.onfinish = motion.oncancel = finish;
}
