// This one-shot visual hint belongs to the local draft, never the message.
// Reopening a parked preview or editing a saved card must not replay it.
export function annotationArrival(origin) {
  const created = performance.now();
  let pending = true;
  return () => {
    if (!pending || performance.now() - created > 1000) return null;
    pending = false;
    return { origin };
  };
}

export function applicationAnnotationArrival({ frame, target }) {
  const rect = target?.rect;
  const box = frame?.getBoundingClientRect();
  if (!rect || !box) return annotationArrival();
  const width = box.width - frame.clientLeft * 2;
  const height = box.height - frame.clientTop * 2;
  return annotationArrival({
    left: box.left + frame.clientLeft + width * rect.x,
    top: box.top + frame.clientTop + height * rect.y,
    width: width * rect.width, height: height * rect.height,
  });
}

// Only reveal inside the tray. scrollIntoView would also move the conversation.
export function revealAnnotationCard(card) {
  const tray = card.parentElement;
  const bounds = tray.getBoundingClientRect();
  const row = card.getBoundingClientRect();
  if (row.bottom > bounds.bottom) tray.scrollTop += row.bottom - bounds.bottom;
  else if (row.top < bounds.top) tray.scrollTop -= bounds.top - row.top;
}

export function animateAnnotationArrival(card, arrival) {
  const hint = arrival?.();
  if (!hint) return;
  revealAnnotationCard(card);
  if (!card.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const { origin } = hint;
  const thumbnail = card.querySelector('.v3-file-annotation-card-thumbnail');
  const target = thumbnail.getBoundingClientRect();
  if (!(target.width && target.height && origin?.width > 0 && origin.height > 0)) return;
  const image = thumbnail.querySelector('img') || (thumbnail.tagName === 'IMG' && thumbnail);
  const ghost = image ? image.cloneNode(false) : document.createElement('div');
  ghost.className = 'file-annotation-arrival';
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, {
    left: origin.left + 'px', top: origin.top + 'px',
    width: origin.width + 'px', height: origin.height + 'px',
  });
  document.body.appendChild(ghost);
  const dx = target.left - origin.left, dy = target.top - origin.top;
  const flight = ghost.animate([
    { transform: 'none', opacity: .86 },
    { transform: `translate(${dx}px, ${dy}px) scale(${target.width / origin.width}, ${target.height / origin.height})`, opacity: .4 },
  ], { duration: 260, easing: 'cubic-bezier(.22,.68,.22,1)' });
  flight.onfinish = flight.oncancel = () => ghost.remove();
  return () => { flight.cancel(); ghost.remove(); };
}
