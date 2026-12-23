/* Small helpers only. Both pages read and work with scripts off. */
(function () {
  var d = document;

  /* 1. Phone navigation: close on Escape and after a link is chosen. */
  var nav = d.querySelector('.mnav');
  if (nav) {
    d.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.open) {
        nav.open = false;
        nav.querySelector('summary').focus();
      }
    });
    nav.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a')) { nav.open = false; }
    });
  }

  /* 2. Menu page: show where you are in the jump list. */
  var jump = d.querySelector('.jump');
  if (jump) {
    var links = {};
    jump.querySelectorAll('a[href^="#"]').forEach(function (a) { links[a.getAttribute('href').slice(1)] = a; });
    var marks = [].slice.call(d.querySelectorAll('.mgroup, .msec'));
    var waiting = false;
    var update = function () {
      waiting = false;
      var group = null, sec = null;
      marks.forEach(function (el) {
        if (el.getBoundingClientRect().top <= 150) {
          if (el.classList.contains('mgroup')) { group = el; sec = null; } else { sec = el; }
        }
      });
      Object.keys(links).forEach(function (id) { links[id].removeAttribute('aria-current'); });
      if (group && links[group.id]) { links[group.id].setAttribute('aria-current', 'true'); }
      if (sec && links[sec.id]) { links[sec.id].setAttribute('aria-current', 'true'); }
    };
    window.addEventListener('scroll', function () {
      if (!waiting) { waiting = true; window.requestAnimationFrame(update); }
    }, { passive: true });
    update();
  }
})();
