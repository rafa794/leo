/**
 * A plain mouse wheel only scrolls up / down, so strips that scroll sideways with a hidden scrollbar (tool rows,
 * category chips…) could never be moved with it: on the web a user thought the inspector had no colour correction
 * because «Ajustar» sat past the right edge. Here a vertical wheel over such a strip moves it sideways — unless a
 * panel around it can scroll up / down, which keeps the wheel (scrolling the panel stays the natural thing).
 */
export function installWheelScroll() {
  window.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.5 || !e.deltaY) return; // trackpads already scroll sideways
      let strip: HTMLElement | null = null;
      for (let el = e.target instanceof Element ? (e.target as HTMLElement) : null; el && el !== document.body; el = el.parentElement) {
        const st = getComputedStyle(el);
        const canY = /(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 1;
        if (canY) {
          const room = e.deltaY > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
          if (room) return; // a vertical panel takes the wheel
        }
        if (!strip && /(auto|scroll)/.test(st.overflowX) && el.scrollWidth > el.clientWidth + 1) strip = el;
      }
      if (!strip) return;
      const room = e.deltaY > 0 ? strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1 : strip.scrollLeft > 0;
      if (!room) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    },
    { passive: false },
  );
}
