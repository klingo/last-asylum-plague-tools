// Phones: the column heads of #table follow the top of the screen while the page scrolls (details and bottom pages).
// The table sits in a box that scrolls sideways only, and a `position: sticky` head can't leave a scroll box, so the
// head (`thead`) is moved down by the part of the table that has scrolled above the screen instead. The CSS of the
// pages' phone layout does the rest (the head over the sticky name cells); wider screens use the head's normal sticky.
(() => {
  const phone = window.matchMedia("(max-width: 640px)");
  const box = document.getElementById("tablebox");
  const head = box.querySelector("thead");

  function place() {
    // not past the table's end: the head stays inside the box, which clips what leaves it
    const room = box.offsetHeight - head.offsetHeight;
    const shift = phone.matches ? Math.max(0, Math.min(-box.getBoundingClientRect().top, room)) : 0;
    head.style.transform = shift ? `translateY(${shift}px)` : "";
  }

  window.addEventListener("scroll", place, { passive: true });
  window.addEventListener("resize", place);
  new ResizeObserver(place).observe(box);   // the rows arrive (or change) after the page has loaded
})();
