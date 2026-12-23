/* Small helpers. The pages work without this file. */
(function () {
  "use strict";

  /* Panels built on <details>: close on Escape, on a link tap, on a tap outside. */
  var panels = Array.prototype.slice.call(document.querySelectorAll("details[data-panel]"));
  panels.forEach(function (d) {
    d.addEventListener("click", function (ev) {
      if (ev.target.closest && ev.target.closest("a")) { d.open = false; }
    });
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Escape") { return; }
    panels.forEach(function (d) {
      if (d.open) { d.open = false; d.querySelector("summary").focus(); }
    });
  });
  document.addEventListener("click", function (ev) {
    panels.forEach(function (d) {
      if (d.open && !d.contains(ev.target)) { d.open = false; }
    });
  });

  /* Menu page: underline the part of the menu being read, in the panel index and in the phone bar. */
  var sections = Array.prototype.slice.call(document.querySelectorAll(".msec"));
  if (sections.length) {
    var groups = Array.prototype.slice.call(document.querySelectorAll(".menu-group"));
    var collect = function (selector) {
      var map = {};
      document.querySelectorAll(selector).forEach(function (a) {
        var id = a.getAttribute("href").slice(1);
        (map[id] = map[id] || []).push(a);
      });
      return map;
    };
    var groupLinks = collect(".jump-in > a, .index .index-group");
    var sectionLinks = collect(".jump-panel a, .index li a");
    var setCurrent = function (map, id) {
      Object.keys(map).forEach(function (key) {
        map[key].forEach(function (a) {
          if (key === id) { a.setAttribute("aria-current", "true"); }
          else { a.removeAttribute("aria-current"); }
        });
      });
    };
    var queued = false;
    var mark = function () {
      queued = false;
      var line = window.innerHeight * 0.3;
      var current = null;
      sections.forEach(function (sec) {
        if (sec.getBoundingClientRect().top <= line) { current = sec; }
      });
      setCurrent(sectionLinks, current ? current.id : "");
      var group = null;
      groups.forEach(function (g) {
        if (g.getBoundingClientRect().top <= line) { group = g; }
      });
      setCurrent(groupLinks, group ? group.id : "");
    };
    var onScroll = function () {
      if (!queued) { queued = true; window.requestAnimationFrame(mark); }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    mark();
  }
})();
